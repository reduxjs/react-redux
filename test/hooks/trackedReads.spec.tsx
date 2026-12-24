/**
 * Tracked reads: each scenario runs a selector over a series of states and
 * compares what the component rendered with the same selector run directly
 * on the raw state.
 */
import * as rtl from '@testing-library/react'
import * as React from 'react'
import { createStore } from 'redux'
import { createSelector, weakMapMemoize } from 'reselect'
import { produce } from 'immer'
import { Provider, useSelector } from 'react-redux'

interface Scenario<S extends object, R> {
  states: [S, S, ...S[]]
  select: (state: S) => R
  view?: (selected: R) => unknown
}

const quiet = {
  devModeChecks: {
    stabilityCheck: 'never',
    identityFunctionCheck: 'never',
  },
} as const

function renderStates<S extends object, R>(
  first: S,
  select: (state: S) => R,
  view: (selected: R) => unknown,
) {
  const store = createStore(
    (state: S = first, action: { type: string; next?: S }): S =>
      action.next ?? state,
  )
  const seen: { value: unknown } = { value: undefined }
  function Reader() {
    const value = view(useSelector(select, quiet))
    React.useLayoutEffect(() => {
      seen.value = value
    })
    return null
  }
  rtl.render(
    <Provider store={store}>
      <Reader />
    </Provider>,
  )
  const show = (next: S) =>
    rtl.act(() => {
      store.dispatch({ type: 'show', next })
    })
  return { seen, show }
}

// Neither tracking hook can record a read made after the selector returned.
// `useSliceTrackedSelector` also misses presence checks on a root key whose
// value is `undefined`, and `useSignalSelector` does not track symbol keys.
const IS_SLICE_TRACKED = process.env.TEST_IMPL === 'sliceTracked'
const IS_SIGNALS = process.env.TEST_IMPL === 'signals'
const lateRead = IS_SLICE_TRACKED || IS_SIGNALS ? it.fails : it
const undefinedRootKey = IS_SLICE_TRACKED ? it.fails : it
const symbolKey = IS_SIGNALS ? it.fails : it

function follows<S extends object, R>(
  name: string,
  { states, select, view = (r) => r }: Scenario<S, R>,
  test: typeof it | typeof it.fails = it,
) {
  test(name, () => {
    const expected = states.map((state) => view(select(state)))
    for (let i = 1; i < expected.length; i++) {
      expect(expected[i]).not.toEqual(expected[i - 1])
    }
    const { seen, show } = renderStates(states[0], select, view)
    expect(seen.value).toEqual(expected[0])
    states.slice(1).forEach((state, i) => {
      show(state)
      expect(seen.value).toEqual(expected[i + 1])
    })
  })
}

afterEach(() => {
  rtl.cleanup()
})

