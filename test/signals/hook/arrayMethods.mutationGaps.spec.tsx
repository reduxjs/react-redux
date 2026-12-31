import * as rtl from '@testing-library/react'
import { legacy_createStore as createStore } from 'redux'
import { SignalProvider } from '../../../src/signals/SignalProvider'
import { useSignalSelector } from '../../../src/signals/useSignalSelector'
import { promoteOnFirstHit } from '../helpers/env'
import { replaceReducer } from '../helpers/react'

type Item = { id: number; on?: boolean; tag?: string }
type State = { n: number; items: Item[] }
type Case<S> = [name: string, initial: S, next: S, select: (s: S) => unknown]

describe('array method reads', () => {
  promoteOnFirstHit()

  function expectUpdate<S extends object>(
    initial: S,
    next: S,
    select: (s: S) => unknown,
  ) {
    type Counted = S & { n: number }
    const withCount = (s: { n: number }) => select(s as Counted)
    const store = createStore(replaceReducer, { ...initial, n: 0 })
    const seen: { current: unknown } = { current: undefined }
    function Reader() {
      seen.current = useSignalSelector(
        (s: { n: number }) => `${s.n}:${withCount(s)}`,
      )
      return null
    }
    rtl.render(
      <SignalProvider store={store}>
        <Reader />
      </SignalProvider>,
    )
    const replace = (payload: S & { n: number }) =>
      rtl.act(() => {
        store.dispatch({ type: 'replace', payload })
      })
    // The changed counter moves the hook out of the coarse tier.
    replace({ ...initial, n: 1 })
    expect(seen.current).toBe(`1:${select(initial)}`)
    replace({ ...next, n: 1 })
    expect(seen.current).toBe(`1:${select(next)}`)
    expect(select(next)).not.toBe(select(initial))
  }

  const a: Item = { id: 1, on: false }
  const b: Item = { id: 2, on: false }
  const bare: Item = { id: 3 }
  const aOn: Item = { id: 1, on: true }
  const bOn: Item = { id: 2, on: true }
  const isOff = (item: Item) => !item.on
  const isUnset = (item: Item) => item.on === undefined
  const st = (items: Item[]): State => ({ n: 0, items })
  const ids = (items: Item[]) => items.map((item) => item.id).join()

  const structure: Case<State>[] = [
    [
      'find: a match is inserted first',
      st([aOn, bOn]),
      st([{ id: 4, on: true }, aOn, bOn]),
      (s) => s.items.find((i) => i.on)?.id,
    ],
    [
      'find: no match, one is appended',
      st([a, b]),
      st([a, b, bare]),
      (s) => s.items.find(isUnset)?.id,
    ],
    [
      'find: no match, one is inserted',
      st([a, b]),
      st([a, bare, b]),
      (s) => s.items.find(isUnset)?.id,
    ],
    [
      'findLast: matches swap places',
      st([aOn, bOn]),
      st([bOn, aOn]),
      (s) => s.items.findLast((i) => i.on)?.id,
    ],
    [
      'findLast: a later match is appended',
      st([bare, a]),
      st([bare, a, { id: 4 }]),
      (s) => s.items.findLast(isUnset)?.id,
    ],
    [
      'findLast: no match, one is appended',
      st([a, b]),
      st([a, b, bare]),
      (s) => s.items.findLast(isUnset)?.id,
    ],
    [
      'findIndex: an earlier element is removed',
      st([a, bOn]),
      st([bOn]),
      (s) => s.items.findIndex((i) => i.on),
    ],
    [
      'findIndex: elements swap places',
      st([a, bOn]),
      st([bOn, a]),
      (s) => s.items.findIndex((i) => i.on),
    ],
    [
      'findIndex: no match, one is appended',
      st([a, b]),
      st([a, b, bare]),
      (s) => s.items.findIndex(isUnset),
    ],
    [
      'findLastIndex: an earlier element is removed',
      st([a, bOn]),
      st([bOn]),
      (s) => s.items.findLastIndex((i) => i.on),
    ],
    [
      'findLastIndex: elements swap places',
      st([a, bOn]),
      st([bOn, a]),
      (s) => s.items.findLastIndex((i) => i.on),
    ],
    [
      'findLastIndex: a later match is appended',
      st([bare, a]),
      st([bare, a, { id: 4 }]),
      (s) => s.items.findLastIndex(isUnset),
    ],
    [
      'findLastIndex: no match, one is appended',
      st([a, b]),
      st([a, b, bare]),
      (s) => s.items.findLastIndex(isUnset),
    ],
    [
      'filter: a match is removed',
      st([a, b]),
      st([a]),
      (s) => s.items.filter(isOff).length,
    ],
    [
      'filter: a match is appended',
      st([a, b]),
      st([a, b, bare]),
      (s) => s.items.filter(isOff).length,
    ],
    [
      'filter: matches swap places',
      st([a, b]),
      st([b, a]),
      (s) => ids(s.items.filter(isOff)),
    ],
    [
      'filter: no match, one is appended',
      st([a, b]),
      st([a, b, bare]),
      (s) => s.items.filter(isUnset).length,
    ],
    [
      'map: an element is removed',
      st([a, b]),
      st([a]),
      (s) => s.items.map((i) => i.on).length,
    ],
    [
      'map: an element is appended',
      st([a, b]),
      st([a, b, bare]),
      (s) => s.items.map((i) => i.on).length,
    ],
    [
      'map: elements swap places',
      st([a, b]),
      st([b, a]),
      (s) => s.items.map((i) => i.id).join(),
    ],
    [
      'some: no match, one is appended',
      st([a, b]),
      st([a, b, bare]),
      (s) => s.items.some(isUnset),
    ],
    [
      'every: a counterexample is appended',
      st([a, b]),
      st([a, b, bare]),
      (s) => s.items.every((i) => i.on === false),
    ],
  ]
  it.each(structure)('%s', (_name, initial, next, select) => {
    expectUpdate(initial, next, select)
  })

  const callbackReads: Case<State>[] = [
    [
      'in operator in a callback',
      st([a]),
      st([{ ...a, tag: 'x' }]),
      (s) => s.items.filter((i) => i.on || 'tag' in i).length,
    ],
    [
      'Object.keys in a callback',
      st([a]),
      st([{ ...a, tag: 'x' }]),
      (s) => s.items.filter((i) => i.on || Object.keys(i).length > 2).length,
    ],
  ]
  it.each(callbackReads)('%s', (_name, initial, next, select) => {
    expectUpdate(initial, next, select)
  })

  it('scans primitives mixed with objects', () => {
    expectUpdate<{ items: (string | { on: boolean })[] }>(
      { items: [{ on: false }, 'a'] },
      { items: [{ on: false }, 'b'] },
      (s) => s.items.some((i) => (typeof i === 'string' ? i === 'b' : i.on)),
    )
  })

  it('compares nested arrays passed from a callback by identity', () => {
    const row1 = [1]
    const row2 = [2]
    expectUpdate<{ rows: number[][]; picked: number[][] }>(
      { rows: [row1, row2], picked: [row1] },
      { rows: [row1, row2], picked: [row1, row2] },
      (s) => s.rows.filter((row) => s.picked.includes(row)).length,
    )
  })

  it('finds an element of the same state with lastIndexOf', () => {
    expectUpdate<State>(
      st([a, b]),
      st([bare, a, b]),
      (s) => `${s.items.lastIndexOf(s.items[0])}/${s.items.length}`,
    )
  })

  it('reads whatever element is first after an insert', () => {
    expectUpdate(st([a, b]), st([bare, a, b]), (s) => s.items[0].id)
  })

  it('reads whatever element is second after an earlier one is removed', () => {
    expectUpdate(st([a, b, bare]), st([b, bare]), (s) => s.items[1].id)
  })

  it('keeps a field read between two key listings of the same object', () => {
    expectUpdate(
      { form: { name: 'a', other: 1 } },
      { form: { name: 'b', other: 1 } },
      ({ form }) =>
        Object.keys(form).length + form.name + Object.keys(form).length,
    )
  })
})
