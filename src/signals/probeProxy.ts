import { throwStateMutationError } from './mutationError'
import { isPlainObject } from './objects'
import {
  PROBE_TARGET,
  registerProxyTarget,
  shellDescriptor,
} from './proxyIdentity'

/**
 * Mutable record filled in while a selector runs against a probe proxy.
 */
export interface ProbeRecord {
  /** Raw top-level state keys the selector touched (get / has /
   *  getOwnPropertyDescriptor). */
  segments: Set<string>
  /** The selector enumerated the root's keys (Object.keys, spread,
   *  for...in). Key-set changes can't be gated by the segments alone,
   *  so an enumerating selector must build the deep tier eagerly. */
  enumerated: boolean
}

function isGuardable(value: unknown): value is object {
  return Array.isArray(value) || isPlainObject(value)
}

// Guards are cached by target identity so a probe run wraps each object
// once. Module-level: guards carry no per-probe state, and `untrackResult`
// strips them from results regardless of which probe created them.
const guardCache = new WeakMap<object, object>()

/**
 * Dev-only read-only wrapper for nested objects handed out by the probe
 * proxy. The deep tracking proxy rejects selector writes, but the probe
 * returns nested values raw — without this guard, a mutating selector
 * (e.g. `s => s.items.sort()`) silently corrupts real store state during
 * the mount evaluation and only starts throwing after promotion.
 *
 * The guard records nothing (the probe already recorded the top-level
 * segment); it exists purely to make write rejection consistent across
 * both tiers. Plain objects and arrays only: wrapping Date/Map/Set/class
 * instances breaks methods that need internal slots, and the deep tier
 * returns those raw too.
 *
 * The proxy target is an unfrozen shell (same trick as the deep tracking
 * proxy): the get trap returns nested guards, which would violate ES
 * Proxy invariants on a frozen target's non-configurable properties.
 *
 * Registered in the proxy→target map so `untrackResult` and `unwrap`
 * strip guards from selector results.
 * @param target - The raw nested state object to guard
 * @returns A proxy that reads through to `target` and throws on writes
 */
function createWriteGuard<T extends object>(target: T): T {
  const cached = guardCache.get(target)
  if (cached) return cached as T

  const shell = Array.isArray(target)
    ? []
    : Object.create(Object.getPrototypeOf(target))

  const proxy = new Proxy(shell as T, {
    get(_obj, prop) {
      if (typeof prop === 'symbol') return Reflect.get(target, prop)
      const value = (target as Record<string, unknown>)[prop]
      return isGuardable(value) ? createWriteGuard(value) : value
    },

    has(_obj, prop) {
      return Reflect.has(target, prop)
    },

    ownKeys(_obj) {
      return Reflect.ownKeys(target)
    },

    getOwnPropertyDescriptor(_obj, prop) {
      return shellDescriptor(target, prop)
    },

    getPrototypeOf(_obj) {
      return Object.getPrototypeOf(target)
    },

    set(_obj, prop) {
      throwStateMutationError('set', String(prop))
    },

    deleteProperty(_obj, prop) {
      throwStateMutationError('delete', String(prop))
    },

    defineProperty(_obj, prop) {
      throwStateMutationError('defineProperty', String(prop))
    },

    setPrototypeOf() {
      throwStateMutationError('setPrototypeOf', '')
    },
  }) as T

  guardCache.set(target, proxy)
  registerProxyTarget(proxy as object, target)
  return proxy
}

/**
 * Create a one-level-shallow probe proxy over the root state object.
 *
 * Unlike the deep tracking proxy, the probe:
 * - records only WHICH top-level keys the selector reads (no signals,
 *   no path strings, no nested proxies)
 * - returns raw nested values, so the selector runs at native speed
 *   below the first level (in production; dev builds wrap nested
 *   objects in write guards so mutating selectors throw at mount too)
 *
 * The proxy target is an unfrozen shell so the dev-mode get trap can
 * return write guards without violating ES Proxy invariants on frozen
 * state; the other traps read through to the real state object.
 *
 * The get trap answers `PROBE_TARGET` with the raw state, so
 * `untrackResult` and `unwrap` strip the proxy from selector results
 * (`s => s`, `s => ({ root: s })`) without a per-probe WeakMap insert.
 *
 * Only plain-object roots may be probed: for class instances / Map /
 * Set roots, method calls through the proxy would run with the proxy as
 * `this` and break internal-slot access. Callers must check first.
 * @param state - The root state object (plain object)
 * @returns The probe proxy and the record it fills in
 */
