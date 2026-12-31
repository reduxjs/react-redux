/**
 * Development warning for a selector that enumerates the same keyed
 * collection in more than one mounted component (each row counting its
 * entries with `Object.values(state.mentions)`). Under signals every such
 * hook depends on the whole collection and re-runs on any change to it.
 */
import { configureStore, createSelector, createSlice } from '@reduxjs/toolkit'
import type { PayloadAction } from '@reduxjs/toolkit'
import * as rtl from '@testing-library/react'
import React from 'react'
import {
  unstable_SignalProvider as SignalProvider,
  unstable_useSignalSelector as useSignalSelector,
} from '../../../src/signals/index'

interface Mention {
  id: number
  channelId: number
}

const makeStore = () => {
  const mentionsSlice = createSlice({
    name: 'mentions',
    initialState: {
      1: { id: 1, channelId: 1 },
      2: { id: 2, channelId: 2 },
      3: { id: 3, channelId: 1 },
    } as Record<number, Mention>,
    reducers: {
      added: (state, action: PayloadAction<Mention>) => {
        state[action.payload.id] = action.payload
      },
    },
  })
  const store = configureStore({
    reducer: {
      mentions: mentionsSlice.reducer,
      channelIds: () => [1, 2, 3],
    },
  })
  return { store, added: mentionsSlice.actions.added }
}

type RootState = ReturnType<ReturnType<typeof makeStore>['store']['getState']>
type AppStore = ReturnType<typeof makeStore>['store']

const spyOnConsoleWarn = () =>
  vi.spyOn(console, 'warn').mockImplementation(() => {})

let warnSpy: ReturnType<typeof spyOnConsoleWarn>

beforeEach(() => {
  warnSpy = spyOnConsoleWarn()
})

afterEach(() => {
  warnSpy.mockRestore()
  vi.unstubAllEnvs()
  rtl.cleanup()
})

const enumerationWarnings = () =>
  warnSpy.mock.calls.filter((call) =>
    String(call[0]).includes('in more than one component'),
  )

const countMentions = (state: RootState, channelId: number) =>
  Object.values(state.mentions).filter((m) => m.channelId === channelId).length

const selectCountsByChannel = createSelector(
  [(state: RootState) => state.mentions],
  (mentions) => {
    const counts: Record<number, number> = {}
    for (const m of Object.values(mentions)) {
      counts[m.channelId] = (counts[m.channelId] ?? 0) + 1
    }
    return counts
  },
)

type RowSelector = (state: RootState, channelId: number) => number

const makeRow = (select: RowSelector) =>
  function Row({ id }: { id: number }) {
    const count = useSignalSelector((state: RootState) => select(state, id))
    return <li data-testid={`row-${id}`}>{count}</li>
  }

const renderRows = (
  store: AppStore,
  select: RowSelector,
  ids: number[] = [1, 2, 3],
  wrap: (children: React.ReactNode) => React.ReactNode = (c) => c,
) => {
  const Row = makeRow(select)
  const ui = (rowIds: number[]) => (
    <SignalProvider store={store}>
      {wrap(
        <ul>
          {rowIds.map((id) => (
            <Row key={id} id={id} />
          ))}
        </ul>,
      )}
    </SignalProvider>
  )
  const utils = rtl.render(ui(ids))
  return {
    ...utils,
    rerenderRows: (rowIds: number[]) => utils.rerender(ui(rowIds)),
  }
}

