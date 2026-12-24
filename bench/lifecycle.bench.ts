// @vitest-environment node
import { bench, describe } from 'vitest'
import { getRootKeyRegistry } from '../src/utils/rootKeyRegistry'
import type { RootKeyHandle } from '../src/utils/rootKeys'
import { createSubscription } from '../src/utils/Subscription'
import { keyName, makeRoot, makeStore } from './helpers'

const KEYS = 20
const noop = () => {}

for (const n of [1000, 10000]) {
  const keyLists = Array.from({ length: n }, (_, i) => [keyName(i % KEYS)])
  const widerLists = Array.from({ length: n }, (_, i) => [
    keyName(i % KEYS),
    keyName((i + 1) % KEYS),
  ])

  describe(`mount and unmount N=${n}`, () => {
    bench('stock', () => {
      const store = makeStore(makeRoot(KEYS))
      const subscription = createSubscription(store)
      const unsubscribes: (() => void)[] = []
      for (let i = 0; i < n; i++)
        unsubscribes.push(subscription.addNestedSub(noop))
      for (const unsubscribe of unsubscribes) unsubscribe()
    })
    bench('keyRegistry', () => {
      const store = makeStore(makeRoot(KEYS))
      const index = getRootKeyRegistry(store, createSubscription(store))
      const handles: RootKeyHandle[] = []
      for (let i = 0; i < n; i++) handles.push(index.connect(keyLists[i], noop))
      for (const handle of handles) handle.disconnect()
    })
  })

  describe(`change keys N=${n}`, () => {
    let handles: RootKeyHandle[] | undefined
    bench(
      'keyRegistry',
      () => {
        if (!handles) throw new Error('setup did not run')
        for (let i = 0; i < n; i++) handles[i].setKeys(widerLists[i])
        for (let i = 0; i < n; i++) handles[i].setKeys(keyLists[i])
      },
      {
        setup: () => {
          const store = makeStore(makeRoot(KEYS))
          const index = getRootKeyRegistry(store, createSubscription(store))
          handles = keyLists.map((keys) => index.connect(keys, noop))
        },
        teardown: () => {
          handles = undefined
        },
      },
    )
  })
}
