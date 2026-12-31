/**
 * Promotion on a coarse hit must not re-render a hook whose result did not
 * change. These cover selectors whose results are new references unless
 * their inputs keep their identity, like a per-instance Reselect selector
 * that maps a nested array.
 */
import { configureStore, createSelector, createSlice } from '@reduxjs/toolkit'
import * as rtl from '@testing-library/react'
import React, { useMemo } from 'react'
import { legacy_createStore as createStore } from 'redux'
import type { Store } from 'redux'
import {
  unstable_SignalProvider as SignalProvider,
  unstable_useSignalSelector as useSignalSelector,
} from '../../../src/signals/index'
import { noStabilityCheck } from '../helpers/env'
import {
  createRegistryCapture,
  ErrorBoundary,
  replaceReducer,
} from '../helpers/react'

interface Reaction {
  emoji: string
  userIds: number[]
}
interface Msg {
  id: number
  text: string
  reactions: Reaction[]
}

const makeStore = () => {
  const slice = createSlice({
    name: 'root',
    initialState: {
      self: 1,
      messages: {
        ids: [1, 2] as number[],
        entities: {
          1: { id: 1, text: 'a', reactions: [{ emoji: 'x', userIds: [1] }] },
          2: { id: 2, text: 'b', reactions: [{ emoji: 'y', userIds: [2] }] },
        } as Record<number, Msg>,
      },
    },
    reducers: {
      setSelf(state, action: { payload: number }) {
        state.self = action.payload
      },
      addMessage(state, action: { payload: number }) {
        const id = action.payload
        state.messages.ids.push(id)
        state.messages.entities[id] = { id, text: 'new', reactions: [] }
      },
    },
  })
  const store = configureStore({ reducer: slice.reducer })
  return { store, ...slice.actions }
}

type AppState = ReturnType<ReturnType<typeof makeStore>['store']['getState']>

const makeSelectSummary = () =>
  createSelector(
    [
      (state: AppState, id: number) => state.messages.entities[id]?.reactions,
      (state: AppState) => state.self,
    ],
    (reactions, self) =>
      (reactions ?? []).map((r) => ({
        emoji: r.emoji,
        count: r.userIds.length,
        mine: r.userIds.includes(self),
      })),
  )

afterEach(() => {
  rtl.cleanup()
})