describe('shared collection enumeration warning', () => {
  it('warns once when several mounted hooks enumerate the same collection', () => {
    const { store, added } = makeStore()
    const { rerenderRows } = renderRows(store, countMentions)

    expect(enumerationWarnings()).toHaveLength(1)
    const [message] = enumerationWarnings()[0]
    expect(message).toContain('`state.mentions`')
    expect(message).toContain('createSelector')
    expect(message).toContain('api/useSignalSelector#enumerating-collections')

    rtl.act(() => {
      store.dispatch(added({ id: 4, channelId: 3 }))
    })
    rerenderRows([1, 2, 3, 4, 5])
    expect(enumerationWarnings()).toHaveLength(1)
  })

  it('warns once per store', () => {
    const first = makeStore()
    renderRows(first.store, countMentions)
    rtl.cleanup()
    const second = makeStore()
    renderRows(second.store, countMentions)
    expect(enumerationWarnings()).toHaveLength(2)
  })

  it('names the selector when it has a name', () => {
    const { store } = makeStore()
    function selectMentionCount(state: RootState, channelId: number) {
      return countMentions(state, channelId)
    }
    const Row = function Row({ id }: { id: number }) {
      const count = useSignalSelector(function selectRowCount(
        state: RootState,
      ) {
        return selectMentionCount(state, id)
      })
      return <li>{count}</li>
    }
    rtl.render(
      <SignalProvider store={store}>
        <Row id={1} />
        <Row id={2} />
      </SignalProvider>,
    )
    expect(enumerationWarnings()).toHaveLength(1)
    expect(enumerationWarnings()[0][0]).toContain('Selector selectRowCount ')
  })

  it('does not warn for a single enumerating hook', () => {
    const { store } = makeStore()
    renderRows(store, countMentions, [1])
    expect(enumerationWarnings()).toHaveLength(0)
  })

  it('does not count hooks that have unmounted', () => {
    const { store } = makeStore()
    const { rerenderRows } = renderRows(store, countMentions, [1])
    rerenderRows([2])
    rerenderRows([3])
    expect(enumerationWarnings()).toHaveLength(0)
  })

  it('does not count the extra StrictMode render or effect pass', () => {
    const { store } = makeStore()
    renderRows(store, countMentions, [1], (children) => (
      <React.StrictMode>{children}</React.StrictMode>
    ))
    expect(enumerationWarnings()).toHaveLength(0)
  })

  it('does not warn for different selectors enumerating the same collection', () => {
    const { store } = makeStore()
    function Total() {
      const total = useSignalSelector(
        (state: RootState) => Object.values(state.mentions).length,
      )
      return <span>{total}</span>
    }
    function ForChannel() {
      const count = useSignalSelector((state: RootState) =>
        countMentions(state, 1),
      )
      return <span>{count}</span>
    }
    rtl.render(
      <SignalProvider store={store}>
        <Total />
        <ForChannel />
      </SignalProvider>,
    )
    expect(enumerationWarnings()).toHaveLength(0)
  })

  it('does not warn for lookups by key', () => {
    const { store } = makeStore()
    renderRows(store, (state, id) => state.mentions[id]?.channelId ?? 0)
    expect(enumerationWarnings()).toHaveLength(0)
  })

  it('does not warn for a shared memoized selector', () => {
    const { store, added } = makeStore()
    const { rerenderRows } = renderRows(
      store,
      (state, id) => selectCountsByChannel(state)[id] ?? 0,
    )
    rtl.act(() => {
      store.dispatch(added({ id: 4, channelId: 3 }))
    })
    // Remounted rows meet a new collection the memo has not seen yet.
    rerenderRows([])
    rerenderRows([1, 2, 3])
    expect(enumerationWarnings()).toHaveLength(0)
  })

  it('does not warn in production', () => {
    vi.stubEnv('NODE_ENV', 'production')
    const { store } = makeStore()
    renderRows(store, countMentions)
    expect(enumerationWarnings()).toHaveLength(0)
  })

  it('keeps rows correct after the warning', () => {
    const { store, added } = makeStore()
    const { getByTestId } = renderRows(store, countMentions)
    rtl.act(() => {
      store.dispatch(added({ id: 4, channelId: 3 }))
    })
    expect(getByTestId('row-1').textContent).toBe('2')
    expect(getByTestId('row-3').textContent).toBe('1')
  })
})
