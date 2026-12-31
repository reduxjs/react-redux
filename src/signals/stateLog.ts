/**
 * What the hooks under one `<SignalProvider>` did since the store last
 * notified it. A notification can arrive late (RTK's autoBatchEnhancer, an
 * earlier listener that renders synchronously), and React can render the
 * newer state in the meantime. Comparing only the states of two
 * notifications would miss a change that was rendered and then undone.
 */
export interface StateLog {
  /** The state of the last notification, which signals were diffed against. */
  notified: unknown
  /** Later states that selectors ran against, oldest first. */
  early: unknown[]
  /** Hooks that ran against one of those states. */
  earlyReaders: Set<() => void>
  /** Hooks that rendered a new selector which may not be committed yet. The
   *  one on screen may be untracked, so React checks it on a store change. */
  commitPending: Set<() => void>
}

export function createStateLog(state: unknown): StateLog {
  return {
    notified: state,
    early: [],
    earlyReaders: new Set(),
    commitPending: new Set(),
  }
}

export function noteRead(
  log: StateLog,
  state: unknown,
  recheck: () => void,
): void {
  const { early } = log
  const last = early.length > 0 ? early[early.length - 1] : log.notified
  if (state !== last) early.push(state)
  if (early.length > 0) log.earlyReaders.add(recheck)
}
