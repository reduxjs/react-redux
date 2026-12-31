// Operation counters for benchmark analysis, not public API. A page opts in
// by setting `globalThis.__REACT_REDUX_SIGNALS_COUNTERS__ = {}` before the
// first path signal registry is created (in practice, before the first
// <SignalProvider> renders); the counters are then incremented on that
// object. When it is unset, `counters` stays null and every site is a single
// null check.
//
// The global is read on first use rather than at module load. A module-level
// read would be a side effect that keeps this file in every bundle that
// imports the main entry point, including apps that never use signals.
export interface SignalCounters {
  dispatches: number
  hooksMounted: number
  hooksUnmounted: number
  coarseHits: number
  coarseReruns: number
  promotions: number
  keptCoarse: number
  probeEvals: number
  trackedEvals: number
  rawEvals: number
  rootProxies: number
  childProxies: number
  signalsCreated: number
  signalsReleased: number
  // Development builds only: the sites are on the per-dispatch diff path, so
  // production bundles leave them out.
  /** State nodes the diff descended into. */
  diffNodes: number
  /** Keys the diff compared inside changed objects. */
  diffKeys: number
  /** `registry.hasPrefix` calls. */
  prefixChecks: number
}

const readCounters = (): SignalCounters | null => {
  const target = (globalThis as { __REACT_REDUX_SIGNALS_COUNTERS__?: unknown })
    .__REACT_REDUX_SIGNALS_COUNTERS__
  if (typeof target !== 'object' || target === null) return null
  const fields = {
    dispatches: 0,
    hooksMounted: 0,
    hooksUnmounted: 0,
    coarseHits: 0,
    coarseReruns: 0,
    promotions: 0,
    keptCoarse: 0,
    probeEvals: 0,
    trackedEvals: 0,
    rawEvals: 0,
    rootProxies: 0,
    childProxies: 0,
    signalsCreated: 0,
    signalsReleased: 0,
  }
  return Object.assign(
    target,
    fields,
    process.env.NODE_ENV !== 'production'
      ? { diffNodes: 0, diffKeys: 0, prefixChecks: 0 }
      : null,
  ) as SignalCounters
}

let countersRead = false

export let counters: SignalCounters | null = null

export function initCounters(): void {
  if (countersRead) return
  countersRead = true
  counters = readCounters()
}
