---
id: choosing-a-selector-hook
title: Choosing a Selector Hook
hide_title: true
sidebar_label: Choosing a Selector Hook
description: 'Usage > Choosing a Selector Hook: when to use useSelector, useSliceTrackedSelector, or useSignalSelector'
---

&nbsp;

# Choosing a Selector Hook

**Use [`useSelector`](../api/useSelector.md) by default.** It is stable, works with any state, and is fast enough for most apps.

React Redux also has two experimental hooks that take the same arguments as `useSelector`, but skip running selectors when the state they read has not changed. Consider them only if profiling shows that running selectors takes a noticeable part of each dispatch.

:::caution Experimental

`useSliceTrackedSelector` and `useSignalSelector` are experimental, and are exported with an `unstable_` prefix. Their names and behavior may change in any release.

:::

## Comparison

|                                   | `useSelector`      | [`useSliceTrackedSelector`](../api/useSliceTrackedSelector.md) | [`useSignalSelector`](../api/useSignalSelector.md)        |
| :-------------------------------- | :----------------- | :------------------------------------------------------------- | :-------------------------------------------------------- |
| **Selector re-runs when**         | Any state changes  | A top-level state key it read changes                          | A field it read changes, at any depth                     |
| **Provider**                      | `<Provider>`       | `<Provider>`                                                   | [`<SignalProvider>`](../api/SignalProvider.md)            |
| **Root state**                    | Any value          | Plain object                                                   | Plain object                                              |
| **Nested values in the selector** | Real state objects | Real state objects                                             | Tracking proxies                                          |
| **Extra cost**                    | None               | A little per selector run                                      | More per selector run and mount, plus a diff per dispatch |

All three hooks decide whether to re-render the same way: by comparing the selector's new result with the previous one. The experimental hooks reduce how often selectors run, not how often components render. If your problem is components rendering too often, fix the selectors instead: see [`useSelector`: Equality Comparisons and Updates](../api/useSelector.md#equality-comparisons-and-updates).

## When to use each hook

### `useSelector`

Use it unless you have measured a problem. It is also the better choice when most updates change state that most components read, because then there is little to skip.

### `useSliceTrackedSelector`

It fits apps with thousands of subscribed components and frequent updates to slices that few of them read, such as form input, drag positions, or timers.

It is a poor fit when:

- Most updates go to one slice that most components read. Nothing is skipped, and each run costs slightly more.
- The frequent updates are to RTK Query data. The whole cache is under one top-level key, so any cache change re-runs every selector that reads the cache.
- Many components call shared memoized selectors as `selectX(state)` on the slice that changes most. See [Memoized selectors](../api/useSliceTrackedSelector.md#memoized-selectors).

### `useSignalSelector`

It fits apps with many mounted components that each read a few specific fields, such as `state.todos.entities[id].completed`, when most updates change fields that most of them do not read. It can skip runs even when the updates are in the same slice.

It is a poor fit when:

- Large lists mount and unmount often.
- Many components each loop over the same collection, and that collection changes often. See [Enumerating collections](../api/useSignalSelector.md#enumerating-collections).
- Selectors compare state objects by identity. Those comparisons may need [`unwrap`](../api/unwrap.md).

## Using more than one

All three hooks work together under `<SignalProvider>`, and `useSelector` and `useSliceTrackedSelector` work together under `<Provider>`. You can switch a few components with many instances and leave the rest alone. Measure a production build before and after the change.
