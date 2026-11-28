// Operation counters for benchmark analysis, not public API. A page opts in
// by setting `globalThis.__REACT_REDUX_SIGNALS_COUNTERS__ = {}` before this
// module loads; the counters are then incremented on that object. When it
// is unset, `counters` is null and every site is a single null check.
export interface SignalCounters {
  dispatches: number
  hooksMounted: number
  hooksUnmounted: number
  coarseHits: number
  coarseReruns: number
  promotions: number
  promotionsCapped: number
  keptCoarse: number
  probeEvals: number
  trackedEvals: number
  rawEvals: number
  rootProxies: number
  childProxies: number
  signalsCreated: number
  signalsReleased: number
}

const readCounters = (): SignalCounters | null => {
  const target = (globalThis as { __REACT_REDUX_SIGNALS_COUNTERS__?: unknown })
    .__REACT_REDUX_SIGNALS_COUNTERS__
  if (typeof target !== 'object' || target === null) return null
  const fields: SignalCounters = {
    dispatches: 0,
    hooksMounted: 0,
    hooksUnmounted: 0,
    coarseHits: 0,
    coarseReruns: 0,
    promotions: 0,
    promotionsCapped: 0,
    keptCoarse: 0,
    probeEvals: 0,
    trackedEvals: 0,
    rawEvals: 0,
    rootProxies: 0,
    childProxies: 0,
    signalsCreated: 0,
    signalsReleased: 0,
  }
  return Object.assign(target, fields)
}

export const counters: SignalCounters | null = readCounters()