export function createProbeProxy<T extends object>(
  state: T,
): { proxy: T; record: ProbeRecord } {
  const record: ProbeRecord = { segments: new Set(), enumerated: false }

  const shell = Object.create(Object.getPrototypeOf(state)) as T

  const proxy = new Proxy(shell, {
    get(_obj, prop) {
      if (typeof prop === 'symbol') {
        return prop === PROBE_TARGET ? state : Reflect.get(state, prop)
      }
      record.segments.add(prop)
      const value = (state as Record<string, unknown>)[prop]
      if (process.env.NODE_ENV !== 'production' && isGuardable(value)) {
        return createWriteGuard(value)
      }
      return value
    },

    has(_obj, prop) {
      if (typeof prop !== 'symbol') record.segments.add(prop)
      return Reflect.has(state, prop)
    },

    ownKeys(_obj) {
      record.enumerated = true
      return Reflect.ownKeys(state)
    },

    // Fires for Object.getOwnPropertyDescriptor and hasOwnProperty, and
    // per-key during enumeration (where `enumerated` is already set by
    // ownKeys). A single descriptor read reveals one key's existence and
    // value — record it as a segment read, like get/has.
    getOwnPropertyDescriptor(_obj, prop) {
      if (typeof prop !== 'symbol') record.segments.add(prop)
      return shellDescriptor(state, prop)
    },

    getPrototypeOf(_obj) {
      return Object.getPrototypeOf(state)
    },

    set(_obj, prop) {
      throwStateMutationError('set', String(prop))
    },

    deleteProperty(_obj, prop) {
      throwStateMutationError('delete', String(prop))
    },

    defineProperty(_obj, prop) {
      throwStateMutationError('defineProperty', String(prop))
    },

    setPrototypeOf() {
      throwStateMutationError('setPrototypeOf', '')
    },
  }) as T

  return { proxy, record }
}

const ENUMERATION_FOUND: unique symbol = Symbol('enumeration found')

// Per-check state shared by the inspector traps. Checks never nest: the
// selector runs synchronously and inspectors are only handed out inside
// selectorEnumeratesCollection.
let inspectionEnumerated = false

const inspectorCache = new WeakMap<object, object>()

// A keyed collection (an entity map, `mentions` by id) holds a record per
// key; a record (an RTK Query cache entry) mixes primitive fields. Copying
// a record with spread reads a fixed set of fields, so only enumerating a
// collection ties the selector to an open-ended set of entries. An empty
// object counts as a collection: its future entries are unknown.
function isKeyedCollection(target: object): boolean {
  if (Array.isArray(target)) return false
  for (const key in target) {
    const value = (target as Record<string, unknown>)[key]
    if (typeof value !== 'object' || value === null) return false
  }
  return true
}

function createInspector<T extends object>(target: T, nested: boolean): T {
  if (nested) {
    const cached = inspectorCache.get(target)
    if (cached) return cached as T
  }

  const shell = Array.isArray(target)
    ? []
    : Object.create(Object.getPrototypeOf(target))

  const proxy = new Proxy(shell as T, {
    get(_obj, prop) {
      if (typeof prop === 'symbol') {
        return prop === PROBE_TARGET && !nested
          ? target
          : Reflect.get(target, prop)
      }
      const value = (target as Record<string, unknown>)[prop]
      return isGuardable(value) ? createInspector(value, true) : value
    },

    has(_obj, prop) {
      return Reflect.has(target, prop)
    },

    ownKeys(_obj) {
      if (nested && isKeyedCollection(target)) {
        inspectionEnumerated = true
        throw ENUMERATION_FOUND
      }
      return Reflect.ownKeys(target)
    },

    getOwnPropertyDescriptor(_obj, prop) {
      return shellDescriptor(target, prop)
    },

    getPrototypeOf(_obj) {
      return Object.getPrototypeOf(target)
    },

    set(_obj, prop) {
      throwStateMutationError('set', String(prop))
    },

    deleteProperty(_obj, prop) {
      throwStateMutationError('delete', String(prop))
    },

    defineProperty(_obj, prop) {
      throwStateMutationError('defineProperty', String(prop))
    },

    setPrototypeOf() {
      throwStateMutationError('setPrototypeOf', '')
    },
  }) as T

  if (nested) {
    inspectorCache.set(target, proxy)
    registerProxyTarget(proxy as object, target)
  }
  return proxy
}

/**
 * Run `selector` against read-only inspectors over `state` and report
 * whether it enumerates the keys of a nested keyed collection, an object
 * whose values are all objects (`Object.values(s.mentions)`, `for...in`,
 * spread). The run stops at the first enumeration; its result is
 * discarded. Array iteration does not count: the deep tier tracks array
 * elements by key and length. Spreading a record with primitive fields
 * does not count either.
 *
 * Such a selector depends on the whole collection, so it re-runs on
 * every change to it in either tier, and a deep-tier re-run through
 * per-entry tracking proxies costs several times a probe re-run.
 *
 * A selector that throws for another reason reports false; promotion
 * surfaces that error through its own evaluation.
 * @param state - The root state object (plain object)
 * @param selector - The selector to inspect
 * @returns Whether the selector enumerated a nested plain object
 */
export function selectorEnumeratesCollection<T extends object>(
  state: T,
  selector: (state: T) => unknown,
): boolean {
  inspectionEnumerated = false
  try {
    selector(createInspector(state, false))
  } catch {
    // ENUMERATION_FOUND, or a selector error; the flag tells them apart
    // even when the selector catches the sentinel itself.
  }
  const found = inspectionEnumerated
  inspectionEnumerated = false
  return found
}
