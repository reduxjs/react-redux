import { describe, expect, it } from 'vitest'

import {
  createLeafTracker,
  createTrackingProxy,
  finalizeDependencies,
} from '../../../src/signals/trackingProxy'
import { createRegistry } from '../helpers/registry'

describe('finalizeDependencies counter laws', () => {
  type Item = { id: number; name: string; tags: { a: number } }
  const itemsState = (n: number) => ({
    todos: {
      items: Array.from({ length: n }, (_, i): Item => ({
        id: i,
        name: `n${i}`,
        tags: { a: i },
      })),
    },
  })
  type ItemsState = ReturnType<typeof itemsState>
  const selectors: Record<string, (s: ItemsState) => unknown> = {
    spreadEach: (s) => {
      const items = s.todos.items
      const out = []
      for (let i = 0; i < items.length; i++) out.push({ ...items[i] })
      return out
    },
    nestedSpread: (s) => {
      const items = s.todos.items
      const out = []
      for (let i = 0; i < items.length; i++) {
        const t = items[i]
        out.push({ ...t, tags: { ...t.tags } })
      }
      return out
    },
  }

  /** Counter changes made by finalizing one tracked evaluation. */
  function finalizeCounts<S extends object>(
    state: S,
    select: (s: S) => unknown,
  ): number {
    const registry = createRegistry()
    const tracker = createLeafTracker()
    registry.evaluation.tracker = tracker
    select(createTrackingProxy(state, '', registry))
    registry.evaluation.tracker = null
    // Count path comparisons in both the prefix scan and the ancestor walk.
    const { startsWith, lastIndexOf } = String.prototype
    let checks = 0
    try {
      String.prototype.startsWith = function (prefix: string, pos?: number) {
        checks++
        return startsWith.call(this, prefix, pos)
      }
      String.prototype.lastIndexOf = function (key: string, pos?: number) {
        checks++
        return lastIndexOf.call(this, key, pos)
      }
      finalizeDependencies(tracker, registry)
    } finally {
      String.prototype.startsWith = startsWith
      String.prototype.lastIndexOf = lastIndexOf
    }
    return checks
  }

  it.each(Object.keys(selectors))(
    '%s: collapsed-ancestor checks grow linearly with the enumerated objects',
    (name) => {
      const points = [100, 300, 900].map((n) => ({
        n,
        y: finalizeCounts(itemsState(n), selectors[name]),
      }))
      expect(points[0].y).toBeGreaterThan(0)
      const slope = Math.log(points[2].y / points[0].y) / Math.log(9)
      expect(slope).toBeLessThan(1.05)
    },
  )
})
