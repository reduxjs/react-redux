/**
 * A hook ready to promote first runs its selector against read-only
 * inspectors. If the selector enumerates a keyed collection (an object whose
 * values are all objects), the hook stays in the coarse tier for the rest of
 * its mount instead of building the deep tier.
 */
import { configureStore, createSlice } from '@reduxjs/toolkit'
import * as rtl from '@testing-library/react'
import React from 'react'
import {
  unstable_SignalProvider as SignalProvider,
  unstable_useSignalSelector as useSignalSelector,
} from '../../../src/signals/index'
import { noStabilityCheck } from '../helpers/env'
import { createRegistryCapture } from '../helpers/react'

const AFTER = '__REACT_REDUX_SIGNALS_PROMOTE_AFTER__'
const globals = globalThis as Record<string, unknown>
const savedAfter = globals[AFTER]

const restore = (key: string, value: unknown) => {
  if (value === undefined) delete globals[key]
  else globals[key] = value
}

const makeStore = () => {
  const slice = createSlice({
    name: 'root',
    initialState: {
      a: { value: 0 },
      b: { value: 0 },
      items: { x: { n: 1 } } as Record<string, { n: number }>,
      list: [{ n: 1 }],
    },
    reducers: {
      bumpA(state) {
        state.a.value++
      },
      bumpB(state) {
        state.b.value++
      },
      addItem(state, action: { payload: string }) {
        state.items[action.payload] = { n: 0 }
      },
      bumpX(state) {
        state.items.x.n++
      },
      bumpList(state) {
        state.list[0].n++
      },
    },
  })
  const store = configureStore({ reducer: slice.reducer })
  return { store, ...slice.actions }
}

type AppState = ReturnType<ReturnType<typeof makeStore>['store']['getState']>

afterEach(() => {
  restore(AFTER, savedAfter)
  rtl.cleanup()
})

function Watcher() {
  const value = useSignalSelector(
    (s: AppState) => s.a.value >= 0,
    noStabilityCheck,
  )
  return <div>{String(value)}</div>
}

describe('promotion with promoteAfter: 0', () => {
  it('promotes a hook that enumerates a collection on its first hit', () => {
    globals[AFTER] = 0
    const { store, bumpX } = makeStore()
    const { registry, Capture } = createRegistryCapture()
    function ItemTotal() {
      const total = useSignalSelector(
        (s: AppState) =>
          Object.values(s.items).reduce((sum, i) => sum + i.n, 0),
        noStabilityCheck,
      )
      return <div data-testid="total">{total}</div>
    }
    const { getByTestId } = rtl.render(
      <SignalProvider store={store}>
        <ItemTotal />
        <Capture />
      </SignalProvider>,
    )
    expect(registry().segmentIndex.size()).toBe(1)
    for (const expected of ['2', '3']) {
      rtl.act(() => {
        store.dispatch(bumpX())
      })
      expect(getByTestId('total').textContent).toBe(expected)
      expect(registry().segmentIndex.size()).toBe(0)
    }
  })
})