describe('returning an object after reading part of it', () => {
  const pet = (type: string, weight: number) => ({ pet: { type, weight } })

  follows('updates when a sibling of the field that was read changes', {
    states: [pet('cat', 1), pet('cat', 2), pet('cat', 3)],
    select: (s) => (s.pet.type === 'cat' ? s.pet : null),
    view: (p) => p?.weight,
  })

  follows('updates when a same-length array is replaced after reading length', {
    states: [{ names: ['a', 'b'] }, { names: ['a', 'c'] }],
    select: (s) => (s.names.length > 0 ? s.names : []),
    view: (names) => names.join(),
  })

  follows('updates a nested object returned inside a new array', {
    states: [
      { a: { b: { c: 1 } }, z: 0 },
      { a: { b: { c: 2 } }, z: 0 },
    ],
    select: (s) => [s.a.b, s.z] as const,
    view: ([b]) => b.c,
  })

  follows('updates objects held in a frozen result', {
    states: [{ a: { v: 1 } }, { a: { v: 2 } }],
    select: (s) => Object.freeze({ inner: s.a }),
    view: (r) => r.inner.v,
  })

  follows('updates objects held in a frozen array result', {
    states: [{ a: { v: 1 } }, { a: { v: 2 } }],
    select: (s) => Object.freeze([s.a]),
    view: (r) => r[0].v,
  })

  follows('updates objects exposed by a getter on the result', {
    states: [{ a: { v: 1 } }, { a: { v: 2 } }],
    select: (s) => ({
      get inner() {
        return s.a
      },
    }),
    view: (r) => r.inner.v,
  })

  follows('updates objects behind a read-only property of the result', {
    states: [{ a: { v: 1 } }, { a: { v: 2 } }],
    select: (s) =>
      Object.defineProperty({} as { inner: { v: number } }, 'inner', {
        value: s.a,
        enumerable: true,
      }),
    view: (r) => r.inner.v,
  })

  follows(
    'updates a value read later by a returned function',
    {
      states: [{ a: 1 }, { a: 2 }],
      select: (s) => () => s.a,
      view: (read) => read(),
    },
    // Reading no keys subscribes `useSliceTrackedSelector` to every change.
    IS_SIGNALS ? it.fails : it,
  )

  follows(
    'updates a value read later when the selector also read another key',
    {
      states: [
        { a: 1, b: 1 },
        { a: 2, b: 1 },
      ],
      select: (s) => {
        const { b } = s
        return () => s.a + b
      },
      view: (read) => read(),
    },
    lateRead,
  )
})

describe('array length and indexes', () => {
  follows('updates a length that grows and shrinks', {
    states: [{ xs: [1] }, { xs: [1, 2] }, { xs: [] as number[] }],
    select: (s) => s.xs.length,
  })

  follows('updates an index that truncation removes and a push restores', {
    states: [{ xs: [1, 2, 3] }, { xs: [1] }, { xs: [1, 2, 9] }],
    select: (s) => s.xs[2],
  })

  follows('updates a nested field when its element is truncated away', {
    states: [
      { xs: [{ v: 1 }, { v: 2 }] },
      { xs: [{ v: 1 }] },
      { xs: [{ v: 1 }, { v: 3 }] },
    ],
    select: (s) => s.xs[1]?.v,
  })

  follows('updates the last element read through length', {
    states: [{ xs: [1, 2] }, { xs: [1, 2, 3] }, { xs: [1, 2, 4] }],
    select: (s) => s.xs[s.xs.length - 1],
  })

  follows('updates the last element read through at', {
    states: [{ xs: [1, 2] }, { xs: [1, 2, 3] }, { xs: [1, 2, 4] }],
    select: (s) => s.xs.at(-1),
  })

  follows('updates an index presence check', {
    states: [{ xs: [1, 2] }, { xs: [1] }],
    select: (s) => 1 in s.xs,
  })
})

