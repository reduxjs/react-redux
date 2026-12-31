// @vitest-environment node
import { bench, describe } from 'vitest'
import { getRootKeyRegistry } from '../src/utils/rootKeyRegistry'
import { createSubscription } from '../src/utils/Subscription'
import type { Distribution, Root } from './helpers'
import {
  assignKeys,
  createTrackedRunner,
  ITEMS,
  keyName,
  makeDriver,
  makeRoot,
  makeStore,
} from './helpers'
import { writeResult } from './output'

type Impl = 'stock' | 'keyRegistry' | 'dispatchOnly'

interface Case {
  n: number
  k: number
  changed: number
  dist: Distribution
}

/**
 * Builds a store, a Provider-style root subscription and `n` subscribers
 * that each read one slice. The stock arm checks every selector on every
 * dispatch, as `useSelector` does. The registry arm runs woken selectors
 * through the tracking proxy, as `useSliceTrackedSelector` does.
 */
function build(impl: Impl, c: Case) {
  const store = makeStore(makeRoot(c.k))
  const subscription = createSubscription(store)
  subscription.onStateChange = subscription.notifyNestedSubs
  const assigned = assignKeys(c.n, c.k, c.dist)
  const counts = { woken: 0, changed: 0 }
  if (impl === 'dispatchOnly') {
    subscription.trySubscribe()
  }
  for (let i = 0; i < c.n && impl !== 'dispatchOnly'; i++) {
    const key = keyName(assigned[i])
    const item = i % ITEMS
    const selector = (state: Root) => state[key].items[item]
    if (impl === 'stock') {
      let last = selector(store.getState())
      subscription.addNestedSub(() => {
        counts.woken++
        const value = selector(store.getState())
        if (value !== last) {
          last = value
          counts.changed++
        }
      })
    } else {
      const index = getRootKeyRegistry(store, subscription)
      const runner = createTrackedRunner(selector)
      let last = runner.run(store.getState())
      let keys = runner.tracker.keys
      const handle = index.connect(keys, () => {
        counts.woken++
        const value = runner.run(store.getState())
        if (runner.tracker.keys !== keys) {
          keys = runner.tracker.keys
          handle.setKeys(keys)
        }
        if (value !== last) {
          last = value
          counts.changed++
        }
      })
    }
  }
  return { dispatch: makeDriver(store, c.k, c.changed), counts }
}

const cases: Case[] = []
for (const n of [100, 1000, 10000]) {
  for (const k of [5, 20, 100]) {
    const changedCounts = [...new Set([1, Math.max(1, Math.round(k / 10)), k])]
    for (const changed of changedCounts) {
      for (const dist of ['even', 'skewed'] as const) {
        cases.push({ n, k, changed, dist })
      }
    }
  }
}

const caseName = (c: Case) =>
  `N=${c.n} K=${c.k} changed=${c.changed} dist=${c.dist}`

const impls: Impl[] = ['dispatchOnly', 'stock', 'keyRegistry']

const DISPATCHES = 200
const counts = cases.map((c) => {
  const perImpl: Record<string, number> = {}
  for (const impl of impls) {
    if (impl === 'dispatchOnly') continue
    const built = build(impl, c)
    for (let d = 0; d < DISPATCHES; d++) built.dispatch()
    perImpl[impl] = built.counts.woken / DISPATCHES
  }
  return { case: caseName(c), ...c, wokenPerDispatch: perImpl }
})
writeResult('notify-counts.json', counts)

for (const c of cases) {
  describe(caseName(c), () => {
    for (const impl of impls) {
      let built: ReturnType<typeof build> | undefined
      bench(
        impl,
        () => {
          if (!built) throw new Error('setup did not run')
          built.dispatch()
        },
        {
          time: 250,
          warmupTime: 50,
          setup: () => {
            built = build(impl, c)
          },
          teardown: () => {
            built = undefined
          },
        },
      )
    }
  })
}
