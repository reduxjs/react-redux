import type { Store } from 'redux'
import type { Subscription } from './Subscription'
import type { RootKeyIndex, StateRecord, TrackedKeys } from './rootKeys'

interface Entry {
  keys: TrackedKeys
  callback: () => void
  epoch: number
  active: boolean
}

export interface KeyRegistry extends RootKeyIndex {
  byKey: Map<PropertyKey, Set<Entry>>
  all: Set<Entry>
  entries: Set<Entry>
}

const registries = new WeakMap<Subscription, KeyRegistry>()

/**
 * Returns the key registry for a subscription: a map from root key to the
 * callbacks that read it, plus the callbacks that depend on every key. On
 * each store change it compares the previous and next root at the
 * registered keys and calls only the callbacks of keys that changed.
 */
export function getRootKeyRegistry(
  store: Store,
  subscription: Subscription,
): KeyRegistry {
  let registry = registries.get(subscription)
  if (!registry) {
    registry = createKeyRegistry(store, subscription)
    registries.set(subscription, registry)
  }
  return registry
}

function createKeyRegistry(
  store: Store,
  subscription: Subscription,
): KeyRegistry {
  const byKey = new Map<PropertyKey, Set<Entry>>()
  const all = new Set<Entry>()
  const entries = new Set<Entry>()
  // Entries that ran against a state newer than `lastState`. A notification
  // can arrive after React rendered the change (RTK's autoBatchEnhancer, an
  // earlier listener that renders synchronously). If the change is undone by
  // then, comparing the two notified states finds no difference, although the
  // undone value is on screen.
  const early = new Set<Entry>()
  let epoch = 0
  let lastState: StateRecord = {}
  let unsubscribe: (() => void) | undefined

  const place = (entry: Entry, add: boolean) => {
    const { keys } = entry
    if (keys === null) {
      if (add) all.add(entry)
      else all.delete(entry)
      return
    }
    for (const key of keys) {
      let set = byKey.get(key)
      if (add) {
        if (!set) byKey.set(key, (set = new Set()))
        set.add(entry)
      } else if (set) {
        set.delete(entry)
        if (set.size === 0) byKey.delete(key)
      }
    }
  }

  const onStateChange = () => {
    const prev = lastState
    const next: StateRecord = store.getState()
    lastState = next
    if (prev === next && early.size === 0) return
    const stamp = ++epoch
    const woken: Entry[] = []
    const wake = (entry: Entry) => {
      if (entry.epoch !== stamp) {
        entry.epoch = stamp
        woken.push(entry)
      }
    }
    if (prev !== next) {
      byKey.forEach((set, key) => {
        if (prev[key] !== next[key]) set.forEach(wake)
      })
      all.forEach(wake)
    }
    early.forEach(wake)
    early.clear()
    for (const entry of woken) {
      if (entry.active) entry.callback()
    }
  }

  return {
    byKey,
    all,
    entries,
    connect(keys, callback) {
      const entry: Entry = { keys, callback, epoch: 0, active: true }
      entries.add(entry)
      place(entry, true)
      if (!unsubscribe) {
        lastState = store.getState()
        unsubscribe = subscription.addNestedSub(onStateChange)
      }
      const noteRun = (state: unknown) => {
        if (state !== lastState && entry.active) early.add(entry)
      }
      // The selector may have run before this entry existed.
      noteRun(store.getState())
      return {
        noteRun,
        setKeys(nextKeys) {
          if (entry.active) place(entry, false)
          entry.keys = nextKeys
          if (entry.active) place(entry, true)
        },
        disconnect() {
          if (!entry.active) return
          entry.active = false
          entries.delete(entry)
          early.delete(entry)
          place(entry, false)
          if (entries.size === 0 && unsubscribe) {
            unsubscribe()
            unsubscribe = undefined
          }
        },
      }
    },
  }
}
