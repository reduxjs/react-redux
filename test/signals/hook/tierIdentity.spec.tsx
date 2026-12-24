/* eslint-disable react/prop-types */

import * as rtl from '@testing-library/react'
import React from 'react'
import {
  configureStore,
  createSlice,
  type PayloadAction,
} from '@reduxjs/toolkit'
import { createSelector } from 'reselect'
import {
  unstable_SignalProvider as SignalProvider,
  unstable_unwrap as unwrap,
  unstable_useSignalSelector as useSignalSelector,
} from '../../../src/signals/index'
import { promoteToDeepTier } from '../helpers/react'
import { TOUCH, withTouch } from '../helpers/state'

// ============================================================================
// Identity of values a selector observes, in every tier
//
// A hook first runs its selector through the probe, then moves to per-path
// tracking, and a render between dispatch and subscribe runs it
// unregistered. Which of these runs a selector is an implementation detail,
// so every value it can observe must compare the same way in all of them:
// elements returned from array methods are the raw state objects, elements
// passed to scan callbacks are not, and values read from an object after
// enumerating it are raw.
// ============================================================================

interface Item {
  id: number
  name: string
  tags: string[]
  meta: { n: number }
}

interface State {
  items: Item[]
  current: Item
  byId: Record<string, Item>
  tags: string[]
  tick: number
}

const makeInitial = (): State => {
  const items: Item[] = [1, 2, 3].map((id) => ({
    id,
    name: `n${id}`,
    tags: [`t${id}`],
    meta: { n: id },
  }))
  return {
    items,
    current: items[1],
    byId: { a: items[0], b: items[1] },
    tags: ['x', 'y'],
    tick: 0,
  }
}

const slice = createSlice({
  name: 'tier',
  initialState: makeInitial,
  reducers: {
    rename(state, action: PayloadAction<{ index: number; name: string }>) {
      state.items[action.payload.index].name = action.payload.name
    },
    setMeta(state, action: PayloadAction<{ index: number; n: number }>) {
      state.items[action.payload.index].meta.n = action.payload.n
    },
    renameById(state, action: PayloadAction<{ key: string; name: string }>) {
      state.byId[action.payload.key].name = action.payload.name
    },
    addTag(state, action: PayloadAction<string>) {
      state.tags.push(action.payload)
    },
    tick(state) {
      state.tick++
    },
  },
})

const a = slice.actions

const makeStore = () => configureStore({ reducer: withTouch(slice.reducer) })

type Store = ReturnType<typeof makeStore>

const byIdTwo = (i: Item) => i.id === 2
const memoized = createSelector([(el: Item) => el], (el) => ({ el }))

type Case = [
  name: string,
  select: (s: State, raw: State) => unknown,
  expected: unknown,
]

