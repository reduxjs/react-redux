/* eslint-disable react/prop-types */

import * as rtl from '@testing-library/react'
import React from 'react'
import {
  combineReducers,
  configureStore,
  createSlice,
  type PayloadAction,
  type UnknownAction,
} from '@reduxjs/toolkit'
import {
  unstable_SignalProvider as SignalProvider,
  unstable_unwrap as unwrap,
  unstable_useSignalSelector as useSignalSelector,
} from '../../../src/signals/index'
import shallowEqual from '../../../src/utils/shallowEqual'
import type { EqualityFn } from '../../../src/types'
import { promoteToDeepTier } from '../helpers/react'
import { TOUCH, withTouch } from '../helpers/state'

// ============================================================================
// Object identity comparisons in selectors
//
// Selectors that compare state objects by reference (===, includes, indexOf)
// without reading any field inside them. Reading an object through the
// tracking proxy must still subscribe to its path, so the selector re-runs
// when either reference changes. The proxy cache returns the same proxy for
// the same underlying object, so comparing two state reads gives the same
// answer as comparing the raw objects.
// ============================================================================

interface Item {
  id: number
  name: string
}

interface NestedObj {
  label: string
}

interface IdentityTestState {
  items: Item[]
  selectedItem: Item | null
  draft: { title: string; version: number }
  published: { title: string; version: number }
  current: { x: number }
  saved: { x: number }
  listA: Item[]
  setB: number[]
  objA: NestedObj
  objB: NestedObj
  deep: { nested: { target: NestedObj } }
  maybeNull: NestedObj | null
  siblingPrimitive: number
  tick: number
}

const initialItems: Item[] = [
  { id: 1, name: 'Alpha' },
  { id: 2, name: 'Beta' },
  { id: 3, name: 'Gamma' },
]
const sharedObj = { title: 'shared', version: 1 }
const sharedNested: NestedObj = { label: 'shared-nested' }

const initialState: IdentityTestState = {
  items: initialItems,
  selectedItem: initialItems[0],
  draft: sharedObj,
  published: sharedObj,
  // Equal values, different references.
  current: { x: 1 },
  saved: { x: 1 },
  listA: initialItems,
  setB: [1, 3],
  objA: sharedNested,
  objB: sharedNested,
  deep: { nested: { target: sharedNested } },
  maybeNull: sharedNested,
  siblingPrimitive: 0,
  tick: 0,
}

const identitySlice = createSlice({
  name: 'identity',
  initialState,
  reducers: {
    selectItem(state, action: PayloadAction<number>) {
      state.selectedItem = state.items[action.payload] ?? null
    },
    clearSelection(state) {
      state.selectedItem = null
    },
    publishDraft(state) {
      const newObj = { title: 'updated', version: 2 }
      state.draft = newObj
      state.published = newObj
    },
    divergeDraftFromPublished(state) {
      state.draft = { title: 'draft-v2', version: 3 }
    },
    syncCurrentToSaved(state) {
      state.saved = { ...state.current }
    },
    mutateCurrent(state) {
      state.current = { x: 999 }
    },
    addToSetB(state, action: PayloadAction<number>) {
      state.setB.push(action.payload)
    },
    removeFromSetB(state, action: PayloadAction<number>) {
      state.setB = state.setB.filter((id) => id !== action.payload)
    },
    updateItemName(
      state,
      action: PayloadAction<{ index: number; name: string }>,
    ) {
      state.items[action.payload.index].name = action.payload.name
    },
    replaceItems(state, action: PayloadAction<Item[]>) {
      state.items = action.payload
    },
    setObjA(state, action: PayloadAction<NestedObj>) {
      state.objA = action.payload
    },
    setObjB(state, action: PayloadAction<NestedObj>) {
      state.objB = action.payload
    },
    setDeepTarget(state, action: PayloadAction<NestedObj>) {
      state.deep.nested.target = action.payload
    },
    setMaybeNull(state, action: PayloadAction<NestedObj | null>) {
      state.maybeNull = action.payload
    },
    bumpSiblingPrimitive(state) {
      state.siblingPrimitive += 1
    },
    tick(state) {
      state.tick += 1
    },
  },
})

const a = identitySlice.actions

const createIdentityStore = () =>
  configureStore({
    reducer: withTouch(combineReducers({ identity: identitySlice.reducer })),
  })

type RootState = ReturnType<ReturnType<typeof createIdentityStore>['getState']>

interface Step {
  action: UnknownAction
  /** A function computes the answer from the new store state, for steps where
   *  Immer decides whether two references end up equal. */
  expected: string | ((s: IdentityTestState) => string)
  /** Checked only when the hook was promoted before the steps: whether this
   *  dispatch must re-run the selector. */
  reruns?: boolean
  /** The component must not re-render. */
  noRender?: true
}

