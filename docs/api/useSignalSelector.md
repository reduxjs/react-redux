---
id: useSignalSelector
title: useSignalSelector
sidebar_label: useSignalSelector()
hide_title: true
description: 'API > useSignalSelector: fine-grained state selection with automatic dependency tracking'
---

&nbsp;

# `useSignalSelector()`

:::caution Experimental

This API is experimental, and is exported as `unstable_useSignalSelector`. Its name and behavior may change in any release. [Rename it when you import it](#importing).

:::

```ts
const result: Selected = useSignalSelector(
  selector: (state: RootState) => Selected,
  options?: EqualityFn | UseSelectorOptions
)
```

_added in v9.4.0_

A fine-grained variant of [`useSelector`](./useSelector.md). It reads a value from the Redux store state using a selector function, exactly like `useSelector` - but it also automatically tracks _which fields of the state the selector actually read_, and only re-runs the selector when one of those fields changes.

:::info Requires `SignalProvider`

`useSignalSelector` only works inside a [`<SignalProvider>`](./SignalProvider.md), which maintains the signal graph the hook depends on. Calling it under a standard `<Provider>` throws an error. All other React Redux APIs (`useSelector`, `useDispatch`, `connect`) work unchanged under `<SignalProvider>`, so the two hooks can be mixed freely during a migration.

:::

```jsx
import React from 'react'
import { unstable_useSignalSelector as useSignalSelector } from 'react-redux'

export const CounterComponent = () => {
  // Re-runs only when `state.counter` changes -
  // dispatches that change other parts of the state are skipped entirely
  const counter = useSignalSelector((state) => state.counter)
  return <div>{counter}</div>
}
```

With `useSelector`, every dispatched action re-runs every subscribed selector, and the results are compared to decide whether to re-render. With `useSignalSelector`, the selector receives a tracking proxy of the state. Each field access is recorded, and on later dispatches the selector is only re-run if one of the recorded fields actually changed. For apps with many mounted components, this can significantly reduce the work done per dispatch.

## API Reference

### Signature

The signature is identical to [`useSelector`](./useSelector.md):

```ts
type DevModeCheckFrequency = 'never' | 'once' | 'always'

interface UseSelectorOptions {
  equalityFn?: EqualityFn
  devModeChecks?: {
    stabilityCheck?: DevModeCheckFrequency
    identityFunctionCheck?: DevModeCheckFrequency
  }
}

const result: Selected = useSignalSelector(
  selector: (state: RootState) => Selected,
  options?: EqualityFn | UseSelectorOptions
)
```

### Parameters

Both parameters behave exactly as they do in [`useSelector`](./useSelector.md#parameters):

| Name       | Description                                                                                                                                   |
| :--------- | :-------------------------------------------------------------------------------------------------------------------------------------------- |
| `selector` | A function that receives the entire Redux store state and returns the value this component needs. Must be [pure](./useSelector.md).           |
| `options?` | Either an equality function (such as `shallowEqual`), or an options object with `equalityFn` and `devModeChecks` fields, as in `useSelector`. |

The [development mode checks](./useSelector.md#development-mode-checks) (`stabilityCheck` and `identityFunctionCheck`) work the same way, and can be configured globally on `<SignalProvider>` or per hook call.

### Importing

Rename the experimental exports when you import them, as the examples on this page do:

```js
import {
  unstable_SignalProvider as SignalProvider,
  unstable_useSignalSelector as useSignalSelector,
} from 'react-redux'
```

The React hooks lint rules and the React Compiler recognize hooks by a name that starts with `use`. JSX treats a tag that starts with a lowercase letter, such as `<unstable_SignalProvider>`, as an HTML element, so the provider would not render.

### Returns

The return value of the selector function. Returned values are always plain Redux state values - the tracking proxies used during selector evaluation never leak into your components (see [Proxies and identity](#proxies-and-identity)).

## Usage Guide

### How it works

1. On the first run, the selector is called with a tracking proxy wrapping the state. Every field the selector reads (`state.todos`, `todo.completed`, and so on) is recorded as a dependency path.
2. On every dispatch, [`<SignalProvider>`](./SignalProvider.md) diffs the previous and next state and finds the changed paths.
3. The selector re-runs only if one of its recorded paths changed. If none did, the hook returns the cached result without calling the selector at all.
4. Each run re-records dependencies from scratch, so selectors with conditional logic stay correct as their reads change.

Tracking is set up in two steps. A newly mounted hook starts with a lightweight form that only records which paths the selector read. Once a re-run shows that the selector's inputs changed but its result did not, the hook switches to a more detailed form that makes those frequent no-op updates cheaper. Hooks that mount and unmount quickly (for example, on a screen switch) never pay for the detailed setup. Neither form misses an update. The detailed form can skip some re-runs that the lightweight form performs, so it only affects cost, not what your component renders.

This is the same family of technique used by `proxy-memoize` and by fine-grained reactivity systems like Solid and Vue, applied to Redux state.

### When to use it

See [Choosing a Selector Hook](../using-react-redux/choosing-a-selector-hook.md) for a comparison with `useSelector` and `useSliceTrackedSelector`.

In short: **you pay a little more at mount and much less per dispatch, unless the selector depends on a whole collection that keeps changing.**

`useSignalSelector` helps most when:

- Many components are mounted at once, each selecting small slices of a large state
- Your app dispatches frequently, and most dispatches are irrelevant to most components
- Selectors read narrow, deep paths (`state.entities.todos[id].completed`)
- Selectors do real work over inputs that rarely change, while other parts of the state update often

It helps least, and can cost more than `useSelector`, when:

- Most dispatches change state that most components read anyway
- Thousands of hooks mount and unmount often (large lists that are shown and hidden, or screen switches). Mounting costs somewhat more than with `useSelector`.
- Many components each scan the same frequently changing collection, as in `Object.values(state.mentions)` inside a per-row selector. See [Enumerating collections](#enumerating-collections).

A tracked selector run costs several times as much as an untracked run, so the win comes from the runs that are _skipped_, not from the runs themselves. Small apps with few subscribers will not see much difference either way.

Because `useSelector` and `useSignalSelector` coexist under one `<SignalProvider>`, you can adopt it incrementally in the components with the highest subscription counts.

### What's supported

`useSignalSelector` supports the same usage as `useSelector`, as long as the selector reads plain, immutably updated Redux state:

- Inline selectors, including selectors that close over props or local state
- Memoized selectors from Reselect's `createSelector`, including selectors shared between components and selectors with extra arguments
- Custom equality functions (`shallowEqual` and others) and the development mode checks
- Mixing `useSignalSelector`, `useSelector`, and `connect` under one `<SignalProvider>`
- `<StrictMode>`, Suspense, and concurrent rendering, with the same tearing guarantees as `useSelector`
- Server rendering and hydration via the `serverState` prop
- Swapping the `store` prop on `<SignalProvider>`

What is not supported is listed under [Hard constraints](#hard-constraints) below: legacy React roots, mutating state, per-field tracking inside non-plain values (`Map`, `Set`, class instances) or a non-plain root state, and selectors that return the root state itself. Identity comparisons inside the selector against references from outside it, or inside array method callbacks, need [`unwrap`](#proxies-and-identity).

Beyond that, selectors that inspect the state objects themselves rather than reading data from them (property descriptors, prototypes, frozenness, reflection on the root state object) are outside what the hook is designed for. They may work, but are not guaranteed to update.

### Differences from `useSelector`

The observable behavior - what your components render, when they re-render, what values they receive - matches `useSelector` in almost all cases. The differences fall into three groups.

#### Hard constraints

| Constraint                                                                     | Explanation                                                                                                                                                                                                                                                                                                                                                                                                               |
| :----------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Requires `<SignalProvider>`**                                                | Calling `useSignalSelector` under a plain `<Provider>` throws.                                                                                                                                                                                                                                                                                                                                                            |
| **Requires `createRoot`, `hydrateRoot`, or React Native's New Architecture**   | Legacy roots (`ReactDOM.render`, or React Native's old architecture) are not supported: a component can keep showing an out-of-date value. Use `useSelector` in those apps.                                                                                                                                                                                                                                               |
| **The state root must be a plain object**                                      | Path tracking operates on the root object's keys. With any other root (a `Map`, a class instance, a primitive), selectors throw or components stop updating after mount. Apps with a non-plain root should use `<Provider>` and `useSelector`.                                                                                                                                                                            |
| **`state => state` never updates**                                             | A selector that returns the entire root state records no field reads, so no dispatch will ever re-run it. This is already an anti-pattern (`useSelector`'s [identity function check](./useSelector.md#identity-function-state--state-check) warns about it), but with `useSignalSelector` it goes from "wasteful" to "broken": the component will not update. The dev-mode check catches this.                            |
| **Selectors must not mutate state**                                            | Writing to the state from inside a selector (`state.items.sort()`, `state.foo = 1`, `delete state.bar`) throws a `TypeError` in development explaining which property the selector tried to change. `useSelector` silently allows these writes, which corrupt the store; `useSignalSelector` rejects them because the proxy sees every write. Use non-mutating alternatives (`state.items.slice().sort()`, `toSorted()`). |
| **Mutations inside `Map`, `Set`, `Date`, and class instances are not tracked** | Only plain objects and arrays get per-field tracking. Other object types are tracked by reference: replacing the instance triggers an update, but reading `myMap.get('key')` does not record a per-entry dependency. Since Redux state should be [immutably updated](https://redux.js.org/style-guide/#do-not-mutate-state) plain data anyway, this mostly matters for state produced by libraries.                       |

#### Gotchas

These are behaviors that differ from `useSelector` in ways you might notice, but that have straightforward workarounds - or need no workaround at all.

##### Proxies and identity

Inside the selector, nested objects you read from `state` are tracking proxies, not the raw state objects. The values are identical; the object identity is not. This matters only for `===` comparisons **inside the selector body** against object references obtained _outside_ the current selector run:

```ts
import {
  unstable_unwrap as unwrap,
  unstable_useSignalSelector as useSignalSelector,
} from 'react-redux'

const selected = useSignalSelector((state) => {
  // ❌ `state.items` entries are proxies; `previouslySavedItem` is raw.
  //    This comparison is always false:
  return state.items.find((item) => item === previouslySavedItem)
})

const selected = useSignalSelector((state) => {
  // ✅ unwrap() resolves a proxy to its raw object:
  return state.items.find((item) => unwrap(item) === previouslySavedItem)
})
```

See [`unwrap`](./unwrap.md) for details.

Comparing two values that were both read from `state` in the same selector run works without unwrapping when both are direct reads: `state.items[1] === state.current`, `state.items.indexOf(state.current)`, and `state.items.includes(state.current)` all behave as with raw state. Inside the callback of an array method (`find`, `filter`, `some`, `every`, `map`, ...), the element passed to the callback is a separate proxy, so comparing it by reference is false even when both sides are the same state object. Unwrap **both** sides inside array method callbacks:

```ts
const current = useSignalSelector((state) =>
  // ❌ false for the matching item
  // state.items.find((item) => item === state.current)

  // ✅
  state.items.find((item) => unwrap(item) === unwrap(state.current)),
)
```

Elements _returned_ from array methods (`find`, `findLast`, `filter`, `map`, `slice`, `concat`) are the raw state objects. `state.items.find(...) === previouslySavedItem` works without `unwrap`, and a returned element can be used as a `Map` or `WeakMap` key or passed to a memoized selector. Because a direct read is a proxy, a returned element does not equal a direct read of the same object: `state.items.find(...) === state.current` is `false`.

Values read from a nested object after the same selector run enumerated it (`Object.values(state.byId)`, `Object.entries`, `Object.keys`, spreading) are also raw, including later direct reads such as `state.byId.a` in that run. A proxy for the same object read earlier in the run, or held by a memoized selector from an earlier run, does not equal them.

Every comparison above gives the same answer in both tracking forms (see [How it works](#how-it-works)). One reference is unspecified: inside a selector, an array of strings or numbers (such as `state.ids`) may or may not be the same object as the array in state. Its elements compare the same either way, so compare contents, not the array reference. Once the selector returns, everything is raw (see below).

**Proxies never escape the selector.** The hook unwraps the selector's return value before handing it to React, so your components, effects, equality functions, and dispatched actions always see plain Redux state. `console.log` of a selector result shows plain data. For the same reason, avoid _storing_ a state object read during one selector run in an external variable for use later - the same rule as holding onto an Immer draft. Use `unwrap()` first if you need to do this.

The one exception is a value the selector makes impossible to replace. If the selector returns `Object.freeze({ user: state.user })`, or an object with a `user` property that is both read-only and non-configurable, the hook cannot replace the proxy inside it, so the component receives a proxy. Return an unfrozen object, or `unwrap()` the values first. A getter on a returned object is replaced by the value it returned.

The root `state` argument must not be kept either. If a selector returns a function that reads `state` later (`(state) => () => state.count`), those reads happen after tracking has ended, and the component may not update when `count` changes. Read the values in the selector and close over them instead.

Comparing a state object against an outside reference with `unwrap()` depends on the selector's other reads. If the selector also reads a field of that object (`state.user.name`), it depends on that field rather than on the object's identity, so replacing `user` with a new object whose `name` is unchanged does not re-run it, and the comparison result goes stale. See the caution in [`unwrap`](./unwrap.md). Compare identities against outside references in the component instead.

Reflection on nested state objects inside a selector (`Object.keys`, spreading, `for...in`, `Object.getOwnPropertyDescriptor`) behaves as on raw state, with one exception: `Object.isFrozen`, `Object.isSealed`, and `Object.isExtensible` report on the proxy, not the state object, so `Object.isFrozen(state.user)` returns `false` even when the store freezes its state. Use `Object.isFrozen(unwrap(state.user))` to check the real object.

Symbol keys in state are not tracked.

##### Memoized (Reselect) selectors

Memoized selectors created with Reselect's `createSelector` work with `useSignalSelector`, following the same rules as with [`useSelector`](./useSelector.md#using-memoizing-selectors), including selectors shared between many components and selectors that take extra arguments. Cached result values are unwrapped the same way as direct returns.

There is one difference in _how much_ memoization you get. Dependency tracking only works when the selector actually reads from the state proxy, so the hook hands each tracked run a fresh root proxy. Reselect's argument-level cache (`argsMemoize`, keyed on the `state` argument) therefore misses on every tracked run, and the **input selectors run every time**. The **result function still memoizes**: nested state objects keep stable identities across runs, so when the inputs have not changed, the cached result is returned without recomputing. In practice this means a memoized selector costs a little more per tracked run than under `useSelector`, and runs far less often.

Two consequences follow from this:

- Selectors that cache _without_ reading state on a cache hit (a hand-rolled `let cached` guard, for example) cannot be tracked and will not update. The same selector is also stale under `useSelector`, just less visibly.
- Inside a result function, the inputs are proxies. Reading one field of a proxied input repeatedly in a loop (`comments.filter(c => c.postId === post.id)`) costs a proxy trap per iteration. Repeated reads of the same field within one run are memoized, so this is usually cheap, but hoisting the value into a local (`const postId = post.id`) is cheaper still. In development, a selector that re-reads the same field 100+ times in one run logs a warning pointing at the path.

##### Coarse-grained fallback for broad selectors

Selectors that enumerate the root state's keys (`Object.keys(state)`, spreading `{...state}`) or otherwise read the root without narrowing to specific fields cannot be tracked at a useful granularity. They still work correctly, but re-evaluate more often and set up their tracking eagerly, costing more at mount. Narrow selectors are both the best practice and the fast path.

##### Enumerating collections

Enumerating a _nested_ object (`Object.keys`, `Object.values`, `Object.entries`, spreading, `for...in`, `JSON.stringify`) makes the selector depend on that object as a whole: any change inside it re-runs the selector, as it would with `useSelector`. This is always correct, and for small objects like `{...state.user}` it costs little.

It gets expensive when many components each enumerate the same collection that changes often. For example, a selector for each of 3000 list rows that counts `Object.values(state.mentions)` entries for its row: every new mention re-runs all 3000 selectors, and each tracked run costs more than an untracked `useSelector` run would. Selectors that enumerate a map of objects (such as a normalized `entities` table) also never switch to the detailed tracking form.

To avoid this, keep the scan out of the per-row selector. Compute the derived value once, and have each row select its entry by id in a separate `useSignalSelector` call:

```ts
// ❌ Every row scans all mentions, and re-runs on every new mention
const view = useSignalSelector(
  (state) => ({
    name: state.channels.entities[id].name,
    mentions: Object.values(state.mentions).filter((m) => m.channelId === id)
      .length,
  }),
  shallowEqual,
)

// ⚠️ The scan runs once, but this selector still reads all of `state.mentions`
//    through the memoized selector, so every row's selector still re-runs
const selectMentionCounts = createSelector(
  [(state) => state.mentions],
  (mentions) => {
    const counts: Record<string, number> = {}
    for (const m of Object.values(mentions)) {
      counts[m.channelId] = (counts[m.channelId] ?? 0) + 1
    }
    return counts
  },
)
const view = useSignalSelector(
  (state) => ({
    name: state.channels.entities[id].name,
    mentions: selectMentionCounts(state)[id] ?? 0,
  }),
  shallowEqual,
)

// ✅ The row's main selector no longer depends on mentions. Only the small
//    count selector re-runs on a new mention, and it returns a number.
const name = useSignalSelector((state) => state.channels.entities[id].name)
const mentions = useSignalSelector(
  (state) => selectMentionCounts(state)[id] ?? 0,
)
```

A counter stored in state by the reducer (`state.mentionCounts[channelId]`) works as well, and lets each row depend on its own entry only.

In a benchmark sidebar of 3000 rows, the mean time to handle a new mention was:

| Row selectors                                 | `useSelector` | `useSignalSelector` |
| :-------------------------------------------- | ------------: | ------------------: |
| Each row scans `state.mentions`               |         38 ms |              102 ms |
| Memoized counts, read inside the row selector |         20 ms |               92 ms |
| Memoized counts, read in their own hook       |         22 ms |               21 ms |

The middle version is the usual fix for `useSelector`, but does little for `useSignalSelector`, because the row selector's dependency on the whole collection is what makes it re-run.

In development, `useSignalSelector` logs a warning once when components using the same selector each enumerate the same keyed collection (a nested object whose values are all objects, such as `state.mentions` above). It does not warn about the middle version, because a selector that reads one entry from a memoized lookup table looks the same to the hook either way.

##### Aliased state objects

If the same object instance is reachable via two different state paths (for example, an entity stored in two lookup tables), tracking attributes reads to the first path encountered. The consequence is only ever _extra_ selector re-runs, never missed updates.

##### Stale props and "zombie children"

`useSignalSelector` handles the [stale props / zombie children scenarios](./useSelector.md#usage-warnings) with the same user-visible outcome as `useSelector`: an error thrown from a selector during a store update does not crash the dispatch; the component re-renders and the selector re-runs with the latest props, and only a persistent error propagates to your error boundary. The internal mechanism differs (there is no nested `Subscription` hierarchy under `<SignalProvider>`), but the guidance from the `useSelector` docs - prefer defensive reads like checking `state.todos[props.id]` before using it - applies unchanged.

##### Dev-mode stability warning shows raw state

When the [selector stability check](./useSelector.md#selector-result-stability) fires, the logged `state` argument is the raw state object, not the tracking proxy, so inspecting it in the console does not register phantom dependencies. The warning's meaning and configuration are identical to `useSelector`.

#### Performance characteristics

- **Tracked evaluation costs several times an untracked run.** The payoff is the dispatches where the selector does not run at all. Apps where most dispatches are irrelevant to most components come out well ahead; apps where every dispatch touches state that every component reads gain nothing and pay the diff cost inside each dispatch.
- **Mounting costs more than with `useSelector`.** Each hook runs its selector with tracking and registers its dependencies when it mounts. In our benchmarks, mounting a 3000-row list took about 20% longer than with `useSelector`, and screen switches up to about 20% longer, while later dispatches were much cheaper.
- **An inline selector runs a second time when its component re-renders.** An inline selector is a new function on every render. The hook can't tell whether it closes over different values, so it evaluates the new function again, with tracking. `useSelector` does the same, but there the second run is an untracked call. The [React Compiler](https://react.dev/learn/react-compiler) memoizes inline selectors on the values they capture, which removes the second run. Without the compiler, components that re-render often can wrap a selector that closes over props in `useCallback`, or define it outside the component.
- **Selectors whose result changes on almost every dispatch stay on the lightweight tracking form.** They still skip the dispatches that do not touch their inputs, but each re-run costs more than one under the detailed form.
- **Array methods track elements by identity, and scan callbacks by column, once a hook uses the detailed tracking form.** Before that, reading an array depends on the array as a whole. `find`, `findLast`, `filter`, and `map` return _raw_ elements, each with a dependency on that element's identity: replacing the element (which any immutable update to it does) re-runs the selector, but the individual fields you read off a returned element are not tracked separately. `slice` also returns raw elements and depends on the array as a whole. Scan callbacks (`find(item => item.done)`, `some`, `every`, `findIndex`, and so on) depend on the one column they read rather than every field of every element. Reads two levels deep inside a callback (`item.meta.done`), and methods that are not overridden (`forEach`, `reduce`, `flatMap`), fall back to depending on the array as a whole - still correct, just coarser. Direct index access (`state.items[0].name`) keeps full field-level precision.
- **Conditional selectors track only the branch they took.** Dependencies are re-recorded from scratch on every run, so a selector like `state.mode === 'a' ? state.a.x : state.b.y` depends on `mode` and on whichever of `a.x` or `b.y` it read most recently. Switching branches drops the old branch's paths.

### Migrating an app with a bundler alias

The `react-redux/signals` entry point re-exports the entire `react-redux` API, with `useSelector` aliased to `useSignalSelector`, `createSelectorHook` aliased to `createSignalSelectorHook`, and `Provider` aliased to `SignalProvider`. This makes trying signals across a whole app a one-line bundler config change instead of a search-and-replace:

```js title="vite.config.js"
export default defineConfig({
  resolve: {
    alias: {
      'react-redux': 'react-redux/signals',
    },
  },
})
```

`Provider`, `useSelector` and `createSelectorHook` have no prefix in this entry point, because the alias depends on those names. The explicit names (`unstable_useSignalSelector`, `unstable_createSignalSelectorHook`, `unstable_SignalProvider`, `unstable_unwrap`) are exported from both entry points, so code written against either style keeps working.

Before flipping the alias for a whole app, audit for the patterns listed above - particularly selectors returning the root state, identity comparisons against captured references inside selectors, and in-place reads of `Map`/`Set`/class-instance state.

### Custom context

`createSignalSelectorHook(context)` returns a `useSignalSelector` bound to a custom context, the same way `createSelectorHook` does for `useSelector`. The context must be supplied by a `<SignalProvider context={MyContext}>`; the hook throws if it finds a plain `Provider` value without the signal registry.

```ts
import { createContext } from 'react'
import {
  unstable_createSignalSelectorHook as createSignalSelectorHook,
  unstable_SignalProvider as SignalProvider,
  type ReactReduxContextValue,
} from 'react-redux'

const MyContext = createContext<ReactReduxContextValue | null>(null)
export const useMySelector = createSignalSelectorHook(MyContext)

// <SignalProvider store={store} context={MyContext}>
```

### TypeScript

`useSignalSelector` supports the same pre-typed setup as `useSelector` via `useSignalSelector.withTypes<RootState>()`. See [Usage with TypeScript](../using-react-redux/usage-with-typescript.md) for details on defining pre-typed hooks.

## See Also

- [`SignalProvider`](./SignalProvider.md): required to use this hook
- [`unwrap`](./unwrap.md): resolving tracking proxies for identity comparisons
- [`useSelector`](./useSelector.md): the standard selector hook this one mirrors
- [`useSliceTrackedSelector`](./useSliceTrackedSelector.md): tracks top-level state keys only, and works under `<Provider>`