describe('array methods', () => {
  const list = (...vs: number[]) => ({ xs: vs.map((v, id) => ({ id, v })) })

  follows('updates includes and indexOf on primitives', {
    states: [{ xs: [1, 2] }, { xs: [2, 1] }, { xs: [2, 3] }],
    select: (s) => [s.xs.includes(1), s.xs.indexOf(2)],
  })

  follows('updates indexOf for an object held elsewhere in state', {
    states: (() => {
      const [a, b] = [{ id: 'a' }, { id: 'b' }]
      const list = [a, b]
      return [
        { list, selected: a },
        { list, selected: b },
        { list: [b, a], selected: b },
      ]
    })(),
    select: (s) => s.list.indexOf(s.selected),
  })

  follows('updates a filter and map chain', {
    states: [list(1, 5), list(6, 5), list(6, 0)],
    select: (s) => s.xs.filter((x) => x.v > 3).map((x) => x.v),
  })

  follows('updates find when an earlier element starts to match', {
    states: [list(0, 5), list(7, 5), list(0, 8)],
    select: (s) => s.xs.find((x) => x.v > 3)?.v,
  })

  follows('updates findLast when a later element starts to match', {
    states: [list(5, 0), list(5, 7)],
    select: (s) => s.xs.findLast((x) => x.v > 3)?.v,
  })

  follows('updates some and every', {
    states: [list(0, 0), list(0, 4), list(4, 4)],
    select: (s) => [s.xs.some((x) => x.v > 3), s.xs.every((x) => x.v > 3)],
  })

  follows('updates slice, concat, join and reduce', {
    states: [{ xs: [1, 2, 3] }, { xs: [1, 2, 4] }, { xs: [1, 2] }],
    select: (s) => [
      s.xs.slice(1),
      s.xs.concat([0]),
      s.xs.join('-'),
      s.xs.reduce((sum, x) => sum + x, 0),
    ],
  })

  follows('updates flat and flatMap', {
    states: [{ xs: [[1], [2]] }, { xs: [[1], [2, 3]] }],
    select: (s) => [s.xs.flat(), s.xs.flatMap((x) => x)],
  })

  follows('updates spread, destructuring and entries', {
    states: [list(1, 2), list(1, 3), list(1)],
    select: (s) => {
      const [first, ...rest] = s.xs
      return [
        first.v,
        rest.map((x) => x.v),
        [...s.xs.entries()].map(([i, x]) => i * 10 + x.v),
      ]
    },
  })

  follows('updates a sorted copy', {
    states: [list(3, 1), list(3, 4), list(0, 4)],
    select: (s) => [...s.xs].sort((a, b) => a.v - b.v).map((x) => x.v),
  })
})

describe('own keys and presence', () => {
  type Loose = { a: number; c?: number }
  type Nested = { n: Loose }

  follows(
    'updates a root `in` check for a key added as undefined',
    {
      states: [{ a: 1 } as Loose, { a: 1, c: undefined }, { a: 1 }],
      select: (s) => 'c' in s,
    },
    undefinedRootKey,
  )

  follows(
    'updates a root Object.hasOwn check for a key added as undefined',
    {
      states: [{ a: 1 } as Loose, { a: 1, c: undefined }, { a: 1 }],
      select: (s) => Object.hasOwn(s, 'c'),
    },
    undefinedRootKey,
  )

  follows('updates a nested `in` check for a key added as undefined', {
    states: [
      { n: { a: 1 } } as Nested,
      { n: { a: 1, c: undefined } },
      { n: { a: 1 } },
      { n: { a: 1, c: undefined } },
    ],
    select: (s) => 'c' in s.n,
  })

  follows('updates a nested hasOwnProperty call', {
    states: [{ n: { a: 1 } } as Nested, { n: { a: 1, c: 2 } }, { n: { a: 1 } }],
    select: (s) => s.n.hasOwnProperty('c'),
  })

  follows('updates root keys when a key is added as undefined', {
    states: [{ a: 1 } as Loose, { a: 1, c: undefined }, { a: 1 }],
    select: (s) => Object.keys(s).join(),
  })

  follows('updates root keys when only their order changes', {
    states: [{ a: 1, c: 2 } as Loose, { c: 2, a: 1 }],
    select: (s) => Object.keys(s).join(),
  })

  follows('updates nested keys when only their order changes', {
    states: [{ n: { a: 1, c: 2 } } as Nested, { n: { c: 2, a: 1 } }],
    select: (s) => Object.keys(s.n).join(),
  })

  follows('updates a JSON string when only nested key order changes', {
    states: [{ n: { a: 1, c: 2 } } as Nested, { n: { c: 2, a: 1 } }],
    select: (s) => JSON.stringify(s.n),
  })

  follows('updates a spread copy when a nested property is deleted', {
    states: [{ n: { a: 1, c: 2 } } as Nested, { n: { a: 1 } }],
    select: (s) => ({ ...s.n }),
    view: (copy) => Object.keys(copy),
  })

  follows('updates a for-in loop', {
    states: [{ n: { a: 1 } } as Nested, { n: { a: 1, c: 2 } }],
    select: (s) => {
      const keys: string[] = []
      for (const key in s.n) keys.push(key)
      return keys
    },
  })

  follows('updates a rest copy that leaves out the changed key', {
    states: [{ a: 1, c: 1 } as Loose, { a: 2, c: 1 }, { a: 2, c: 5 }],
    select: ({ a, ...rest }) => [a, rest.c],
  })

  const byId = (value: number) => {
    const ids = ['', 'a.b', 'a/b', '01', '1', 'length', 'constructor', '$', '~']
    return {
      byId: Object.fromEntries(ids.map((id, i) => [id, { v: value + i }])),
    }
  }
  for (const id of Object.keys(byId(0).byId)) {
    follows(`updates an entity whose id is ${JSON.stringify(id)}`, {
      states: [byId(0), byId(100)],
      select: (s) => s.byId[id].v,
    })
  }

  follows('updates a root key named like an Object.prototype member', {
    states: [
      { constructor: 1, toString: 1 } as Record<string, unknown>,
      { constructor: 2, toString: 1 },
    ],
    select: (s) => s.constructor,
  })

  follows('updates an inherited name once it becomes an own key', {
    states: [{} as Record<string, unknown>, { valueOf: 5 }],
    select: (s) => typeof s.valueOf,
  })
})

