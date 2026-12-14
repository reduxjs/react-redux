import type { Sweeper } from '../../../../src/signals/sweeper'

interface PathRecord {
  /**
   * `held` until swept; `swept` until read again or expired; then `live`
   * until released again or the path is removed.
   */
  state: 'held' | 'swept' | 'live'
  delay: number
  /** Tick of the release, or of the sweep while `swept`. */
  at: number
}

/**
 * A sweeper that learns, kept here to compare against the shipped fixed
 * delay. It sweeps a path after `dispatches` dispatches without a read,
 * and a path read again after its sweep gets its next delay multiplied by
 * `growth`, up to `maxDispatches`. A swept path that is not read again
 * within one more delay is forgotten.
 */
export function createBackoffSweeper({
  dispatches,
  growth,
  maxDispatches,
}: {
  dispatches: number
  growth: number
  maxDispatches: number
}): Sweeper {
  const records = new Map<string, PathRecord>()
  let ticks = 0
  return {
    released(path) {
      const record = records.get(path)
      if (record === undefined) {
        records.set(path, { state: 'held', delay: dispatches, at: ticks })
      } else {
        record.state = 'held'
        record.at = ticks
      }
    },
    read(path) {
      const record = records.get(path)
      if (record === undefined) return
      if (record.state === 'swept') {
        record.state = 'live'
        record.delay = Math.min(record.delay * growth, maxDispatches)
      } else if (record.delay === dispatches) {
        records.delete(path)
      } else {
        record.state = 'live'
      }
    },
    forget(path) {
      // A swept record has to outlive the sweep that removed its path,
      // since a read after that is what grows the delay.
      if (records.get(path)?.state !== 'swept') records.delete(path)
    },
    tick() {
      ticks++
      const due: string[] = []
      for (const [path, record] of records) {
        if (record.state === 'live' || record.at + record.delay > ticks) {
          continue
        }
        if (record.state === 'swept') {
          records.delete(path)
        } else {
          due.push(path)
          record.state = 'swept'
          record.at = ticks
        }
      }
      return due
    },
    size: () => records.size,
    drain() {
      const paths: string[] = []
      for (const [path, record] of records) {
        if (record.state === 'held') paths.push(path)
      }
      records.clear()
      return paths
    },
  }
}
