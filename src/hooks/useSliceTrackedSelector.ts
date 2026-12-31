import type { ReactReduxContextValue } from '../components/Context'
import { ReactReduxContext } from '../components/Context'
import type { EqualityFn } from '../types'
import { React } from '../utils/react'
import type { Subscription } from '../utils/Subscription'
import type {
  RootKeyHandle,
  RootKeyIndex,
  TrackedKeys,
} from '../utils/rootKeys'
import { getRootKeyRegistry } from '../utils/rootKeyRegistry'
import type { RootKeyTracker } from '../utils/rootKeyTracker'
import { runTracked, sameKeys } from '../utils/rootKeyTracker'
import isPlainObject from '../utils/isPlainObject'
import warning from '../utils/warning'
import {
  createReduxContextHook,
  useReduxContext as useDefaultReduxContext,
} from './useReduxContext'
import type {
  createSelectorHook,
  UseSelector,
  UseSelectorOptions,
} from './useSelector'
import { useDevModeCheckedSelector } from './useSelector'

type HookContext = NonNullable<Parameters<typeof createSelectorHook>[0]>

/**
 * Per-hook link to the key index. `latest` is the snapshot pair from the last
 * render, which React may still discard. `committed` is the pair React used on
 * the last wake: React only calls the committed `getSnapshot` from a store
 * notification, so a wake shows which pair is on screen.
 *
 * Renders only add to `keys`, and a wake reduces them to those of the
 * committed and latest pairs. A discarded render can cause an extra wake, but
 * can never drop a key the committed selector still reads.
 */
interface Tracking {
  store: unknown
  subscription: Subscription
  index: RootKeyIndex
  handle: RootKeyHandle | null
  keys: TrackedKeys
  committed: TrackedSnapshot | null
  latest: TrackedSnapshot | null
  /** Set by a notification until the committed pair's snapshot is read. */
  waking: boolean
  /** False until the first selector run. */
  hasKeys: boolean
  subscribe: (callback: () => void) => () => void
}

interface HookCache<Selected> {
  hasValue: boolean
  value: Selected | undefined
  snapshot: TrackedSnapshot | null
  tracking: Tracking | null
}

interface TrackedSnapshot extends RootKeyTracker {
  selector: unknown
  equalityFn: unknown
  getState: unknown
  getServerState: unknown
  tracking: Tracking
  getSnapshot: () => unknown
  getServerSnapshot: () => unknown
}

const refEquality = (a: unknown, b: unknown) => a === b

const EMPTY_OPTIONS: UseSelectorOptions = {}

let hasCheckedRootState = false

function syncKeys(tracking: Tracking) {
  const { committed, latest } = tracking
  let keys: TrackedKeys = null
  if (!committed || !latest || committed === latest) {
    keys = (committed || latest)?.keys ?? null
  } else {
    const committedKeys = committed.keys
    if (committedKeys === latest.keys) keys = committedKeys
    else if (committedKeys !== null && latest.keys !== null) {
      keys = committedKeys.concat(
        latest.keys.filter((key) => !committedKeys.includes(key)),
      )
    }
  }
  if (!sameKeys(keys, tracking.keys)) {
    tracking.keys = keys
    tracking.handle?.setKeys(keys)
  }
}

function addKeys(tracking: Tracking, keys: TrackedKeys) {
  const registered = tracking.keys
  let next = keys
  if (tracking.hasKeys) {
    if (registered === null || registered === keys) return
    if (keys !== null) {
      const missing = keys.filter((key) => !registered.includes(key))
      if (missing.length === 0) return
      next = registered.concat(missing)
    }
  }
  tracking.hasKeys = true
  tracking.keys = next
  tracking.handle?.setKeys(next)
}

function createTracking(
  store: ReactReduxContextValue['store'],
  subscription: Subscription,
): Tracking {
  const tracking: Tracking = {
    store,
    subscription,
    index: getRootKeyRegistry(store, subscription),
    handle: null,
    keys: null,
    committed: null,
    latest: null,
    waking: false,
    hasKeys: false,
    subscribe(callback) {
      const handle = tracking.index.connect(tracking.keys, () => {
        tracking.waking = true
        callback()
      })
      tracking.handle = handle
      // React can re-subscribe without rendering (<Activity>), and changes
      // made while disconnected didn't wake this hook.
      callback()
      return () => {
        handle.disconnect()
        if (tracking.handle === handle) tracking.handle = null
      }
    },
  }
  return tracking
}

/**
 * Builds the `getSnapshot` pair for one selector. Like `useSelector`'s pair
 * it memoizes on the state it was computed from and reuses the latest
 * selection when `equalityFn` says the result is unchanged. Each run records
 * the top-level keys the selector reads.
 */