describe('conditional reads', () => {
  const flags = (f1: boolean, f2: boolean, v = 0) => ({ f1, f2, v })

  follows('updates a value guarded by two flags in any order', {
    states: [
      flags(false, false, 1),
      flags(true, true, 1),
      flags(true, false, 1),
      flags(true, true, 2),
      flags(false, true, 2),
      flags(true, true, 3),
    ],
    select: (s) => (s.f1 && s.f2 ? s.v : null),
  })

  follows('resumes a dependency that was dropped', {
    states: [
      { on: true, n: { v: 1 } },
      { on: false, n: { v: 2 } },
      { on: true, n: { v: 2 } },
      { on: true, n: { v: 3 } },
    ],
    select: (s) => (s.on ? s.n.v : 'off'),
  })

  follows('follows an id to a different entity', {
    states: [
      {
        id: 'a',
        byId: { a: { v: 1 }, b: { v: 2 } } as Record<string, { v: number }>,
      },
      { id: 'b', byId: { a: { v: 1 }, b: { v: 2 } } },
      { id: 'b', byId: { a: { v: 1 }, b: { v: 3 } } },
      { id: 'c', byId: { a: { v: 1 }, b: { v: 3 } } },
      { id: 'c', byId: { a: { v: 1 }, b: { v: 3 }, c: { v: 4 } } },
    ],
    select: (s) => s.byId[s.id]?.v,
  })
})

describe('values that change kind', () => {
  type Any = { x: unknown }

  follows('updates a truthiness check through null, object and undefined', {
    states: [{ x: null } as Any, { x: {} }, { x: undefined }, { x: [] }],
    select: (s) => Boolean(s.x),
  })

  follows('updates typeof and Array.isArray', {
    states: [
      { x: { 0: 'a' } } as Any,
      { x: ['a'] },
      { x: 'a' },
      { x: 1 },
      { x: null },
    ],
    select: (s) => [typeof s.x, Array.isArray(s.x)],
  })

  follows('updates a nested read when its parent disappears and returns', {
    states: [
      { u: { p: { name: 'x' } } } as {
        u: { p: { name: string } | null } | null
      },
      { u: null },
      { u: { p: null } },
      { u: { p: { name: 'y' } } },
    ],
    select: (s) => (s.u === null ? 'no user' : (s.u.p?.name ?? 'no profile')),
  })

  follows('updates between a number, NaN and undefined', {
    states: [{ x: 1 } as Any, { x: NaN }, { x: undefined }, { x: NaN }],
    select: (s) => String(s.x),
  })
})

