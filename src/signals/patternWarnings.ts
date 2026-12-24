import type { RecNode } from './probeProxy'
import { findEnumeratedCollections, keyedCollectionLeaves } from './probeProxy'

// Development only. Detects the same selector enumerating the same keyed
// collection in more than one mounted component, e.g. every row of a
// list counting matching entries with `Object.values(state.mentions)`.
// Under signals each of those hooks depends on the whole collection, so
// any change to it re-runs every one of them.

interface WarningState {
  // Committed hooks per collection object, grouped by selector source.
  hooks: WeakMap<object, Map<string, number>>
  warned: Set<string>
}

// Keyed by the store's registry, so each store warns once per selector.
const states = new WeakMap<object, WarningState>()

const stateFor = (owner: object): WarningState => {
  let state = states.get(owner)
  if (state === undefined) {
    state = { hooks: new WeakMap(), warned: new Set() }
    states.set(owner, state)
  }
  return state
}

// Wrappers built by `createSelector` differ per call site but share the
// result function's source, so group on that when there is one.
type AnySelector = (...args: never[]) => unknown

const selectorSource = (selector: AnySelector): string => {
  const resultFunc = (selector as { resultFunc?: unknown }).resultFunc
  return Function.prototype.toString.call(
    typeof resultFunc === 'function' ? resultFunc : selector,
  )
}

/**
 * Development only. Called when a coarse-tier hook commits. If its probe
 * footprint depends on a keyed collection as a whole and the selector
 * enumerates that collection, count the hook against the selector's
 * source; warn once when a second committed hook does the same.
 * @param owner - Per-store key (the signal registry)
 * @param state - The state the hook was probed against
 * @param root - The probe record's path tree
 * @param selector - The hook's current selector
 * @returns A function that removes the hook from the counts, or null when
 *   the hook was not counted
 */
export function noteCommittedHook<S extends object>(
  owner: object,
  state: S,
  root: RecNode,
  selector: (state: S) => unknown,
): (() => void) | null {
  const leaves = keyedCollectionLeaves(state, root)
  if (leaves.size === 0) return null
  const { hooks, warned } = stateFor(owner)
  const source = selectorSource(selector)
  // A selector warns once per store, so after that its hooks need no replay.
  if (warned.has(source)) return null
  const enumerated = findEnumeratedCollections(state, selector)
  if (enumerated === null) return null

  const counted: Map<string, number>[] = []
  for (const collection of enumerated) {
    const path = leaves.get(collection)
    if (path === undefined) continue
    let bySource = hooks.get(collection)
    if (bySource === undefined) {
      bySource = new Map()
      hooks.set(collection, bySource)
    }
    const count = (bySource.get(source) ?? 0) + 1
    bySource.set(source, count)
    counted.push(bySource)
    if (count >= 2 && !warned.has(source)) {
      warned.add(source)
      warnSharedEnumeration(selector, path)
    }
  }
  if (counted.length === 0) return null
  return () => {
    for (const bySource of counted) {
      const count = (bySource.get(source) ?? 1) - 1
      if (count === 0) bySource.delete(source)
      else bySource.set(source, count)
    }
  }
}

function warnSharedEnumeration(selector: AnySelector, path: string): void {
  let stack: string | undefined = undefined
  try {
    throw new Error()
  } catch (e) {
    stack = (e as Error).stack
  }
  console.warn(
    'Selector ' +
      (selector.name || 'unknown') +
      ' loops over `state.' +
      path +
      '` in more than one component. With unstable_useSignalSelector, every component running this selector re-runs it whenever anything in `state.' +
      path +
      '` changes.' +
      '\nDerive the per-item values once with a memoized selector over the whole collection (for example, a lookup table by id from createSelector), and read the one entry each component needs in its own unstable_useSignalSelector call: https://react-redux.js.org/api/useSignalSelector#enumerating-collections',
    { stack },
  )
}
