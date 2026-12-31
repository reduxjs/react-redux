import type { StateRecord, TrackedKeys } from './rootKeys'

/**
 * Root keys read by one selector. `keys` is the result of the last completed
 * run, and keeps its identity when a run reads the same keys in the same
 * order. The other fields describe the run in progress: `count` is how many
 * reads matched `keys` so far, and `recorded` is null until a read differs.
 */
export interface RootKeyTracker {
  keys: TrackedKeys
  recorded: PropertyKey[] | null
  count: number
  readAll: boolean
}

let current: RootKeyTracker | null = null

const record = (key: PropertyKey) => {
  const tracker = current
  if (tracker === null) return
  const { recorded, keys, count } = tracker
  if (recorded !== null) {
    if (!recorded.includes(key)) recorded.push(key)
  } else if (keys === null) {
    tracker.recorded = [key]
  } else if (count < keys.length && keys[count] === key) {
    tracker.count = count + 1
  } else {
    for (let i = 0; i < count; i++) {
      if (keys[i] === key) return
    }
    const next = keys.slice(0, count)
    next.push(key)
    tracker.recorded = next
  }
}

const handler: ProxyHandler<StateRecord> = {
  get(target, key) {
    record(key)
    return target[key]
  },
  has(target, key) {
    record(key)
    return key in target
  },
  getOwnPropertyDescriptor(target, key) {
    record(key)
    return Reflect.getOwnPropertyDescriptor(target, key)
  },
  ownKeys(target) {
    if (current !== null) current.readAll = true
    return Reflect.ownKeys(target)
  },
}

export const sameKeys = (a: TrackedKeys, b: TrackedKeys) => {
  if (a === b) return true
  if (a === null || b === null || a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

/**
 * Runs a selector against a one-level proxy over the root and stores the keys
 * it read in `tracker.keys`. Enumerating the root, returning it, or reading no
 * keys means the selector depends on every key.
 *
 * The proxy is new on every run because memoized selectors cache on the
 * identity of their input: a reused proxy would let them skip their reads,
 * and no keys would be recorded.
 */
export function runTracked<TState, Selected>(
  tracker: RootKeyTracker,
  selector: (state: TState) => Selected,
  state: TState,
): Selected {
  const outer = current
  tracker.recorded = null
  tracker.count = 0
  tracker.readAll = false
  current = tracker
  let selection: unknown
  try {
    const proxy = new Proxy(state as StateRecord, handler)
    selection = selector(proxy as TState)
    if (selection === proxy) {
      selection = state
      tracker.readAll = true
    }
  } finally {
    current = outer
  }
  const { recorded, keys, count } = tracker
  if (tracker.readAll || (recorded === null && count === 0)) {
    tracker.keys = null
  } else if (recorded !== null) {
    tracker.keys = recorded
    tracker.recorded = null
  } else if (keys !== null && count < keys.length) {
    tracker.keys = keys.slice(0, count)
  }
  return selection as Selected
}