describe('values that are not plain objects', () => {
  follows('updates a replaced Date', {
    states: [{ n: { d: new Date(0) } }, { n: { d: new Date(5) } }],
    select: (s) => s.n.d.getTime(),
  })

  follows('updates a returned Date', {
    states: [{ n: { d: new Date(0) } }, { n: { d: new Date(5) } }],
    select: (s) => s.n.d,
    view: (d) => d.getTime(),
  })

  follows('updates a replaced RegExp', {
    states: [{ n: { r: /a/ } }, { n: { r: /b/ } }],
    select: (s) => s.n.r.test('a'),
  })

  follows('updates a replaced Map', {
    states: [
      { n: { m: new Map([['k', 1]]) } },
      { n: { m: new Map([['k', 2]]) } },
      { n: { m: new Map<string, number>() } },
    ],
    select: (s) => [s.n.m.get('k'), s.n.m.size],
  })

  follows('updates a replaced Set', {
    states: [{ n: { m: new Set([1]) } }, { n: { m: new Set([2]) } }],
    select: (s) => s.n.m.has(1),
  })

  class Point {
    #x: number
    constructor(x: number) {
      this.#x = x
    }
    get x() {
      return this.#x
    }
  }
  follows('updates a replaced class instance with private fields', {
    states: [{ n: { p: new Point(1) } }, { n: { p: new Point(2) } }],
    select: (s) => s.n.p.x,
  })

  it('renders a React element held in state and its replacement', () => {
    type S = { n: { el: React.ReactElement; title: string } }
    const store = createStore(
      (
        state: S = { n: { el: <b data-testid="el">one</b>, title: 't' } },
        action: { type: string; next?: S },
      ) => action.next ?? state,
    )
    const View = () => {
      const { el, title } = useSelector(
        (s: S) => ({ el: s.n.el, title: s.n.title }),
        {
          ...quiet,
          equalityFn: (a, b) => a.el === b.el && a.title === b.title,
        },
      )
      return <div title={title}>{el}</div>
    }
    rtl.render(
      <Provider store={store}>
        <View />
      </Provider>,
    )
    expect(rtl.screen.getByTestId('el').textContent).toBe('one')
    rtl.act(() => {
      store.dispatch({
        type: 'show',
        next: { n: { el: <b data-testid="el">two</b>, title: 't' } },
      })
    })
    expect(rtl.screen.getByTestId('el').textContent).toBe('two')
  })

  follows('updates a replaced typed array', {
    states: [
      { n: { bytes: new Uint8Array([1]) } },
      { n: { bytes: new Uint8Array([2]) } },
    ],
    select: (s) => s.n.bytes[0],
  })
})

