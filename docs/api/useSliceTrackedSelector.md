---
id: useSliceTrackedSelector
title: useSliceTrackedSelector
sidebar_label: useSliceTrackedSelector()
hide_title: true
description: 'API > useSliceTrackedSelector: a useSelector variant that skips updates to slices the selector does not read'
---

&nbsp;

# `useSliceTrackedSelector()`

:::caution Experimental

This API is experimental, and is exported as `unstable_useSliceTrackedSelector`. Its name and behavior may change in any release. [Rename it when you import it](#importing).

:::

```ts
const result: Selected = useSliceTrackedSelector(
  selector: (state: RootState) => Selected,
  options?: EqualityFn | UseSelectorOptions
)
```

_added in v9.4.0_

A variant of [`useSelector`](./useSelector.md) that tracks which top-level state keys the selector reads, and only re-runs the selector when one of those keys changes. It works under the standard [`<Provider>`](./Provider.md).

```jsx
import React from 'react'
import { unstable_useSliceTrackedSelector as useSliceTrackedSelector } from 'react-redux'

export const TodoCount = () => {
  // Re-runs only when `state.todos` changes
  const count = useSliceTrackedSelector((state) => state.todos.length)
  return <div>{count}</div>
}
```

See [Choosing a Selector Hook](../using-react-redux/choosing-a-selector-hook.md) for how it compares with `useSelector` and `useSignalSelector`.

## API Reference

The parameters, return value, and [development mode checks](./useSelector.md#development-mode-checks) are the same as for [`useSelector`](./useSelector.md).

`useSliceTrackedSelector.withTypes<RootState>()` returns a pre-typed hook, and `createSliceTrackedSelectorHook(context)` (exported as `unstable_createSliceTrackedSelectorHook`) returns a hook bound to a [custom context](./hooks.md#custom-context).

### Importing

Rename the hook to a name that starts with `use`, as in the example above. The React hooks lint rules and the React Compiler recognize hooks by that prefix.

## Usage Guide

### What is tracked

The selector receives a proxy over the root state object. The proxy records which top-level keys the selector reads. The values it returns are the real state objects, so identity comparisons on them work as they do in `useSelector`.

- `(state) => state.todos.items[id].text` depends on `todos`. Any change inside `state.todos` re-runs it.
- A selector that lists the root's keys (`Object.keys(state)`, `{ ...state }`), returns the root state, or reads no keys re-runs on every state change.
- Keys are recorded while the selector runs. If a selector returns a function that reads `state` later, those reads are not tracked, and the component may not update.

### The root state must be a plain object

The hook throws if the root state is a primitive. A `Map` root throws as soon as the selector calls one of its methods, because `Map` methods do not work on a proxy. Other non-plain roots, such as class instances, are not supported either, even if simple reads appear to work. In development, the hook logs an error if the root state is not a plain object. Use `useSelector` for these stores.

`combineReducers` and Redux Toolkit's `configureStore` with an object of slice reducers always produce a plain object. This also applies to the `serverState` passed to the provider.

### Memoized selectors

Selectors created with Reselect's `createSelector` return the same results as with `useSelector`, but calling a shared one as `selectX(state)` saves less work. `createSelector` first checks whether it was called with the same arguments as last time. Each run of this hook passes a new root proxy as `state`, so that check always misses, and the input selectors run again. The result function still only runs when the input values change.

With `useSelector`, thousands of components calling the same `selectX(state)` after an update can share one cached result. With this hook, each call runs the input selectors. If the slice they read changes often, this can make the hook slower than `useSelector`.

### Performance

The gain comes from the selector runs that are skipped. Each run that does happen costs slightly more than with `useSelector`.

We measured this on a development build before 9.4 was released, with about 2,200 subscribed components and the CPU slowed down 4x. The scenario favors this hook, because two thirds of the updates went to a slice that few components read:

| Main-thread time per update              | `useSelector` | `useSliceTrackedSelector` |
| :--------------------------------------- | ------------: | ------------------------: |
| Update to a slice few components read    |       22.1 ms |                   11.0 ms |
| Update to the slice most components read |       24.5 ms |                   25.9 ms |

Across 31 other benchmark scenarios that were not designed for this hook, main-thread time per dispatch was about 4% higher than with `useSelector` at the median, and 12-21% higher in some of them. The hook has changed since these measurements, so treat them as a guide to where it helps, and measure your own app.

## See Also

- [Choosing a Selector Hook](../using-react-redux/choosing-a-selector-hook.md)
- [`useSelector`](./useSelector.md): the standard selector hook
- [`useSignalSelector`](./useSignalSelector.md): tracks individual fields at any depth
