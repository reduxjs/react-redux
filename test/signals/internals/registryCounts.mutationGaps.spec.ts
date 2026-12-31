import { reconcileState } from '../../../src/signals/diff'
import { alienEngine } from '../../../src/signals/engine'
import { SWEEP_DELAY } from '../../../src/signals/sweeper'
import { createRegistry } from '../helpers/registry'

describe('path registry bookkeeping', () => {
  it('still finds a child after its parent signal is released', () => {
    const registry = createRegistry()
    registry.getOrCreate('user.a', 1)
    const user = registry.getOrCreate('user', {})
    registry.release('user', user)
    expect(registry.hasPrefix('user')).toBe(true)
  })

  it('prunes a path that has only linked ancestors', () => {
    const registry = createRegistry()
    registry.getOrCreate('group.user.a', 1)
    registry.prune('group')
    expect(registry.has('group.user.a')).toBe(false)
  })

  it('prunes the remaining child after its sibling was pruned', () => {
    const registry = createRegistry()
    registry.getOrCreate('group.user.a', 1)
    registry.getOrCreate('group.user.b', 1)
    registry.prune('group.user.b')
    registry.prune('group')
    expect(registry.has('group.user.a')).toBe(false)
  })

  it('still finds a sibling after pruning a parent that was never registered', () => {
    const registry = createRegistry()
    registry.getOrCreate('group.other', 1)
    registry.getOrCreate('group.user.a', 1)
    registry.prune('group.user')
    expect(registry.hasPrefix('group')).toBe(true)
  })

  it('sweeps a dead branch and keeps the live path beside it', () => {
    const registry = createRegistry()
    const user = registry.getOrCreate('user', {})
    registry.ensurePrefix('user.c')
    registry.ensurePrefix('user.c.dead')
    registry.getOrCreate('user.c.live', 1)
    registry.release('user', user)
    expect(registry.debugStats().prefixOnlyPaths).toBe(1)
    expect(registry.hasPrefix('user.c')).toBe(true)
  })

  it('lets dispatches sweep what a released path left behind', () => {
    const registry = createRegistry()
    const user = registry.getOrCreate('user', {})
    registry.ensurePrefix('user.c')
    registry.ensurePrefix('user.c.dead')
    registry.release('user', user)
    expect(registry.debugStatsWithoutSweep().prefixOnlyPaths).toBe(2)
    for (let tick = 0; tick <= SWEEP_DELAY; tick++) {
      reconcileState({ tick }, { tick: tick + 1 }, registry, alienEngine)
    }
    expect(registry.debugStatsWithoutSweep().prefixOnlyPaths).toBe(0)
  })
})
