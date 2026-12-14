/**
 * Decides when the prefix-only paths under a released path are removed.
 *
 * A released interior path can sit above prefix-only paths that never got
 * a signal. They have to go eventually or the registry leaks, but
 * sweeping right away is expensive when the path is read again soon:
 * memoized selectors shared between components move a dependency from
 * one component to another, so a path can lose its last subscriber in
 * one dispatch and be read again a few dispatches later, and every such
 * read re-registers the whole subtree.
 *
 * The registry reports events and carries out the sweeps; the sweeper
 * only decides which held paths to sweep on each dispatch.
 */
export interface Sweeper {
  /** `path` lost its last signal and still has paths below it. */
  released(path: string): void
  /** `path` was registered again, as a signal or a prefix-only entry. */
  read(path: string): void
  /** `path` is no longer registered at all. */
  forget(path: string): void
  /** A dispatch is starting. Returns the held paths to sweep now. */
  tick(): readonly string[]
  /** Paths held. */
  size(): number
  /** Returns every held path and stops holding them. */
  drain(): readonly string[]
}

/** Dispatches a released path must go unread before it is swept. */
export const SWEEP_DELAY = 16

const NOTHING: readonly string[] = []

/** Sweeps a path once it has gone `delay` dispatches without a read. */
export function createSweeper(delay: number = SWEEP_DELAY): Sweeper {
  // Held path -> dispatch count at its release.
  const held = new Map<string, number>()
  let ticks = 0
  const drop = (path: string) => {
    held.delete(path)
  }
  return {
    released(path) {
      held.set(path, ticks)
    },
    read: drop,
    forget: drop,
    tick() {
      ticks++
      if (held.size === 0) return NOTHING
      const due: string[] = []
      for (const [path, at] of held) {
        if (at + delay <= ticks) {
          due.push(path)
          held.delete(path)
        }
      }
      return due
    },
    size: () => held.size,
    drain() {
      const paths = Array.from(held.keys())
      held.clear()
      return paths
    },
  }
}
