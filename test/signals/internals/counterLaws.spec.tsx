import * as rtl from '@testing-library/react'
import * as React from 'react'
import { legacy_createStore as createStore } from 'redux'
import { afterEach, describe, expect, it } from 'vitest'
import {
  counters,
  initCounters,
  type SignalCounters,
} from '../../../src/signals/counters'
import { SignalProvider } from '../../../src/signals/SignalProvider'
import { SWEEP_DELAY } from '../../../src/signals/sweeper'
import { useSignalSelector } from '../../../src/signals/useSignalSelector'
import { promoteOnFirstHit } from '../helpers/env'
import { createRegistryCapture } from '../helpers/react'

// Counter laws: each test states how much work an operation should do in
// terms of the operation counters, as a relation (equal across sizes, linear
// in the size, zero), not a timing threshold. A change that makes some path
// scale with the store size instead of with the change fails here even when
// every behavioral test still passes.
//
// The counters object is read once per module instance, when the first
// registry is created, so the global has to exist before any test runs.
;(globalThis as Record<string, unknown>).__REACT_REDUX_SIGNALS_COUNTERS__ = {}
initCounters()

const SIZES = [50, 200, 800]

/** The exponent k when a count grows as n^k between two sizes. */
const growthExponent = (n1: number, y1: number, n2: number, y2: number) =>
  Math.log(y2 / y1) / Math.log(n2 / n1)

type Counts = Partial<Record<keyof SignalCounters, number>>

function snapshot(): SignalCounters {
  if (counters === null) throw new Error('signal counters are not enabled')
  return { ...counters }
}

/** Counter changes made by `fn`, leaving out counters that did not move. */
function countsOf(fn: () => void): Counts {
  const before = snapshot()
  fn()
  const after = snapshot()
  const out: Counts = {}
  for (const key of Object.keys(after) as (keyof SignalCounters)[]) {
    const d = after[key] - before[key]
    if (d !== 0) out[key] = d
  }
  return out
}

interface Row {
  value: number
  label: string
}
interface RowsState {
  rows: { byId: Record<string, Row> }
  other: number
  visible: boolean
}
type RowsAction =
  | { type: 'bump'; id: string }
  | { type: 'bumpAll' | 'touchAll' | 'other' | 'toggle' | 'noop' }

const rowIds = (n: number) => Array.from({ length: n }, (_, i) => `r${i}`)

function rowsReducer(n: number) {
  const byId: Record<string, Row> = {}
  for (const id of rowIds(n)) byId[id] = { value: 0, label: id }
  const initial: RowsState = { rows: { byId }, other: 0, visible: true }
  const mapRows = (s: RowsState, f: (r: Row) => Row): RowsState => {
    const next: Record<string, Row> = {}
    for (const [k, r] of Object.entries(s.rows.byId)) next[k] = f(r)
    return { ...s, rows: { byId: next } }
  }
  return (s: RowsState = initial, a: RowsAction): RowsState => {
    switch (a.type) {
      case 'bump': {
        const r = s.rows.byId[a.id]
        return {
          ...s,
          rows: {
            byId: { ...s.rows.byId, [a.id]: { ...r, value: r.value + 1 } },
          },
        }
      }
      case 'bumpAll':
        return mapRows(s, (r) => ({ ...r, value: r.value + 1 }))
      case 'touchAll':
        return mapRows(s, (r) => ({ ...r }))
      case 'other':
        return { ...s, other: s.other + 1 }
      case 'toggle':
        return { ...s, visible: !s.visible }
      default:
        return s
    }
  }
}

/** N rows, each reading its own value through `useSignalSelector`. Row
 *  selectors are inline closures unless `stableSelectors` is set. */
function mountRows(n: number, { stableSelectors = false } = {}) {
  const store = createStore(rowsReducer(n))
  const InlineRow = ({ id }: { id: string }) => {
    const value = useSignalSelector((s: RowsState) => s.rows.byId[id].value)
    return <li>{value}</li>
  }
  const StableRow = ({ id }: { id: string }) => {
    const select = React.useCallback(
      (s: RowsState) => s.rows.byId[id].value,
      [id],
    )
    const value = useSignalSelector(select)
    return <li>{value}</li>
  }
  const RowView = React.memo(stableSelectors ? StableRow : InlineRow)
  const ids = rowIds(n)
  function App() {
    const visible = useSignalSelector((s: RowsState) => s.visible)
    return visible ? (
      <ul>
        {ids.map((id) => (
          <RowView key={id} id={id} />
        ))}
      </ul>
    ) : null
  }
  let view: rtl.RenderResult | undefined
  const mount = countsOf(() => {
    view = rtl.render(
      <SignalProvider store={store}>
        <App />
      </SignalProvider>,
    )
  })
  const dispatch = (action: RowsAction) =>
    countsOf(() =>
      rtl.act(() => {
        store.dispatch(action)
      }),
    )
  return { mount, dispatch, unmount: () => view!.unmount() }
}

