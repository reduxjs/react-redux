// @vitest-environment node
import { bench, describe } from 'vitest'
import type { Root } from './helpers'
import { createTrackedRunner, keyName, makeRoot } from './helpers'

const root = makeRoot(20)

const sumKeys = (count: number) => (state: Root) => {
  let total = 0
  for (let i = 0; i < count; i++) total += state[keyName(i)].v
  return total
}

const selectors: Record<string, (state: Root) => unknown> = {
  'read 1 key': (state) => state.k0.v,
  'read 3 keys': sumKeys(3),
  'read 10 keys': sumKeys(10),
  'read 1 key 10 times': (state) => {
    let total = 0
    for (let i = 0; i < 10; i++) total += state.k0.items[i]
    return total
  },
  'in check': (state) => 'k3' in state,
  'missing key': (state) => state.missing?.v ?? 0,
  'Object.keys': (state) => Object.keys(state).length,
  spread: (state) => ({ ...state }),
  'derive 50 items': (state) =>
    state.k0.items.filter((item) => item % 2 === 0).length,
}

for (const [name, selector] of Object.entries(selectors)) {
  describe(name, () => {
    const runner = createTrackedRunner(selector)
    bench('plain', () => {
      selector(root)
    })
    bench('tracked', () => {
      runner.run(root)
    })
  })
}