describe('unusual property definitions', () => {
  const withGetter = (first: string) => ({
    n: {
      first,
      get full() {
        return `${this.first}!`
      },
    },
  })
  follows('updates a value computed by a getter in state', {
    states: [withGetter('a'), withGetter('b')],
    select: (s) => s.n.full,
  })

  const withContainerGetter = (v: number) => ({
    n: {
      get inner() {
        return { v }
      },
    },
  })
  follows('updates a field read through a getter that returns an object', {
    states: [withContainerGetter(1), withContainerGetter(2)],
    select: (s) => s.n.inner.v,
  })

  const hidden = (v: number) => ({
    n: Object.defineProperty({ shown: 1 }, 'hidden', {
      value: v,
      enumerable: false,
    }) as { shown: number; hidden: number },
  })
  follows('updates a non-enumerable property', {
    states: [hidden(1), hidden(2)],
    select: (s) => s.n.hidden,
  })

  const hiddenRoot = (v: number) =>
    Object.defineProperty({ shown: 1 }, 'hidden', {
      value: v,
      enumerable: false,
    }) as { shown: number; hidden: number }
  follows('updates a non-enumerable root property', {
    states: [hiddenRoot(1), hiddenRoot(2)],
    select: (s) => s.hidden,
  })

  const tag = Symbol('tag')
  follows('updates a symbol property on a nested object', {
    states: [{ n: { [tag]: 1 } }, { n: { [tag]: 2 } }],
    select: (s) => s.n[tag],
  })

  follows(
    'updates a symbol property on the root',
    {
      states: [{ [tag]: 1 }, { [tag]: 2 }],
      select: (s) => s[tag],
    },
    symbolKey,
  )

  follows(
    'updates a symbol property read together with a string property',
    {
      states: [{ n: { [tag]: 1, a: 1 } }, { n: { [tag]: 2, a: 1 } }],
      select: (s) => [s.n.a, s.n[tag]],
    },
    symbolKey,
  )

  follows(
    'updates a symbol property on the root read with a string key',
    {
      states: [
        { [tag]: 1, a: 1 },
        { [tag]: 2, a: 1 },
      ],
      select: (s) => [s.a, s[tag]],
    },
    symbolKey,
  )

  const readOnly = (v: number) => ({
    n: Object.defineProperty({} as { o: { v: number } }, 'o', {
      value: { v },
      enumerable: true,
      writable: false,
      configurable: false,
    }),
  })
  follows('reads objects through read-only, non-configurable properties', {
    states: [readOnly(1), readOnly(2)],
    select: (s) => [s.n.o.v, Object.values(s.n)[0].v],
  })

  const readOnlyRoot = (v: number) =>
    Object.freeze({ o: Object.freeze({ v, list: Object.freeze([{ v }]) }) })
  follows('enumerates and spreads frozen state', {
    states: [readOnlyRoot(1), readOnlyRoot(2)],
    select: (s) => {
      const copy = { ...s }
      return [
        copy.o.v,
        Object.entries(s).map(([, o]) => o.v),
        copy.o.list.map((x) => x.v),
        Object.getOwnPropertyDescriptor(s.o, 'v')?.value,
      ]
    },
  })

  const nullProto = (v: number) => {
    const n: { v: number } = Object.create(null)
    n.v = v
    return { n }
  }
  follows('updates a field on an object without a prototype', {
    states: [nullProto(1), nullProto(2)],
    select: (s) => s.n.v,
  })
})

describe('shared and circular references', () => {
  interface Tree {
    v: number
    self?: Tree
  }
  const cyclic = (v: number) => {
    const node: Tree = { v }
    node.self = node
    return { node }
  }
  follows('updates a field read through a circular reference', {
    states: [cyclic(1), cyclic(2)],
    select: (s) => s.node.self?.self?.v,
  })

  const shared = { v: 1 }
  follows('updates one alias of an object when only that alias is replaced', {
    states: [
      { a: shared, b: shared },
      { a: shared, b: { v: 2 } },
      { a: { v: 3 }, b: { v: 2 } },
    ],
    select: (s) => [s.a.v, s.b.v],
  })

  follows('updates a comparison between two slots', {
    states: [
      { a: shared, b: shared },
      { a: shared, b: { v: 1 } },
      { a: shared, b: shared },
    ],
    select: (s) => s.a === s.b,
  })
})

