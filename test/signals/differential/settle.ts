import type {
  PathSignalRegistry,
  RegistryStats,
} from '../../../src/signals/pathSignalRegistry'

type Counts = RegistryStats & { sweepRecords?: number }

const nonZero = (counts: object) =>
  Object.entries(counts).filter(([, n]) => n !== 0)

export type SettleOutcome =
  | { kind: 'empty'; reconciles: number }
  /** Entries remain after the idle dispatches, but sweeping every held path clears them. */
  | { kind: 'stuck'; reconciles: number; held: Counts }
  /** Entries remain even after sweeping every held path. */
  | { kind: 'leak'; reconciles: number; held: Counts; drained: Counts }

/**
 * After every subscriber is gone, plays up to `maxReconciles` idle
 * dispatches and reports whether the registry and its sweeper emptied on
 * their own. The sweeper's own delay decides every sweep here; nothing is
 * drained until the idle dispatches are used up.
 */
export function settleRegistry(
  registry: PathSignalRegistry,
  maxReconciles: number,
): SettleOutcome {
  let reconciles = 0
  for (;;) {
    const held = registry.debugStatsWithoutSweep()
    if (nonZero(held).length === 0) return { kind: 'empty', reconciles }
    if (reconciles === maxReconciles) {
      const drained = registry.debugStats()
      return nonZero(drained).length === 0
        ? { kind: 'stuck', reconciles, held }
        : { kind: 'leak', reconciles, held, drained }
    }
    registry.startReconcile()
    reconciles++
  }
}

/**
 * Idle dispatches a sweeper with a fixed `delay` needs to sweep everything
 * it holds. Two delays cover a parent that is only released once the
 * paths below it are swept, plus a margin of two.
 */
export const settleBound = (delay: number): number => delay * 2 + 2