const cases: Case[] = [
  // Elements returned from array methods are the raw state objects.
  [
    'find() === raw element',
    (s, r) => s.items.find(byIdTwo) === r.items[1],
    true,
  ],
  [
    'findLast() === raw element',
    (s, r) => s.items.findLast(byIdTwo) === r.items[1],
    true,
  ],
  [
    'filter()[0] === raw element',
    (s, r) => s.items.filter(byIdTwo)[0] === r.items[1],
    true,
  ],
  [
    'map(x => x)[1] === raw element',
    (s, r) => s.items.map((x) => x)[1] === r.items[1],
    true,
  ],
  [
    'slice()[1] === raw element',
    (s, r) => s.items.slice()[1] === r.items[1],
    true,
  ],
  [
    'concat()[1] === raw element',
    (s, r) => s.items.concat()[1] === r.items[1],
    true,
  ],
  [
    'find() child === raw child',
    (s, r) => s.items.find(byIdTwo)!.meta === r.items[1].meta,
    true,
  ],
  [
    'find() child array === raw child array',
    (s, r) => s.items.find(byIdTwo)!.tags === r.items[1].tags,
    true,
  ],
  [
    'find() as a Map key',
    (s, r) =>
      new Map([[r.items[1], 'hit']]).get(s.items.find(byIdTwo)!) ?? 'miss',
    'hit',
  ],
  [
    'find() as a WeakMap key',
    (s, r) =>
      new WeakMap([[r.items[1], 'hit']]).get(s.items.find(byIdTwo)!) ?? 'miss',
    'hit',
  ],
  [
    'structuredClone(find())',
    (s) => structuredClone(s.items.find(byIdTwo))!.name,
    'n2',
  ],
  [
    'Reselect input from find()',
    (s, r) => memoized(s.items.find(byIdTwo)!).el === r.items[1],
    true,
  ],
  [
    'Array.isArray(filter())',
    (s) => Array.isArray(s.items.filter(() => true)),
    true,
  ],
  // Property reads hand out state proxies, so they never equal the raw
  // objects, and two reads of the same object compare equal.
  ['find() === items[1]', (s) => s.items.find(byIdTwo) === s.items[1], false],
  ['find() === current', (s) => s.items.find(byIdTwo) === s.current, false],
  ['items[1] === raw element', (s, r) => s.items[1] === r.items[1], false],
  ['current === items[1]', (s) => s.current === s.items[1], true],
  [
    'unwrap(items[1]) === raw element',
    (s, r) => unwrap(s.items[1]) === r.items[1],
    true,
  ],
  [
    'items[0] as a Map key',
    (s, r) => new Map([[r.items[0], 'hit']]).get(s.items[0]) ?? 'miss',
    'miss',
  ],
  [
    'for..of element === raw element',
    (s, r) => {
      for (const i of s.items) return i === r.items[0]
    },
    false,
  ],
  [
    '[...items][0] === raw element',
    (s, r) => [...s.items][0] === r.items[0],
    false,
  ],
  ['tags.includes', (s) => s.tags.includes('y'), true],
  // Search arguments are unwrapped, so raw objects and proxies both match.
  ['indexOf(raw element)', (s, r) => s.items.indexOf(r.items[1]), 1],
  ['lastIndexOf(raw element)', (s, r) => s.items.lastIndexOf(r.items[1]), 1],
  ['includes(raw element)', (s, r) => s.items.includes(r.items[1]), true],
  ['indexOf(current)', (s) => s.items.indexOf(s.current), 1],
  // Scan callbacks receive a per-scan proxy, so comparisons need unwrap.
  [
    'scan callback element === current',
    (s) => s.items.find((i) => i === s.current)?.name,
    undefined,
  ],
  [
    'scan callback element === raw element',
    (s, r) => s.items.find((i) => i === r.items[1])?.name,
    undefined,
  ],
  [
    'scan callback unwrap(element) === raw element',
    (s, r) => s.items.find((i) => unwrap(i) === r.items[1])?.name,
    'n2',
  ],
  [
    'scan callback unwrap on both sides',
    (s) => s.items.find((i) => unwrap(i) === unwrap(s.current))?.name,
    'n2',
  ],
  [
    'findIndex callback === current',
    (s) => s.items.findIndex((i) => i === s.current),
    -1,
  ],
  [
    'some callback === raw element',
    (s, r) => s.items.some((i) => i === r.items[1]),
    false,
  ],
  // Values of an object enumerated in the same run are raw.
  [
    'Object.values()[0] === raw element',
    (s, r) => Object.values(s.byId)[0] === r.items[0],
    true,
  ],
  [
    'Object.entries()[0][1] === raw element',
    (s, r) => Object.entries(s.byId)[0][1] === r.items[0],
    true,
  ],
  [
    'spread object value === raw element',
    (s, r) => ({ ...s.byId }).a === r.items[0],
    true,
  ],
  [
    'byId.a after Object.values() === raw element',
    (s, r) => (Object.values(s.byId), s.byId.a === r.items[0]),
    true,
  ],
  [
    'byId.a without enumeration === raw element',
    (s, r) => s.byId.a === r.items[0],
    false,
  ],
  [
    'Object.values()[0] === items[0]',
    (s) => Object.values(s.byId)[0] === s.items[0],
    false,
  ],
]

type Mode = 'from mount' | 'after promotion' | 'between render and subscribe'

function renderCase(
  mode: Mode,
  select: (s: State, raw: State) => unknown,
): { store: Store; text: () => string | null } {
  const store = makeStore()

  function Comp() {
    const value = useSignalSelector((s: State) =>
      String(select(s, store.getState())),
    )
    return <div data-testid="value">{value}</div>
  }

  // Layout effects run before useSyncExternalStore subscribes, so this
  // dispatch makes the next snapshot run the selector unregistered.
  function GapDispatcher() {
    React.useLayoutEffect(() => {
      store.dispatch(TOUCH)
    }, [])
    return null
  }

  const { getByTestId } = rtl.render(
    <SignalProvider store={store}>
      <Comp />
      {mode === 'between render and subscribe' && <GapDispatcher />}
    </SignalProvider>,
  )
  if (mode === 'after promotion') promoteToDeepTier(store, TOUCH)
  return { store, text: () => getByTestId('value').textContent }
}

const modes: Mode[] = [
  'from mount',
  'after promotion',
  'between render and subscribe',
]

describe.each(modes)('values a selector observes, %s', (mode) => {
  afterEach(() => {
    rtl.cleanup()
  })

  it.each(cases)('%s', (_, select, expected) => {
    const { store, text } = renderCase(mode, select)
    expect(text()).toBe(String(expected))
    // A later dispatch that changes nothing the selector reads keeps the
    // same answer.
    rtl.act(() => {
      store.dispatch(TOUCH)
    })
    expect(text()).toBe(String(expected))
  })
})

// The probe hands out arrays of primitives raw in production and the
// tracked tier proxies them, so the identity of such an array is
// unspecified. Everything read from it compares the same in every tier.
const primitiveCases: Case[] = [
  ['tags[0] === raw tags[0]', (s, r) => s.tags[0] === r.tags[0], true],
  ['tags.includes', (s) => s.tags.includes('y'), true],
  ['tags.indexOf', (s) => s.tags.indexOf('y'), 1],
  ['[...tags]', (s) => [...s.tags].join(','), 'x,y'],
  ['tags.map', (s) => s.tags.map((t) => t.toUpperCase()).join(','), 'X,Y'],
  ['tags.length', (s) => s.tags.length, 2],
  ['Array.isArray(tags)', (s) => Array.isArray(s.tags), true],
]