/** Mount N rows and promote every row hook to the deep tier. */
function mountPromotedRows(n: number) {
  const rows = mountRows(n)
  const promotion = rows.dispatch({ type: 'bumpAll' })
  expect(promotion.promotions).toBe(n)
  return { ...rows, promotion }
}

describe('counter laws', () => {
  promoteOnFirstHit()

  const mounted: Array<() => void> = []
  afterEach(() => {
    while (mounted.length > 0) mounted.pop()!()
  })
  const track = <T extends { unmount(): void }>(rows: T): T => {
    mounted.push(rows.unmount)
    return rows
  }

  it('a one-row update does the same work at every row count', () => {
    const coarse: Counts[] = []
    const deep: Counts[] = []
    for (const n of SIZES) {
      const rows = track(mountRows(n))
      coarse.push(rows.dispatch({ type: 'bump', id: 'r3' }))
      rows.dispatch({ type: 'bumpAll' })
      deep.push(rows.dispatch({ type: 'bump', id: 'r3' }))
    }
    expect(coarse[0].trackedEvals).toBeGreaterThan(0)
    expect(deep[0].trackedEvals).toBeGreaterThan(0)
    // The diff compares every key of the changed `byId` map, so that one
    // counter is checked separately below.
    const { diffKeys: _c, ...coarseRest } = coarse[0]
    const { diffKeys: _d, ...deepRest } = deep[0]
    for (let i = 1; i < SIZES.length; i++) {
      expect(coarse[i]).toMatchObject(coarseRest)
      expect(deep[i]).toMatchObject(deepRest)
      expect(Object.keys(coarse[i])).toEqual(Object.keys(coarse[0]))
      expect(Object.keys(deep[i])).toEqual(Object.keys(deep[0]))
    }
  })

  it('the diff of a one-row update compares each key of the changed map once', () => {
    // This is the per-dispatch term that grows with the store size on the
    // signals side: diffObject walks Object.keys of every changed object,
    // so a one-key change to an N-key map costs N reference comparisons.
    const extra: number[] = []
    for (const n of SIZES) {
      const rows = track(mountPromotedRows(n))
      const counts = rows.dispatch({ type: 'bump', id: 'r3' })
      extra.push((counts.diffKeys ?? 0) - n)
    }
    expect(extra[0]).toBeGreaterThan(0)
    expect(extra).toEqual(SIZES.map(() => extra[0]))
  })

  it('work for a change to every row grows linearly with the row count', () => {
    const runs = SIZES.map((n) => {
      const rows = track(mountRows(n))
      return {
        n,
        mount: rows.mount,
        promote: rows.dispatch({ type: 'bumpAll' }),
        deep: rows.dispatch({ type: 'bumpAll' }),
      }
    })
    for (const phase of ['mount', 'promote', 'deep'] as const) {
      const keys = Object.keys(runs[0][phase]) as (keyof SignalCounters)[]
      expect(keys.length).toBeGreaterThan(0)
      for (const key of keys) {
        const first = runs[0]
        const last = runs[runs.length - 1]
        const exponent = growthExponent(
          first.n,
          first[phase][key] ?? 0,
          last.n,
          last[phase][key] ?? 0,
        )
        expect(exponent, `${phase} ${key}`).toBeLessThanOrEqual(1.05)
      }
    }
  })

  it('a dispatch that changes no state a hook reads runs no selector', () => {
    for (const n of SIZES) {
      const coarse = track(mountRows(n))
      expect(coarse.dispatch({ type: 'other' })).toEqual({
        dispatches: 1,
        diffNodes: 1,
        diffKeys: 3,
        prefixChecks: 1,
      })
      const deep = track(mountPromotedRows(n))
      expect(deep.dispatch({ type: 'other' })).toEqual({
        dispatches: 1,
        diffNodes: 1,
        diffKeys: 3,
        prefixChecks: 1,
      })
    }
  })

  it('a rerendered row runs its selector again only when the selector is a new function', () => {
    // The dispatch runs each changed hook's selector once. An inline
    // selector is a new function on the rerender, so the hook runs it a
    // second time with the new closure, as stock useSelector does.
    const inline = track(mountPromotedRows(SIZES[0]))
    expect(inline.dispatch({ type: 'bump', id: 'r3' }).trackedEvals).toBe(2)
    const stable = track(mountRows(SIZES[0], { stableSelectors: true }))
    expect(stable.dispatch({ type: 'bumpAll' }).promotions).toBe(SIZES[0])
    expect(stable.dispatch({ type: 'bump', id: 'r3' }).trackedEvals).toBe(1)
  })

  it('a dispatch that returns the same state does no work', () => {
    const rows = track(mountPromotedRows(SIZES[0]))
    expect(rows.dispatch({ type: 'noop' })).toEqual({})
  })

  it('new references with equal values rerun no selector', () => {
    for (const n of SIZES) {
      const rows = track(mountPromotedRows(n))
      const counts = rows.dispatch({ type: 'touchAll' })
      expect(counts.trackedEvals ?? 0).toBe(0)
      expect(counts.probeEvals ?? 0).toBe(0)
      expect(counts.rawEvals ?? 0).toBe(0)
      expect(counts.coarseReruns ?? 0).toBe(0)
    }
  })

  it('live signals and hooks stay bounded by what is mounted, not by history', () => {
    // Each cycle unmounts one group of rows and mounts another group at
    // new paths, then lets the sweeper run. Every group stays in the
    // state, so only releasing unmounted hooks' signals keeps the count
    // flat.
    const n = SIZES[0]
    const groups = 6
    type GroupState = {
      group: number
      rows: Record<string, number>
      other: number
    }
    const initial: GroupState = { group: 0, rows: {}, other: 0 }
    for (let g = 0; g < groups; g++)
      for (let i = 0; i < n; i++) initial.rows[`g${g}r${i}`] = 0
    const reducer = (
      s: GroupState = initial,
      a: { type: 'next' | 'bumpGroup' | 'other' },
    ): GroupState => {
      switch (a.type) {
        case 'next':
          return { ...s, group: s.group + 1 }
        case 'bumpGroup': {
          const rows = { ...s.rows }
          for (let i = 0; i < n; i++) rows[`g${s.group}r${i}`]++
          return { ...s, rows }
        }
        case 'other':
          return { ...s, other: s.other + 1 }
        default:
          return s
      }
    }
    const store = createStore(reducer)
    const RowView = ({ id }: { id: string }) => {
      const value = useSignalSelector((s: GroupState) => s.rows[id])
      return <li>{value}</li>
    }
    function App() {
      const group = useSignalSelector((s: GroupState) => s.group)
      return (
        <ul>
          {Array.from({ length: n }, (_, i) => (
            <RowView key={`g${group}r${i}`} id={`g${group}r${i}`} />
          ))}
        </ul>
      )
    }
    let signals = 0
    let hooks = 0
    const add = (c: Counts) => {
      signals += (c.signalsCreated ?? 0) - (c.signalsReleased ?? 0)
      hooks += (c.hooksMounted ?? 0) - (c.hooksUnmounted ?? 0)
    }
    const capture = createRegistryCapture()
    let view: rtl.RenderResult | undefined
    add(
      countsOf(() => {
        view = rtl.render(
          <SignalProvider store={store}>
            <capture.Capture />
            <App />
          </SignalProvider>,
        )
      }),
    )
    mounted.push(() => view!.unmount())
    const dispatch = (type: 'next' | 'bumpGroup' | 'other') =>
      add(
        countsOf(() =>
          rtl.act(() => {
            store.dispatch({ type })
          }),
        ),
      )
    const live: Array<{ signals: number; hooks: number; stats: unknown }> = []
    for (let cycle = 0; cycle < groups; cycle++) {
      if (cycle > 0) dispatch('next')
      dispatch('bumpGroup')
      for (let i = 0; i <= SWEEP_DELAY; i++) dispatch('other')
      // debugStats also covers prefix and child-index entries, which the
      // sweeper releases and the signal counters do not see.
      live.push({ signals, hooks, stats: capture.registry().debugStats() })
    }
    // The first group switch promotes the `group` hook, which adds one
    // signal; from then on every cycle must end at the same counts.
    // debugStats is dev-only, and this suite runs in development.
    expect(live[1].hooks).toBe(n + 1)
    expect(live[1].signals).toBe(n + 1)
    for (const entry of live.slice(1)) expect(entry).toEqual(live[1])
  })
})