interface Scenario {
  name: string
  select: (s: IdentityTestState) => unknown
  show?: (result: unknown) => string
  /** Dispatched before mount. */
  setup?: UnknownAction[]
  initial: string
  steps: Step[]
}

const fromState =
  (fn: (s: IdentityTestState) => unknown) => (s: IdentityTestState) =>
    String(fn(s))

const scenarios: Scenario[] = [
  {
    name: 'selectedItem === items[0]',
    select: (s) => s.selectedItem === s.items[0],
    initial: 'true',
    steps: [
      // Immer keeps both references, so the comparison does not re-run.
      {
        action: a.divergeDraftFromPublished(),
        expected: 'true',
        reruns: false,
      },
      { action: a.selectItem(1), expected: 'false', reruns: true },
      { action: a.selectItem(0), expected: 'true', reruns: true },
      { action: a.clearSelection(), expected: 'false' },
      { action: a.selectItem(0), expected: 'true' },
      // selectedItem keeps pointing at the old array's first item.
      {
        action: a.replaceItems([
          { id: 10, name: 'New Alpha' },
          { id: 20, name: 'New Beta' },
        ]),
        expected: 'false',
        reruns: true,
      },
    ],
  },
  {
    name: 'draft === published',
    select: (s) => s.draft === s.published,
    initial: 'true',
    steps: [
      {
        action: a.updateItemName({ index: 0, name: 'AlphaV2' }),
        expected: 'true',
        reruns: false,
      },
      {
        action: a.divergeDraftFromPublished(),
        expected: 'false',
        reruns: true,
      },
      {
        action: a.publishDraft(),
        expected: fromState((s) => s.draft === s.published),
      },
    ],
  },
  {
    name: 'current !== saved',
    select: (s) => s.current !== s.saved,
    initial: 'true',
    // Same result, but a compared reference changed.
    steps: [{ action: a.mutateCurrent(), expected: 'true', reruns: true }],
  },
  {
    name: 'current != null',
    select: (s) => s.current != null,
    initial: 'true',
    steps: [{ action: a.mutateCurrent(), expected: 'true' }],
  },
  {
    name: 'current === saved read into locals first',
    select: (s) => {
      const current = s.current
      const saved = s.saved
      return current === saved
    },
    initial: 'false',
    steps: [
      { action: a.mutateCurrent(), expected: 'false', reruns: true },
      {
        action: a.syncCurrentToSaved(),
        expected: fromState((s) => s.current === s.saved),
      },
    ],
  },
  {
    name: 'listA filtered by ids in a Set built from setB',
    select: (s) => {
      const ids = new Set(s.setB)
      return s.listA.filter((item) => ids.has(item.id))
    },
    show: (r) => (r as Item[]).map((i) => i.name).join(','),
    initial: 'Alpha,Gamma',
    steps: [
      { action: a.addToSetB(2), expected: 'Alpha,Beta,Gamma' },
      { action: a.removeFromSetB(1), expected: 'Beta,Gamma' },
    ],
  },
  // The search argument is a proxy while the array's elements are raw
  // objects, so the includes and indexOf overrides unwrap it first.
  {
    name: 'items.includes(selectedItem)',
    select: (s) => s.items.includes(s.selectedItem as Item),
    initial: 'true',
    steps: [
      // Immer copies items[0] but selectedItem keeps the old object.
      {
        action: a.updateItemName({ index: 0, name: 'AlphaV2' }),
        expected: fromState((s) => s.items.includes(s.selectedItem as Item)),
      },
      { action: a.selectItem(0), expected: 'true' },
      { action: a.clearSelection(), expected: 'false' },
      { action: a.selectItem(2), expected: 'true' },
    ],
  },
  {
    name: 'items.indexOf(selectedItem)',
    select: (s) => s.items.indexOf(s.selectedItem as Item),
    initial: '0',
    steps: [
      { action: a.updateItemName({ index: 1, name: 'BetaV2' }), expected: '0' },
      { action: a.selectItem(2), expected: '2' },
      { action: a.clearSelection(), expected: '-1' },
    ],
  },
  // Inside a scan callback the deep tier passes a scan proxy for each element,
  // so the comparison needs unwrap on both sides.
  {
    name: 'find with unwrap on both sides',
    select: (s) =>
      s.items.find((i) => unwrap(i) === unwrap(s.selectedItem))?.name,
    initial: 'Alpha',
    steps: [{ action: a.selectItem(1), expected: 'Beta' }],
  },
  // Reading a field alongside the comparison is the usual real-world shape.
  {
    name: 'selectedItem?.id === items[0]?.id',
    select: (s) => s.selectedItem?.id === s.items[0]?.id,
    initial: 'true',
    steps: [
      {
        action: a.updateItemName({ index: 0, name: 'AlphaV2' }),
        expected: 'true',
      },
      { action: a.selectItem(1), expected: 'false' },
    ],
  },
  {
    name: 'draft.title === published.title',
    select: (s) => s.draft.title === s.published.title,
    initial: 'true',
    steps: [{ action: a.divergeDraftFromPublished(), expected: 'false' }],
  },
  {
    name: 'maybeNull === null',
    select: (s) => s.maybeNull === null,
    initial: 'false',
    steps: [
      { action: a.setMaybeNull(null), expected: 'true' },
      { action: a.setMaybeNull({ label: 'restored' }), expected: 'false' },
    ],
  },
  {
    name: 'deep.nested.target === objA',
    select: (s) => s.deep.nested.target === s.objA,
    initial: 'true',
    steps: [
      { action: a.setDeepTarget({ label: 'different' }), expected: 'false' },
      {
        action: a.setObjA({ label: 'different' }),
        expected: fromState((s) => s.deep.nested.target === s.objA),
      },
    ],
  },
  {
    name: 'objA === objB',
    select: (s) => s.objA === s.objB,
    initial: 'true',
    steps: [
      // A sibling primitive change may re-run the selector, but the equal
      // result must not re-render the component.
      { action: a.bumpSiblingPrimitive(), expected: 'true', noRender: true },
      { action: a.setObjA({ label: 'changed' }), expected: 'false' },
      {
        action: a.setObjB({ label: 'changed' }),
        expected: fromState((s) => s.objA === s.objB),
      },
    ],
  },
  // Which fields are read depends on the comparison result.
  {
    name: 'objA === objB ? one label : both labels',
    select: (s) =>
      s.objA === s.objB ? s.objA.label : `${s.objA.label} vs ${s.objB.label}`,
    initial: 'shared-nested',
    steps: [
      {
        action: a.setObjA({ label: 'alpha' }),
        expected: 'alpha vs shared-nested',
      },
      { action: a.setObjB({ label: 'beta' }), expected: 'alpha vs beta' },
    ],
  },
  {
    name: 'maybeNull short-circuits before comparing with objA',
    setup: [a.setMaybeNull(null)],
    select: (s) =>
      s.maybeNull === null
        ? 'no-object'
        : s.maybeNull === s.objA
          ? 'same'
          : 'different',
    initial: 'no-object',
    steps: [
      { action: a.setMaybeNull({ label: 'restored' }), expected: 'different' },
      { action: a.setMaybeNull(null), expected: 'no-object' },
    ],
  },
  {
    name: 'returning objA itself',
    select: (s) => s.objA,
    show: (r) => (r as NestedObj).label,
    initial: 'shared-nested',
    steps: [
      {
        action: a.setObjA({ label: 'updated' }),
        expected: 'updated',
        reruns: true,
      },
    ],
  },
  {
    name: 'comparison and a primitive in one result',
    select: (s) => `${s.draft === s.published}-${s.siblingPrimitive}`,
    initial: 'true-0',
    steps: [
      { action: a.bumpSiblingPrimitive(), expected: 'true-1' },
      { action: a.divergeDraftFromPublished(), expected: 'false-1' },
    ],
  },
]

