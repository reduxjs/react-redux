/**
 * The root state keys a selector read on its last run, or `null` when it
 * depends on the whole root (it enumerated the root, returned it, or read
 * no keys).
 */
export type TrackedKeys = readonly PropertyKey[] | null

export type StateRecord = Record<PropertyKey, unknown>

export interface RootKeyHandle {
  setKeys: (keys: TrackedKeys) => void
  /**
   * Reports a state the selector ran against. If the index has not been
   * notified of that state yet, the next notification always calls back.
   */
  noteRun: (state: unknown) => void
  disconnect: () => void
}

/**
 * Notifies connected callbacks only when the root state changed at one of
 * their keys. One index exists per `Subscription`, and it listens on that
 * subscription, so nested subscriptions keep their parent-first order.
 */
export interface RootKeyIndex {
  connect: (keys: TrackedKeys, callback: () => void) => RootKeyHandle
}
