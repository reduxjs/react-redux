import React, { useState, type ComponentType, type ReactNode } from 'react'
import { Platform, Text, View } from 'react-native'
import { describe, expect, it, render } from 'react-native-harness'
import { screen, userEvent } from '@react-native-harness/ui'
import { configureStore, type Store } from '@reduxjs/toolkit'
import { createApi } from '@reduxjs/toolkit/query/react'
import * as main from 'react-redux'
import * as signals from 'react-redux/signals'
import { add, inc, makeStore, remove, toggle, type RootState } from '../store'

type UseSel = <T>(selector: (state: RootState) => T) => T
type Prov = ComponentType<{ store: Store; children: ReactNode }>
type Impl = { name: string; Provider: Prov; useSel: UseSel }

const impls: Impl[] = [
  { name: 'stock useSelector (control)', Provider: main.Provider as Prov, useSel: main.useSelector as UseSel },
  {
    name: 'main: unstable_useSignalSelector',
    Provider: main.unstable_SignalProvider as Prov,
    useSel: main.unstable_useSignalSelector as UseSel,
  },
  {
    name: 'main: unstable_useSliceTrackedSelector',
    Provider: main.Provider as Prov,
    useSel: main.unstable_useSliceTrackedSelector as UseSel,
  },
  { name: 'react-redux/signals', Provider: signals.Provider as Prov, useSel: signals.useSelector as UseSel },
  {
    name: 'mixed: main SignalProvider, signals-entry useSelector',
    Provider: main.unstable_SignalProvider as Prov,
    useSel: signals.useSelector as UseSel,
  },
  {
    name: 'mixed: signals-entry Provider, main useSignalSelector',
    Provider: signals.Provider as Prov,
    useSel: main.unstable_useSignalSelector as UseSel,
  },
  {
    name: 'mixed: signals-entry Provider, stock useSelector',
    Provider: signals.Provider as Prov,
    useSel: main.useSelector as UseSel,
  },
]

const Label = ({ value }: { value: string }) => (
  <Text accessible accessibilityLabel={value}>
    {value}
  </Text>
)

// Reads the native view tree, not React's.
const visible = (label: string) => screen.queryByAccessibilityLabel(label) !== null
const waitUntil = async (what: string, check: () => boolean) => {
  const end = Date.now() + 4000
  while (!check()) {
    if (Date.now() > end) throw new Error('Timed out waiting for: ' + what)
    await new Promise<void>((resolve) => setTimeout(resolve, 30))
  }
}
const shows = (label: string) => waitUntil(`"${label}" on screen`, () => visible(label))
const hides = (label: string) => waitUntil(`"${label}" gone`, () => !visible(label))

describe('environment', () => {
  it('runs on Hermes', () => {
    const g = globalThis as Record<string, unknown> & {
      HermesInternal?: { getRuntimeProperties?: () => Record<string, unknown> }
    }
    expect(typeof g.HermesInternal).toBe('object')
    for (const name of ['Proxy', 'Reflect', 'WeakMap', 'WeakSet', 'Symbol']) {
      expect(g[name] === undefined ? name + ' missing' : 'ok').toBe('ok')
    }
    console.log(
      'ENV ' +
        JSON.stringify({
          rn: Platform.constants.reactNativeVersion,
          android: Platform.Version,
          react: React.version,
          dev: __DEV__,
          hermes: g.HermesInternal?.getRuntimeProperties?.(),
          WeakRef: typeof g.WeakRef,
          FinalizationRegistry: typeof g.FinalizationRegistry,
          sameContext: main.ReactReduxContext === signals.ReactReduxContext,
          sameSignalHook: main.unstable_useSignalSelector === (signals.useSelector as unknown),
        }),
    )
  })
})

for (const { name, Provider, useSel } of impls) {
  describe(name, () => {
    it('updates a counter and a list through mount, unmount and remount', async () => {
      const renders: Record<number, number> = {}
      const store = makeStore()
      let setShown: (shown: boolean) => void = () => {}

      const Counter = () => <Label value={'count ' + useSel((s) => s.counter.value)} />
      const Row = ({ id }: { id: number }) => {
        const item = useSel((s) => s.items.entities[id])
        renders[id] = (renders[id] ?? 0) + 1
        return <Label value={item.text + (item.done ? ' done' : ' open')} />
      }
      const List = () => {
        const ids = useSel((s) => s.items.ids)
        return (
          <>
            {ids.map((id) => (
              <Row key={id} id={id} />
            ))}
          </>
        )
      }
      const App = () => {
        const [shown, set] = useState(true)
        setShown = set
        return (
          <View style={{ padding: 60 }}>
            <Counter />
            {shown && <List />}
          </View>
        )
      }

      await render(
        <Provider store={store}>
          <App />
        </Provider>,
      )
      await shows('count 41')
      await shows('item-1 open')
      await shows('item-3 open')

      store.dispatch(inc())
      await shows('count 42')

      const before = { ...renders }
      store.dispatch(toggle(2))
      await shows('item-2 done')
      expect(renders[1]).toBe(before[1])
      expect(renders[2]).toBe(before[2] + 1)

      store.dispatch(add(4))
      await shows('item-4 open')
      store.dispatch(remove(1))
      await hides('item-1 open')

      setShown(false)
      await hides('item-2 done')
      store.dispatch(toggle(2))
      setShown(true)
      await shows('item-2 open')
      store.dispatch(toggle(2))
      await shows('item-2 done')
    })
  })
}

for (const [name, Provider] of [
  ['stock Provider', main.Provider],
  ['react-redux/signals Provider', signals.Provider],
] as Array<[string, Prov]>) {
  describe('RTK Query hooks under ' + name, () => {
    it('fetches, then refetches after a mutation invalidates the tag', async () => {
      let thing = 'first'
      const api = createApi({
        baseQuery: async () => ({ data: null }),
        tagTypes: ['Thing'],
        endpoints: (build) => ({
          getThing: build.query<string, void>({ queryFn: () => ({ data: thing }), providesTags: ['Thing'] }),
          rename: build.mutation<null, string>({
            queryFn: (next) => {
              thing = next
              return { data: null }
            },
            invalidatesTags: ['Thing'],
          }),
        }),
      })
      const store = configureStore({
        reducer: { api: api.reducer },
        middleware: (g) => g().concat(api.middleware),
      })
      const Query = () => {
        const { data } = api.useGetThingQuery()
        const [rename] = api.useRenameMutation()
        return (
          <View style={{ padding: 60 }}>
            <Label value={'thing ' + (data ?? 'loading')} />
            <Text testID="rename" onPress={() => rename('second')}>
              rename
            </Text>
          </View>
        )
      }
      await render(
        <Provider store={store}>
          <Query />
        </Provider>,
      )
      await shows('thing first')
      await userEvent.press(await screen.findByTestId('rename'))
      await shows('thing second')
    })
  })
}