// A hook starts in the probe tier and moves to signal tracking after two
// dispatches that change paths it reads. Each scenario runs from mount, so
// its first steps run before promotion, and again after a promotion through
// `TOUCH`.
describe.each([
  ['from mount', false],
  ['after promotion', true],
])('object identity comparison in selectors, %s', (_, promoted) => {
  afterEach(() => {
    rtl.cleanup()
  })

  it.each(scenarios)('$name', (scenario) => {
    const store = createIdentityStore()
    scenario.setup?.forEach((action) => store.dispatch(action))
    const show = scenario.show ?? String
    let calls = 0
    let renders = 0

    function Comp() {
      renders++
      const result = useSignalSelector((s: RootState) => {
        calls++
        return scenario.select(s.identity)
      })
      return <div data-testid="result">{show(result)}</div>
    }

    const { getByTestId } = rtl.render(
      <SignalProvider store={store}>
        <Comp />
      </SignalProvider>,
    )
    if (promoted) promoteToDeepTier(store, TOUCH)
    expect(getByTestId('result').textContent).toBe(scenario.initial)

    for (const step of scenario.steps) {
      const callsBefore = calls
      const rendersBefore = renders
      rtl.act(() => {
        store.dispatch(step.action)
      })
      const expected =
        typeof step.expected === 'string'
          ? step.expected
          : step.expected(store.getState().identity)
      expect(getByTestId('result').textContent).toBe(expected)
      if (promoted && step.reruns !== undefined) {
        expect(calls > callsBefore).toBe(step.reruns)
      }
      if (step.noRender) expect(renders).toBe(rendersBefore)
    }
  })

  it('reads of the same object return the same proxy', () => {
    const store = createIdentityStore()
    const proxies: Record<string, unknown> = {}

    function Comp() {
      useSignalSelector((s: RootState) => {
        Object.assign(proxies, s.identity)
        return s.identity.draft === s.identity.published
      })
      return null
    }

    rtl.render(
      <SignalProvider store={store}>
        <Comp />
      </SignalProvider>,
    )
    if (promoted) promoteToDeepTier(store, TOUCH)
    expect(proxies.draft).toBe(proxies.published)
    expect(proxies.current).not.toBe(proxies.saved)
  })
})