function createTrackedSnapshot<TState, Selected>(
  cache: HookCache<Selected>,
  tracking: Tracking,
  selector: (state: TState) => Selected,
  equalityFn: EqualityFn<Selected>,
  getState: () => TState,
  getServerState: (() => TState) | undefined,
): TrackedSnapshot {
  let hasMemo = false
  let memoizedState: TState
  let memoizedSelection: Selected

  const select = (state: TState): Selected => {
    if (hasMemo && Object.is(memoizedState, state)) {
      return memoizedSelection
    }
    const selection = runTracked(snapshot, selector, state)
    tracking.handle?.noteRun(state)
    const previous: Selected = hasMemo
      ? memoizedSelection
      : (cache.value as Selected)
    if ((hasMemo || cache.hasValue) && equalityFn(previous, selection)) {
      memoizedSelection = previous
    } else {
      memoizedSelection = selection
    }
    // Set after `equalityFn` runs. If it throws, React's retry has to
    // compare again instead of returning the previous selection.
    memoizedState = state
    hasMemo = true
    cache.hasValue = true
    cache.value = memoizedSelection
    addKeys(tracking, snapshot.keys)
    return memoizedSelection
  }

  const snapshot: TrackedSnapshot = {
    selector,
    equalityFn,
    getState,
    getServerState,
    tracking,
    keys: cache.snapshot === null ? null : cache.snapshot.keys,
    recorded: null,
    count: 0,
    readAll: false,
    getSnapshot: () => {
      const { waking } = tracking
      tracking.waking = false
      const selection = select(getState())
      if (waking) {
        tracking.committed = snapshot
        syncKeys(tracking)
      }
      return selection
    },
    getServerSnapshot: () => select((getServerState || getState)()),
  }
  return snapshot
}

/**
 * Hook factory, which creates a `useSliceTrackedSelector` hook bound to a
 * given context.
 *
 * @param {React.Context} [context=ReactReduxContext] Context passed to your `<Provider>`.
 * @returns {Function} A `useSliceTrackedSelector` hook bound to the specified context.
 */
export function createSliceTrackedSelectorHook(
  context: HookContext = ReactReduxContext,
): UseSelector {
  const useReduxContext =
    context === ReactReduxContext
      ? useDefaultReduxContext
      : createReduxContextHook(context)

  const useSliceTrackedSelector = <TState, Selected>(
    selector: (state: TState) => Selected,
    equalityFnOrOptions:
      | EqualityFn<NoInfer<Selected>>
      | UseSelectorOptions<NoInfer<Selected>> = EMPTY_OPTIONS,
  ): Selected => {
    const equalityFn: EqualityFn<Selected> =
      typeof equalityFnOrOptions === 'function'
        ? equalityFnOrOptions
        : equalityFnOrOptions.equalityFn === undefined
          ? refEquality
          : equalityFnOrOptions.equalityFn
    if (process.env.NODE_ENV !== 'production') {
      if (!selector) {
        throw new Error(`You must pass a selector to useSliceTrackedSelector`)
      }
      if (typeof selector !== 'function') {
        throw new Error(
          `You must pass a function as a selector to useSliceTrackedSelector`,
        )
      }
      if (typeof equalityFn !== 'function') {
        throw new Error(
          `You must pass a function as an equality function to useSliceTrackedSelector`,
        )
      }
    }

    const reduxContext = useReduxContext()
    const { store, subscription, getServerState } = reduxContext

    let wrappedSelector = selector
    if (process.env.NODE_ENV !== 'production') {
      if (!hasCheckedRootState) {
        hasCheckedRootState = true
        if (!isPlainObject(store.getState())) {
          warning(
            'useSliceTrackedSelector requires the root state to be a plain object. ' +
              'Other root values are not supported: use useSelector instead.',
          )
        }
      }
      // NODE_ENV is fixed for a given build, so the hook order is too.
      wrappedSelector = useDevModeCheckedSelector(
        selector,
        equalityFn,
        equalityFnOrOptions,
        reduxContext,
      )
    }

    const cacheRef = React.useRef<HookCache<Selected> | null>(null)
    if (cacheRef.current === null) {
      cacheRef.current = {
        hasValue: false,
        value: undefined,
        snapshot: null,
        tracking: null,
      }
    }
    const cache = cacheRef.current
    let tracking = cache.tracking
    if (
      tracking === null ||
      tracking.store !== store ||
      tracking.subscription !== subscription
    ) {
      tracking = createTracking(store, subscription)
      cache.tracking = tracking
    }
    let snapshot = cache.snapshot
    if (
      snapshot === null ||
      snapshot.tracking !== tracking ||
      snapshot.selector !== wrappedSelector ||
      snapshot.equalityFn !== equalityFn ||
      snapshot.getState !== store.getState ||
      snapshot.getServerState !== getServerState
    ) {
      snapshot = createTrackedSnapshot<TState, Selected>(
        cache,
        tracking,
        wrappedSelector,
        equalityFn,
        store.getState,
        getServerState,
      )
      cache.snapshot = snapshot
    }
    tracking.latest = snapshot

    const selectedState = React.useSyncExternalStore(
      tracking.subscribe,
      snapshot.getSnapshot as () => Selected,
      snapshot.getServerSnapshot as () => Selected,
    )

    React.useDebugValue(selectedState)

    return selectedState
  }

  Object.assign(useSliceTrackedSelector, {
    withTypes: () => useSliceTrackedSelector,
  })

  return useSliceTrackedSelector as UseSelector
}

/**
 * A drop-in replacement for `useSelector` that only re-runs the selector
 * when a top-level state key it read has changed.
 *
 * The selector receives a proxy over the root state that records which
 * top-level keys it reads. Values read through it are the real state
 * objects. On each store update, the hook is notified only if one of those
 * keys changed by reference. Enumerating the root (`Object.keys`, spread),
 * returning it, or reading no keys subscribes the hook to every change.
 *
 * The root state must be a plain object.
 *
 * @example
 *
 * import { unstable_useSliceTrackedSelector as useSliceTrackedSelector } from 'react-redux'
 *
 * export const useAppSelector = useSliceTrackedSelector.withTypes<RootState>()
 */
export const useSliceTrackedSelector =
  /*#__PURE__*/ createSliceTrackedSelectorHook()