describe.each(['development', 'production'])(
  'arrays of primitives in %s',
  (env) => {
    let saved: string | undefined
    beforeEach(() => {
      saved = process.env.NODE_ENV
      process.env.NODE_ENV = env
    })
    afterEach(() => {
      process.env.NODE_ENV = saved
      rtl.cleanup()
    })

    describe.each(modes)('%s', (mode) => {
      it.each(primitiveCases)('%s', (_, select, expected) => {
        const { store, text } = renderCase(mode, select)
        expect(text()).toBe(String(expected))
        rtl.act(() => {
          store.dispatch(TOUCH)
        })
        expect(text()).toBe(String(expected))
      })

      it('keeps a Reselect memo keyed on the array across unrelated dispatches', () => {
        let calls = 0
        const selectUpper = createSelector([(s: State) => s.tags], (tags) => {
          calls++
          return tags.map((t) => t.toUpperCase())
        })
        const { store, text } = renderCase(
          mode,
          (s) => `${s.tick}:${selectUpper(s).join(',')}`,
        )
        const before = calls
        rtl.act(() => {
          store.dispatch(a.tick())
        })
        rtl.act(() => {
          store.dispatch(a.tick())
        })
        expect(text()).toMatch(/:X,Y$/)
        expect(calls - before).toBe(0)
        rtl.act(() => {
          store.dispatch(a.addTag('z'))
        })
        expect(text()).toMatch(/:X,Y,Z$/)
        expect(calls - before).toBe(1)
      })
    })
  },
)

// Raw values carry no tracking of their own, so handing one out must record
// a dependency that covers every read inside it.
describe.each(modes)('reads inside raw values still update, %s', (mode) => {
  afterEach(() => {
    rtl.cleanup()
  })

  it.each<
    [
      string,
      (s: State) => unknown,
      ReturnType<(typeof a)[keyof typeof a]>,
      string,
    ]
  >([
    [
      'field of find()',
      (s) => s.items.find(byIdTwo)?.name,
      a.rename({ index: 1, name: 'renamed' }),
      'renamed',
    ],
    [
      'nested field of find()',
      (s) => s.items.find(byIdTwo)?.meta.n,
      a.setMeta({ index: 1, n: 42 }),
      '42',
    ],
    [
      'fields of filter()',
      (s) =>
        s.items
          .filter((i) => i.id > 1)
          .map((i) => i.name)
          .join(),
      a.rename({ index: 2, name: 'renamed' }),
      'n2,renamed',
    ],
    [
      'field of slice()',
      (s) => s.items.slice(1)[0].name,
      a.rename({ index: 1, name: 'renamed' }),
      'renamed',
    ],
    [
      'field of Object.values()',
      (s) =>
        Object.values(s.byId)
          .map((i) => i.name)
          .join(),
      a.renameById({ key: 'b', name: 'renamed' }),
      'n1,renamed',
    ],
    [
      'field after Object.keys()',
      (s) => (Object.keys(s.byId), s.byId.b.name),
      a.renameById({ key: 'b', name: 'renamed' }),
      'renamed',
    ],
    [
      'returned find() element',
      (s) => s.items.find(byIdTwo),
      a.setMeta({ index: 1, n: 42 }),
      '42',
    ],
    ['primitive array contents', (s) => s.tags.join(), a.addTag('z'), 'x,y,z'],
  ])('%s', (_, select, action, expected) => {
    const { store, text } = renderCase(mode, (s) => {
      const value = select(s)
      return typeof value === 'object' && value !== null
        ? (value as Item).meta.n
        : value
    })
    rtl.act(() => {
      store.dispatch(action)
    })
    expect(text()).toBe(expected)
  })
})

// Whether a value is raw depends only on what the same selector run read,
// not on what other components' selectors did.
describe.each(modes)(
  'other components do not change what a selector observes, %s',
  (mode) => {
    afterEach(() => {
      rtl.cleanup()
    })

    it('a plain read after another component enumerated the object', () => {
      const store = makeStore()
      const seen: boolean[] = []

      function Enumerator() {
        useSignalSelector((s: State) => Object.values(s.byId).length)
        return null
      }
      function Reader() {
        const same = useSignalSelector(
          (s: State) => s.byId.a === store.getState().items[0],
        )
        seen.push(same)
        return null
      }
      function GapDispatcher() {
        React.useLayoutEffect(() => {
          store.dispatch(TOUCH)
        }, [])
        return null
      }

      rtl.render(
        <SignalProvider store={store}>
          <Enumerator />
          <Reader />
          {mode === 'between render and subscribe' && <GapDispatcher />}
        </SignalProvider>,
      )
      if (mode === 'after promotion') promoteToDeepTier(store, TOUCH)
      rtl.act(() => {
        store.dispatch(a.tick())
      })
      expect(seen.length).toBeGreaterThan(0)
      expect(seen.every((v) => v === false)).toBe(true)
    })
  },
)
