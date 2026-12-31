import * as rtl from '@testing-library/react'
import { legacy_createStore as createStore } from 'redux'
import { SignalProvider } from '../../../src/signals/SignalProvider'
import { useSignalSelector } from '../../../src/signals/useSignalSelector'
import { promoteOnFirstHit } from '../helpers/env'
import { replaceReducer } from '../helpers/react'

describe('array shapes the diff handles separately', () => {
  promoteOnFirstHit()

  function renderSelector<S extends object, R>(
    warmUp: S,
    initial: S,
    select: (s: S) => R,
  ) {
    const store = createStore(replaceReducer, warmUp)
    const seen: { current: R | undefined } = { current: undefined }
    function Reader() {
      seen.current = useSignalSelector(select)
      return null
    }
    rtl.render(
      <SignalProvider store={store}>
        <Reader />
      </SignalProvider>,
    )
    const replace = (payload: S) =>
      rtl.act(() => {
        store.dispatch({ type: 'replace', payload })
      })
    // A changed value moves the hook out of the coarse tier.
    replace(initial)
    return { seen, replace }
  }

  it('updates a field of an element in an array without keys', () => {
    const { seen, replace } = renderSelector(
      { items: [{ v: 0 }, { v: 0 }] },
      { items: [{ v: 1 }, { v: 0 }] },
      (s) => s.items[0].v,
    )
    replace({ items: [{ v: 2 }, { v: 0 }] })
    expect(seen.current).toBe(2)
  })

  it('updates a field when an array is replaced by an object', () => {
    type State = { data: Record<number, { v: number }> }
    const { seen, replace } = renderSelector<State, number>(
      { data: [{ v: 0 }] },
      { data: [{ v: 1 }] },
      (s) => s.data[0].v,
    )
    replace({ data: { 0: { v: 2 } } })
    expect(seen.current).toBe(2)
  })

  it('updates a scan when an object element becomes null', () => {
    type State = { items: ({ on: boolean } | null)[] }
    const { seen, replace } = renderSelector<State, boolean>(
      { items: [{ on: true }, { on: false }] },
      { items: [{ on: false }, { on: false }] },
      (s) => s.items.some((item) => item === null || item.on),
    )
    replace({ items: [{ on: false }, null] })
    expect(seen.current).toBe(true)
  })

  it('updates an element without a key inside a keyed array', () => {
    type State = { items: { id?: number; v: number }[] }
    const first = { id: 1, v: 0 }
    const { seen, replace } = renderSelector<State, number>(
      { items: [first, { v: 0 }] },
      { items: [first, { v: 1 }] },
      (s) => s.items[1].v,
    )
    replace({ items: [first, { v: 2 }] })
    expect(seen.current).toBe(2)
  })

  type Item = { id?: number; on?: boolean; v?: number }
  type Items = { items: Item[] }
  const someOn = (s: Items) => s.items.some((item) => item.on)
  const firstOn = (s: Items) => s.items.find((item) => item.on)?.id
  const secondValue = (s: Items) => s.items[1]?.v ?? 'none'
  const a = { id: 1, on: false, v: 0 }
  const b = { id: 2, on: false, v: 0 }
  const aOn = { ...a, on: true }
  const bOn = { ...b, on: true }

  // name, warm-up items, initial items, next items, selector
  const changes: [string, Item[], Item[], Item[], (s: Items) => unknown][] = [
    [
      'scans a keyed element that changed while another was removed',
      [{ ...a, on: true }, b],
      [a, b],
      [{ ...b, on: true }],
      someOn,
    ],
    [
      'finds the first match after keyed elements swap places',
      [a, bOn],
      [aOn, bOn],
      [bOn, aOn],
      firstOn,
    ],
    [
      'scans an element without a key that arrives as a keyed one leaves',
      [{ ...a, on: true }, b],
      [a, b],
      [b, { on: true }],
      someOn,
    ],
    [
      'reads an element without a key after a keyed one is appended',
      [a, { v: 0 }],
      [a, { v: 1 }],
      [a, { v: 2 }, b],
      secondValue,
    ],
    [
      'reads a keyed element that replaces one without a key',
      [a, { v: 0 }],
      [a, { v: 1 }],
      [a, { id: 2, v: 5 }],
      secondValue,
    ],
    [
      'reads an element without a key that is removed',
      [a, { v: 0 }],
      [a, { v: 1 }],
      [a],
      secondValue,
    ],
    [
      'scans an appended element in an array without keys',
      [{ on: true }],
      [{ on: false }],
      [{ on: false }, { on: true }],
      someOn,
    ],
    [
      'scans a changed element in an array without keys',
      [{ on: true }, { on: false }],
      [{ on: false }, { on: false }],
      [{ on: false }, { on: true }],
      someOn,
    ],
    [
      'reads a removed element in an array without keys',
      [{ v: 0 }, { v: 0 }],
      [{ v: 0 }, { v: 1 }],
      [{ v: 0 }],
      secondValue,
    ],
  ]

  it.each(changes)('%s', (_name, warmUp, initial, next, select) => {
    const { seen, replace } = renderSelector<Items, unknown>(
      { items: warmUp },
      { items: initial },
      select,
    )
    expect(seen.current).toBe(select({ items: initial }))
    replace({ items: next })
    expect(seen.current).toBe(select({ items: next }))
    expect(select({ items: next })).not.toBe(select({ items: initial }))
  })
})