describe('memoized selectors', () => {
  interface Todos {
    todos: { id: number; done: boolean; title: string }[]
    query: string
    n: number
  }
  const base: Todos = {
    todos: [
      { id: 1, done: false, title: 'aa' },
      { id: 2, done: true, title: 'ab' },
    ],
    query: 'a',
    n: 0,
  }
  const edit = (from: Todos, recipe: (draft: Todos) => void) =>
    produce(from, recipe)
  const s1 = edit(base, (d) => void (d.todos[0].done = true))
  const s2 = edit(s1, (d) => void (d.query = 'ab'))
  const s3 = edit(s2, (d) => void (d.todos[1].title = 'b'))
  const s4 = edit(
    s3,
    (d) => void d.todos.push({ id: 3, done: true, title: 'abc' }),
  )

  for (const [label, memoize] of [
    ['weakMapMemoize', weakMapMemoize],
  ] as const) {
    const make = () => {
      const selectDone = createSelector(
        [(s: Todos) => s.todos],
        (todos) => todos.filter((t) => t.done),
        { memoize },
      )
      const selectMatching = createSelector(
        [selectDone, (s: Todos) => s.query],
        (done, query) => done.filter((t) => t.title.includes(query)),
        { memoize },
      )
      return createSelector(
        [selectMatching, (s: Todos) => s.n],
        (matching, n) => ({ titles: matching.map((t) => t.title), n }),
        { memoize },
      )
    }
    follows(`updates three nested Reselect selectors using ${label}`, {
      states: [base, s1, s2, s3, s4, edit(s4, (d) => void (d.n = 1))],
      select: make(),
      view: ({ titles, n }) => [titles.join(), n],
    })
  }

  it('updates two components that share a nested memoized selector', () => {
    const inner = createSelector([(s: Todos) => s.todos], (todos) =>
      todos.map((t) => t.title),
    )
    const joined = createSelector([inner], (titles) => titles.join())
    const store = createStore(
      (state: Todos = base, action: { type: string; next?: Todos }) =>
        action.next ?? state,
    )
    const One = () => <i data-testid="one">{useSelector(inner).length}</i>
    const Two = () => <i data-testid="two">{useSelector(joined)}</i>
    rtl.render(
      <Provider store={store}>
        <One />
        <Two />
        <Two />
      </Provider>,
    )
    const read = () => [
      rtl.screen.getByTestId('one').textContent,
      ...rtl.screen.getAllByTestId('two').map((el) => el.textContent),
    ]
    expect(read()).toEqual(['2', 'aa,ab', 'aa,ab'])
    for (const [next, expected] of [
      [s3, ['2', 'aa,b', 'aa,b']],
      [s4, ['3', 'aa,b,abc', 'aa,b,abc']],
      [base, ['2', 'aa,ab', 'aa,ab']],
    ] as const) {
      rtl.act(() => {
        store.dispatch({ type: 'show', next })
      })
      expect(read()).toEqual(expected)
    }
  })

  it('updates when a cached inner result hides the reads from the outer selector', () => {
    const cache = new WeakMap<object, number>()
    const countDone = (todos: Todos['todos']) => {
      let n = cache.get(todos)
      if (n === undefined) {
        n = todos.filter((t) => t.done).length
        cache.set(todos, n)
      }
      return n
    }
    const select = (s: Todos) => `${countDone(s.todos)}:${s.n}`
    const { seen, show } = renderStates(base, select, (r) => r)
    show(edit(base, (d) => void (d.n = 1)))
    expect(seen.value).toBe('1:1')
    show(s1)
    expect(seen.value).toBe('2:0')
    show(base)
    expect(seen.value).toBe('1:0')
  })
})

describe('selected values handed to other code', () => {
  const state = {
    list: [{ id: 1, tags: ['x'] }],
    meta: { nested: { v: 1 } },
  }

  it('returns values that structuredClone accepts', () => {
    const { seen } = renderStates(
      state,
      (s) => ({
        items: s.list.map((x) => x),
        meta: s.meta,
        tags: s.list[0].tags,
      }),
      (r) => r,
    )
    expect(structuredClone(seen.value)).toEqual({
      items: state.list,
      meta: state.meta,
      tags: ['x'],
    })
  })

  it('returns the original references from state', () => {
    const { seen } = renderStates(
      state,
      (s) => [
        s.meta.nested,
        s.list.filter((x) => x.id === 1)[0],
        s.list[0].tags,
      ],
      (r) => r,
    )
    const [nested, item, tags] = seen.value as unknown[]
    expect(nested).toBe(state.meta.nested)
    expect(item).toBe(state.list[0])
    expect(tags).toBe(state.list[0].tags)
  })

  it('keeps the references of unchanged items when a sibling item changes', () => {
    const first = { xs: [{ v: 1 }, { v: 2 }] }
    const { seen, show } = renderStates(
      first,
      (s) => s.xs.map((x) => ({ x })).map((wrapped) => wrapped.x),
      (r) => r,
    )
    const before = seen.value as unknown[]
    show({ xs: [first.xs[0], { v: 3 }] })
    const after = seen.value as unknown[]
    expect(after[0]).toBe(before[0])
    expect(after[1]).toEqual({ v: 3 })
  })
})
