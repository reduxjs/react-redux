import * as rtl from '@testing-library/react'
import * as React from 'react'
import { legacy_createStore as createStore } from 'redux'
import { describe, expect, it } from 'vitest'
import { Provider, connect, useSelector } from '../../src/index'

// Counter laws for the stock hooks: how many times selectors and components
// run per dispatch, as exact relations to the number of mounted components.
// Counts come from the test side (counting selector and render calls), so
// no library code is instrumented. These are the N terms of the update cost:
// every dispatch that changes state runs every mounted selector.

interface RowsState {
  rows: Record<string, number>
  other: number
}
type RowsAction = { type: 'bump'; id: string } | { type: 'other' | 'noop' }

const SIZES = [50, 200]
const rowIds = (n: number) => Array.from({ length: n }, (_, i) => `r${i}`)

function rowsReducer(n: number) {
  const initial: RowsState = {
    rows: Object.fromEntries(rowIds(n).map((id) => [id, 0])),
    other: 0,
  }
  return (state: RowsState = initial, action: RowsAction): RowsState => {
    if (action.type === 'bump') {
      return {
        ...state,
        rows: { ...state.rows, [action.id]: state.rows[action.id] + 1 },
      }
    }
    if (action.type === 'other') return { ...state, other: state.other + 1 }
    return state
  }
}

let selectorCalls = 0
let renders = 0

const InlineRow = React.memo(({ id }: { id: string }) => {
  renders++
  const value = useSelector((s: RowsState) => {
    selectorCalls++
    return s.rows[id]
  })
  return <i>{value}</i>
})

const StableRow = React.memo(({ id }: { id: string }) => {
  renders++
  const select = React.useCallback(
    (s: RowsState) => {
      selectorCalls++
      return s.rows[id]
    },
    [id],
  )
  const value = useSelector(select)
  return <i>{value}</i>
})

const ConnectedRow = connect((s: RowsState, own: { id: string }) => {
  selectorCalls++
  return { value: s.rows[own.id] }
})(({ value }: { value: number }) => {
  renders++
  return <i>{value}</i>
})

const rowKinds = {
  inline: InlineRow,
  stable: StableRow,
  connect: ConnectedRow,
} as const

type Counts = { selectorCalls: number; renders: number }

function countsOf(fn: () => void): Counts {
  selectorCalls = 0
  renders = 0
  fn()
  return { selectorCalls, renders }
}

function mount(
  n: number,
  Row: React.ComponentType<{ id: string }>,
  devChecks: boolean,
) {
  const store = createStore(rowsReducer(n))
  const checks = devChecks ? 'once' : 'never'
  let view: rtl.RenderResult | undefined
  const mounted = countsOf(() => {
    view = rtl.render(
      <Provider
        store={store}
        stabilityCheck={checks}
        identityFunctionCheck={checks}
      >
        {rowIds(n).map((id) => (
          <Row key={id} id={id} />
        ))}
      </Provider>,
    )
  })
  const dispatch = (action: RowsAction) =>
    countsOf(() => {
      rtl.act(() => {
        store.dispatch(action)
      })
    })
  return { mounted, dispatch, unmount: () => view?.unmount() }
}

describe('stock counter laws', () => {
  describe.each(SIZES)('with %i mounted rows', (n) => {
    it.each(Object.keys(rowKinds) as (keyof typeof rowKinds)[])(
      '%s: mounting runs each selector once',
      (kind) => {
        const view = mount(n, rowKinds[kind], false)
        expect(view.mounted).toEqual({ selectorCalls: n, renders: n })
        view.unmount()
      },
    )

    it('the dev stability check runs each hook selector a second time on mount', () => {
      const view = mount(n, StableRow, true)
      expect(view.mounted).toEqual({ selectorCalls: 2 * n, renders: n })
      view.unmount()
    })

    it.each(['stable', 'connect'] as const)(
      '%s: a one-row update runs every selector once and renders one row',
      (kind) => {
        const view = mount(n, rowKinds[kind], false)
        expect(view.dispatch({ type: 'bump', id: 'r3' })).toEqual({
          selectorCalls: n,
          renders: 1,
        })
        view.unmount()
      },
    )

    it('inline: a rerendered row runs its new selector one more time', () => {
      const view = mount(n, InlineRow, false)
      expect(view.dispatch({ type: 'bump', id: 'r3' })).toEqual({
        selectorCalls: n + 1,
        renders: 1,
      })
      view.unmount()
    })

    it.each(Object.keys(rowKinds) as (keyof typeof rowKinds)[])(
      '%s: an update no row reads runs every selector and renders nothing',
      (kind) => {
        const view = mount(n, rowKinds[kind], false)
        expect(view.dispatch({ type: 'other' })).toEqual({
          selectorCalls: n,
          renders: 0,
        })
        view.unmount()
      },
    )

    it.each(Object.keys(rowKinds) as (keyof typeof rowKinds)[])(
      '%s: a dispatch that returns the same state runs nothing',
      (kind) => {
        const view = mount(n, rowKinds[kind], false)
        expect(view.dispatch({ type: 'noop' })).toEqual({
          selectorCalls: 0,
          renders: 0,
        })
        view.unmount()
      },
    )
  })
})
