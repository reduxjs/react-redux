/**
 * The coarse tier indexes each hook by the full state paths its selector
 * read. A dispatch re-runs only the hooks whose paths changed; these
 * tests pin that a change elsewhere under the same top-level key skips
 * the selector, and that every kind of change on a read path re-runs it.
 * The coarse-only switch keeps hooks from promoting so every update goes
 * through the index.
 */
import { configureStore, createSlice } from '@reduxjs/toolkit'
import type { PayloadAction } from '@reduxjs/toolkit'
import * as rtl from '@testing-library/react'
import React from 'react'
import {
  unstable_SignalProvider as SignalProvider,
  unstable_useSignalSelector as useSignalSelector,
} from '../../../src/signals/index'
import { noStabilityCheck } from '../helpers/env'

const FLAG = '__REACT_REDUX_SIGNALS_COARSE_ONLY__'
const globals = globalThis as Record<string, unknown>

interface Item {
  name: string
  tags: string[]
}

const makeStore = () => {
  const slice = createSlice({
    name: 'root',
    initialState: {
      items: {
        x: { name: 'x', tags: [] },
        y: { name: 'y', tags: [] },
      } as Record<string, Item> | null,
      count: 0,
    },
    reducers: {
      rename(state, action: PayloadAction<{ id: string; name: string }>) {
        state.items![action.payload.id].name = action.payload.name
      },
      tag(state, action: PayloadAction<string>) {
        state.items![action.payload].tags.push('t')
      },
      add(state, action: PayloadAction<string>) {
        state.items![action.payload] = { name: action.payload, tags: [] }
      },
      remove(state, action: PayloadAction<string>) {
        delete state.items![action.payload]
      },
      clear(state) {
        state.items = null
      },
      replaceAll(state, action: PayloadAction<Record<string, Item>>) {
        state.items = action.payload
      },
      bump(state) {
        state.count++
      },
    },
  })
  const store = configureStore({ reducer: slice.reducer })
  return { store, ...slice.actions }
}

type AppState = ReturnType<ReturnType<typeof makeStore>['store']['getState']>

function renderCounted<R>(
  store: ReturnType<typeof makeStore>['store'],
  select: (s: AppState) => R,
) {
  const runs = { count: 0 }
  const counted = (s: AppState) => {
    runs.count++
    return select(s)
  }
  function Watcher() {
    const value = useSignalSelector(counted, noStabilityCheck)
    return <div data-testid="value">{JSON.stringify(value)}</div>
  }
  const view = rtl.render(
    <SignalProvider store={store}>
      <Watcher />
    </SignalProvider>,
  )
  const text = () => view.getByTestId('value').textContent
  return { runs, text }
}

beforeEach(() => {
  globals[FLAG] = true
})

afterEach(() => {
  delete globals[FLAG]
  rtl.cleanup()
})

describe('coarse path index', () => {
  it('skips the selector when a sibling path under the same key changes', () => {
    const { store, rename, tag } = makeStore()
    const { runs, text } = renderCounted(store, (s) => s.items?.x?.name)
    const mounted = runs.count

    rtl.act(() => {
      store.dispatch(rename({ id: 'y', name: 'y2' }))
      store.dispatch(tag('x'))
    })
    expect(runs.count).toBe(mounted)

    rtl.act(() => {
      store.dispatch(rename({ id: 'x', name: 'x2' }))
    })
    expect(text()).toBe('"x2"')
  })

  it('re-runs for a key added and removed under a read object', () => {
    const { store, add, remove } = makeStore()
    const { text } = renderCounted(store, (s) =>
      s.items ? 'z' in s.items : 'none',
    )
    expect(text()).toBe('false')

    rtl.act(() => {
      store.dispatch(add('z'))
    })
    expect(text()).toBe('true')

    rtl.act(() => {
      store.dispatch(remove('z'))
    })
    expect(text()).toBe('false')
  })

  it('re-runs when a read path is deleted', () => {
    const { store, remove } = makeStore()
    const { text } = renderCounted(store, (s) => s.items?.x?.name ?? 'gone')

    rtl.act(() => {
      store.dispatch(remove('x'))
    })
    expect(text()).toBe('"gone"')
  })

  it('re-runs when a parent on the read path becomes null', () => {
    const { store, clear } = makeStore()
    const { text } = renderCounted(store, (s) => s.items?.x?.name ?? 'gone')

    rtl.act(() => {
      store.dispatch(clear())
    })
    expect(text()).toBe('"gone"')
  })

  it('re-runs when a parent is replaced with a different value at the read path', () => {
    const { store, replaceAll } = makeStore()
    const { text } = renderCounted(store, (s) => s.items?.x?.name)

    rtl.act(() => {
      store.dispatch(replaceAll({ x: { name: 'new', tags: [] } }))
    })
    expect(text()).toBe('"new"')
  })

  it('re-runs for any change inside an enumerated object', () => {
    const { store, add, rename } = makeStore()
    const { text } = renderCounted(
      store,
      (s) => Object.keys(s.items ?? {}).length,
    )

    rtl.act(() => {
      store.dispatch(add('z'))
    })
    expect(text()).toBe('3')

    rtl.act(() => {
      store.dispatch(rename({ id: 'x', name: 'x2' }))
    })
    expect(text()).toBe('3')
  })

  it('re-runs for any change inside an object returned in the result', () => {
    const { store, tag } = makeStore()
    const { text } = renderCounted(store, (s) => s.items?.x)

    rtl.act(() => {
      store.dispatch(tag('x'))
    })
    expect(text()).toBe('{"name":"x","tags":["t"]}')
  })

  it('re-runs when an array on the read path changes', () => {
    const { store, tag, rename } = makeStore()
    const { runs, text } = renderCounted(store, (s) => s.items?.x?.tags.length)
    const mounted = runs.count

    rtl.act(() => {
      store.dispatch(rename({ id: 'x', name: 'x2' }))
    })
    expect(runs.count).toBe(mounted)

    rtl.act(() => {
      store.dispatch(tag('x'))
    })
    expect(text()).toBe('1')
  })
})
