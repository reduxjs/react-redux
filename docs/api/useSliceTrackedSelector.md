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

`combineReducers` and Redux Toolkit's `configureStore` with an object of slice reducers always produce a plain object. For any other root, such as a `Map`, a class instance, or a primitive, use `useSelector`. In development, the hook logs an error if the root state is not a plain object. The same rule applies to the `serverState` passed to the provider.

### Memoized selectors

Selectors created with Reselect's `createSelector` work, but components that call a shared one as `selectX(state)` don't share its cached result. Each run of this hook passes a new root proxy as `state`, so the selector's argument check always misses and its input selectors run again. The result function still only runs when the input values change. If thousands of components share a selector and its slice changes often, `useSelector` can be faster.

### Performance

The gain comes from the selector runs that are skipped. Each run that does happen costs slightly more than with `useSelector`.

In a benchmark with about 2,200 subscribed components and a 4x CPU slowdown, where two thirds of the updates went to a slice that few components read:

| Main-thread time per update              | `useSelector` | `useSliceTrackedSelector` |
| :--------------------------------------- | ------------: | ------------------------: |
| Update to a slice few components read    |       22.1 ms |                   11.0 ms |
| Update to the slice most components read |       24.5 ms |                   25.9 ms |

Across 31 other benchmark scenarios, main-thread time per dispatch was about 4% higher than with `useSelector` at the median, and 12-21% higher in some of them.

## See Also

- [Choosing a Selector Hook](../using-react-redux/choosing-a-selector-hook.md)
- [`useSelector`](./useSelector.md): the standard selector hook
- [`useSignalSelector`](./useSignalSelector.md): tracks individual fields at any depth