describe('promotion with unchanged results', () => {
  it('does not re-render a per-instance Reselect selector when a sibling entity is added', () => {
    const { store, addMessage } = makeStore()
    const renders: Record<number, number> = {}
    const Summary = React.memo(function Summary({ id }: { id: number }) {
      renders[id] = (renders[id] ?? 0) + 1
      const select = useMemo(makeSelectSummary, [])
      const summary = useSignalSelector(
        (s: AppState) => select(s, id),
        noStabilityCheck,
      )
      return <div>{summary.map((r) => r.emoji).join(',')}</div>
    })
    rtl.render(
      <SignalProvider store={store}>
        <Summary id={1} />
        <Summary id={2} />
      </SignalProvider>,
    )
    expect(renders).toEqual({ 1: 1, 2: 1 })

    rtl.act(() => {
      store.dispatch(addMessage(3))
    })
    const afterFirst = { ...renders }

    rtl.act(() => {
      store.dispatch(addMessage(4))
    })
    expect({ afterFirst, afterSecond: renders }).toEqual({
      afterFirst: { 1: 1, 2: 1 },
      afterSecond: { 1: 1, 2: 1 },
    })
  })

  it('does not re-render a per-instance Reselect selector across promotion and later sibling adds', () => {
    const { store, addMessage } = makeStore()
    let renders = 0
    function Summary() {
      renders++
      const select = useMemo(makeSelectSummary, [])
      const summary = useSignalSelector(
        (s: AppState) => select(s, 1),
        noStabilityCheck,
      )
      return <div>{summary.length}</div>
    }
    rtl.render(
      <SignalProvider store={store}>
        <Summary />
      </SignalProvider>,
    )
    for (const id of [3, 4, 5]) {
      rtl.act(() => {
        store.dispatch(addMessage(id))
      })
    }
    expect(renders).toBe(1)
  })

  it('keeps the current reference when the tracked run returns a new one', () => {
    const page = { views: 0, tags: [{ name: 'x' }] }
    const store = createStore(replaceReducer, { page })
    type State = { page: typeof page }
    const { registry, Capture } = createRegistryCapture()
    const selectNames = createSelector(
      [(s: State) => s.page.tags, (s: State) => s.page.views > 100],
      (tags, popular) => (popular ? [] : tags.map((tag) => tag.name)),
    )
    const seen = new Set<unknown>()
    let renders = 0
    function Names() {
      renders++
      const names = useSignalSelector(selectNames, noStabilityCheck)
      seen.add(names)
      return <div>{names.join(',')}</div>
    }
    rtl.render(
      <SignalProvider store={store as Store}>
        <Names />
        <Capture />
      </SignalProvider>,
    )
    expect(registry().segmentIndex.size()).toBe(1)
    for (const views of [1, 2, 3]) {
      rtl.act(() => {
        store.dispatch({
          type: 'replace',
          payload: { page: { ...page, views } },
        })
      })
    }
    expect(registry().segmentIndex.size()).toBe(0)
    expect(renders).toBe(1)
    expect(seen.size).toBe(1)
  })

  it('re-renders on promotion when the result did change', () => {
    const { store, setSelf } = makeStore()
    let renders = 0
    function Summary() {
      renders++
      const select = useMemo(makeSelectSummary, [])
      const summary = useSignalSelector(
        (s: AppState) => select(s, 1),
        noStabilityCheck,
      )
      return <div>{summary.map((r) => String(r.mine)).join(',')}</div>
    }
    const { container } = rtl.render(
      <SignalProvider store={store}>
        <Summary />
      </SignalProvider>,
    )
    expect(container.textContent).toBe('true')
    rtl.act(() => {
      store.dispatch(setSelf(2))
    })
    expect(container.textContent).toBe('false')
    expect(renders).toBe(2)
  })

  it('does not re-render an inline selector returning a nested entity when a sibling is added', () => {
    const { store, addMessage } = makeStore()
    let renders = 0
    function Message() {
      renders++
      const msg = useSignalSelector(
        (s: AppState) => s.messages.entities[1],
        noStabilityCheck,
      )
      return <div>{msg.text}</div>
    }
    rtl.render(
      <SignalProvider store={store}>
        <Message />
      </SignalProvider>,
    )
    rtl.act(() => {
      store.dispatch(addMessage(3))
    })
    expect(renders).toBe(1)
  })
})

describe('a mounted hook whose root state stops being a plain object', () => {
  class Root {
    constructor(public item: { n: number } | null) {}
  }

  function setup() {
    const store = createStore(replaceReducer, { item: { n: 1 } })
    const compared: unknown[] = []
    const equalityFn = (a: number, b: number) => {
      compared.push(a, b)
      return a === b
    }
    function Reader() {
      const n = useSignalSelector(
        (s: { item: { n: number } }) => s.item.n,
        equalityFn,
      )
      return <div data-testid="n">{n}</div>
    }
    const view = rtl.render(
      <SignalProvider store={store as Store}>
        <ErrorBoundary>
          <Reader />
        </ErrorBoundary>
      </SignalProvider>,
    )
    const replace = (payload: object) =>
      rtl.act(() => {
        store.dispatch({ type: 'replace', payload })
      })
    return { ...view, replace, compared }
  }

  it('surfaces a selector error in render without comparing it', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { queryByTestId, replace, compared } = setup()
    expect(() => replace(new Root(null))).not.toThrow()
    expect(queryByTestId('boundary')).not.toBeNull()
    expect(compared.filter((value) => typeof value !== 'number')).toEqual([])
    spy.mockRestore()
  })
})