// A selector can return a state object inside a derived result and also read
// a field through that same object. The returned object must still update
// when a field the selector did not read changes, because the component holds
// the whole object.
describe('state object embedded in a derived result and read through', () => {
  interface User {
    name: string
    age: number
  }

  const userSlice = createSlice({
    name: 'user',
    initialState: { name: 'Ann', age: 0 } as User,
    reducers: {
      birthday: (state) => {
        state.age += 1
      },
    },
  })

  const makeStore = () =>
    configureStore({
      reducer: { user: userSlice.reducer, other: (s: number = 0) => s },
    })

  type UserState = ReturnType<ReturnType<typeof makeStore>['getState']>
  type Shape = (s: UserState) => { u: User }

  const byName: Shape = (s) => ({ u: s.user, n: s.user.name })
  const inArray: Shape = (s) => ({ u: s.user, arr: [s.user, s.user.name] })
  const alone: Shape = (s) => ({ u: s.user })

  it.each<[string, Shape, EqualityFn<{ u: User }> | undefined]>([
    ['{ u: s.user, n: s.user.name } with shallowEqual', byName, shallowEqual],
    [
      '{ u: s.user, n: s.user.name } with reference equality',
      byName,
      undefined,
    ],
    [
      '{ u: s.user, arr: [s.user, s.user.name] } with shallowEqual',
      inArray,
      shallowEqual,
    ],
    [
      '{ u: s.user, arr: [s.user, s.user.name] } with reference equality',
      inArray,
      undefined,
    ],
    ['{ u: s.user } with shallowEqual', alone, shallowEqual],
  ])('%s updates when an unread field changes', (_, selector, equalityFn) => {
    const store = makeStore()
    let seen: User | undefined

    function Comp() {
      seen = useSignalSelector(selector, equalityFn).u
      return null
    }

    rtl.render(
      <SignalProvider store={store}>
        <Comp />
      </SignalProvider>,
    )
    expect(seen).toBe(store.getState().user)

    for (let i = 1; i <= 3; i++) {
      rtl.act(() => {
        store.dispatch(userSlice.actions.birthday())
      })
      expect(seen?.age).toBe(i)
      expect(seen).toBe(store.getState().user)
    }
  })
})

// The active leaf tracker lives in registry.evaluation.tracker and is swapped
// in per evaluation, so a component's identity-only reads land in its own
// tracker even when another component's traversal already populated the proxy
// cache.
describe('identity comparison across multiple components', () => {
  const settingsSlice = createSlice({
    name: 'settings',
    initialState: { theme: 'dark', fontSize: 12 },
    reducers: {
      setFontSize(state, action: PayloadAction<number>) {
        state.fontSize = action.payload
      },
    },
  })

  type SettingsState = { settings: ReturnType<typeof settingsSlice.reducer> }

  it.each([
    ['alone', false],
    ['after another component traversed the same slice', true],
  ])(
    'a component comparing a leaf object tracks its replacement %s',
    (_, withReader) => {
      const store = configureStore({
        reducer: { settings: settingsSlice.reducer },
      })
      const originalSettings = store.getState().settings

      function ThemeReader() {
        const theme = useSignalSelector((s: SettingsState) => s.settings.theme)
        return <div>{theme}</div>
      }

      function IdentityWatcher() {
        const result = useSignalSelector((s: SettingsState) =>
          unwrap(s.settings) === originalSettings ? 'same' : 'changed',
        )
        return <div data-testid="identity">{result}</div>
      }

      const { getByTestId } = rtl.render(
        <SignalProvider store={store}>
          {withReader && <ThemeReader />}
          <IdentityWatcher />
        </SignalProvider>,
      )
      expect(getByTestId('identity').textContent).toBe('same')

      // Replaces the settings object without touching theme.
      rtl.act(() => {
        store.dispatch(settingsSlice.actions.setFontSize(99))
      })
      expect(getByTestId('identity').textContent).toBe('changed')
    },
  )
})
