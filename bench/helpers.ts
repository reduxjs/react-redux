import type { Store, UnknownAction } from 'redux'
import { legacy_createStore } from 'redux'
import type { RootKeyTracker } from '../src/utils/rootKeyTracker'
import { runTracked } from '../src/utils/rootKeyTracker'

export interface Slice {
  v: number
  items: readonly number[]
}

export type Root = Record<string, Slice>

export type RootStore = Store<Root>

export const ITEMS = 50

export const keyName = (i: number) => `k${i}`

export function makeRoot(keyCount: number): Root {
  const root: Root = {}
  for (let i = 0; i < keyCount; i++) {
    root[keyName(i)] = {
      v: 0,
      items: Array.from({ length: ITEMS }, (_, j) => j),
    }
  }
  return root
}

const isSet = (
  action: UnknownAction,
): action is UnknownAction & { state: Root } => action.type === 'set'

export function makeStore(root: Root): RootStore {
  return legacy_createStore((state: Root = root, action: UnknownAction) =>
    isSet(action) ? action.state : state,
  )
}

/**
 * Returns a function that dispatches one update replacing `changed` slices,
 * rotating through the keys so every key changes equally often.
 */
export function makeDriver(
  store: RootStore,
  keyCount: number,
  changed: number,
) {
  let step = 0
  return () => {
    const prev = store.getState()
    const next: Root = { ...prev }
    for (let c = 0; c < changed; c++) {
      const key = keyName((step * changed + c) % keyCount)
      next[key] = { ...prev[key], v: prev[key].v + 1 }
    }
    step++
    store.dispatch({ type: 'set', state: next })
  }
}

export type Distribution = 'even' | 'skewed'

/** Key index per subscriber. `skewed` puts 80% of subscribers on key 0. */
export function assignKeys(n: number, keyCount: number, dist: Distribution) {
  const keys: number[] = []
  for (let i = 0; i < n; i++) {
    if (dist === 'even' || keyCount === 1) keys.push(i % keyCount)
    else keys.push(i % 5 === 4 ? 1 + (i % (keyCount - 1)) : 0)
  }
  return keys
}

/** Runs a selector through the hook's own tracking code, without React. */
export function createTrackedRunner<S, R>(selector: (state: S) => R) {
  const tracker: RootKeyTracker = {
    keys: null,
    recorded: null,
    count: 0,
    readAll: false,
  }
  return { tracker, run: (state: S) => runTracked(tracker, selector, state) }
}