describe('promotion of hooks that enumerate a collection', () => {
  beforeEach(() => {
    globals[AFTER] = 1
  })

  function ItemCount({ onRender }: { onRender?: () => void }) {
    onRender?.()
    const count = useSignalSelector(
      (s: AppState) => Object.values(s.items).filter((i) => i.n >= 0).length,
      noStabilityCheck,
    )
    return <div data-testid="count">{count}</div>
  }

  it('keeps a hook that enumerates a collection coarse after its promotion attempt', () => {
    const { store, bumpA, bumpX } = makeStore()
    const { registry, Capture } = createRegistryCapture()
    let renders = 0
    rtl.render(
      <SignalProvider store={store}>
        <ItemCount onRender={() => renders++} />
        <Watcher />
        <Capture />
      </SignalProvider>,
    )
    // Both hooks read different segments; bumpX hits ItemCount only.
    for (let i = 0; i < 4; i++) {
      rtl.act(() => {
        store.dispatch(bumpX())
      })
      expect(registry().segmentIndex.size()).toBe(2)
    }
    rtl.act(() => {
      store.dispatch(bumpA())
    })
    rtl.act(() => {
      store.dispatch(bumpA())
    })
    // Watcher reads no collection and promotes normally.
    expect(registry().segmentIndex.size()).toBe(1)
    expect(renders).toBe(1)
  })

  it('updates a hook kept coarse when the collection changes', () => {
    const { store, addItem, bumpX } = makeStore()
    const { registry, Capture } = createRegistryCapture()
    let renders = 0
    const { getByTestId } = rtl.render(
      <SignalProvider store={store}>
        <ItemCount onRender={() => renders++} />
        <Capture />
      </SignalProvider>,
    )
    rtl.act(() => {
      store.dispatch(bumpX())
    })
    rtl.act(() => {
      store.dispatch(bumpX())
    })
    expect(registry().segmentIndex.size()).toBe(1)
    rtl.act(() => {
      store.dispatch(addItem('y'))
    })
    expect(getByTestId('count').textContent).toBe('2')
    rtl.act(() => {
      store.dispatch(addItem('z'))
    })
    expect(getByTestId('count').textContent).toBe('3')
    expect(renders).toBe(3)
    expect(registry().segmentIndex.size()).toBe(1)
  })

  it('cleans up a hook kept coarse on unmount', () => {
    const { store, bumpX, addItem } = makeStore()
    const { registry, Capture } = createRegistryCapture()
    function App({ shown }: { shown: boolean }) {
      return (
        <>
          {shown && <ItemCount />}
          <Capture />
        </>
      )
    }
    const { rerender } = rtl.render(
      <SignalProvider store={store}>
        <App shown />
      </SignalProvider>,
    )
    rtl.act(() => {
      store.dispatch(bumpX())
    })
    rtl.act(() => {
      store.dispatch(bumpX())
    })
    expect(registry().segmentIndex.size()).toBe(1)
    rerender(
      <SignalProvider store={store}>
        <App shown={false} />
      </SignalProvider>,
    )
    expect(registry().segmentIndex.size()).toBe(0)
    expect(() =>
      rtl.act(() => {
        store.dispatch(addItem('y'))
      }),
    ).not.toThrow()
  })

  it('promotes a hook that only iterates an array', () => {
    const { store, bumpList } = makeStore()
    const { registry, Capture } = createRegistryCapture()
    function ListSum() {
      const sum = useSignalSelector(
        (s: AppState) => s.list.reduce((acc, i) => acc + i.n, 0) > 0,
        noStabilityCheck,
      )
      return <div data-testid="sum">{String(sum)}</div>
    }
    const { getByTestId } = rtl.render(
      <SignalProvider store={store}>
        <ListSum />
        <Capture />
      </SignalProvider>,
    )
    rtl.act(() => {
      store.dispatch(bumpList())
    })
    rtl.act(() => {
      store.dispatch(bumpList())
    })
    expect(registry().segmentIndex.size()).toBe(0)
    expect(getByTestId('sum').textContent).toBe('true')
  })

  it('promotes a hook that spreads a record of primitive fields', () => {
    const { store, bumpA } = makeStore()
    const { registry, Capture } = createRegistryCapture()
    function Copy() {
      const ok = useSignalSelector(
        (s: AppState) => ({ ...s.a }).value >= 0,
        noStabilityCheck,
      )
      return <div data-testid="ok">{String(ok)}</div>
    }
    const { getByTestId } = rtl.render(
      <SignalProvider store={store}>
        <Copy />
        <Capture />
      </SignalProvider>,
    )
    rtl.act(() => {
      store.dispatch(bumpA())
    })
    rtl.act(() => {
      store.dispatch(bumpA())
    })
    expect(registry().segmentIndex.size()).toBe(0)
    expect(getByTestId('ok').textContent).toBe('true')
  })

  it('surfaces a selector error from the hit that would have promoted', () => {
    const { store, bumpX } = makeStore()
    const { registry, Capture } = createRegistryCapture()
    function Fragile() {
      const n = useSignalSelector((s: AppState) => {
        if (s.items.x.n > 2) throw new Error('too big')
        return Object.keys(s.items).length
      }, noStabilityCheck)
      return <div>{n}</div>
    }
    const errors: unknown[] = []
    class Boundary extends React.Component<
      { children: React.ReactNode },
      { failed: boolean }
    > {
      state = { failed: false }
      static getDerivedStateFromError() {
        return { failed: true }
      }
      componentDidCatch(error: unknown) {
        errors.push(error)
      }
      render() {
        return this.state.failed ? <div>failed</div> : this.props.children
      }
    }
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      rtl.render(
        <SignalProvider store={store}>
          <Boundary>
            <Fragile />
          </Boundary>
          <Capture />
        </SignalProvider>,
      )
      rtl.act(() => {
        store.dispatch(bumpX())
      })
      expect(registry().segmentIndex.size()).toBe(1)
      rtl.act(() => {
        store.dispatch(bumpX())
      })
      expect(errors).toHaveLength(1)
    } finally {
      spy.mockRestore()
    }
  })
})
