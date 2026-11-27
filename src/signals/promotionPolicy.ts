// When a coarse-tier hook builds its deep tier. A coarse hit re-runs the
// selector through a probe proxy; a hook promotes once it has seen
// `promoteAfter` hits that left its result unchanged, and at most
// `promoteCap` hooks promote per dispatch (the rest stay coarse and try
// again on their next hit). `promoteAfter: 0` promotes on the first hit
// without a re-run.
export interface PromotionPolicy {
  promoteAfter: number
  promoteCap: number
  // Promotions in the dispatch currently being delivered. Reset by
  // `<SignalProvider>` before it walks the coarse hits.
  promotedThisDispatch: number
}

export const DEFAULT_PROMOTE_AFTER = 1
// Without a cap, every hook that reaches the threshold on the same dispatch
// promotes together (hundreds of list rows on a busy screen), which puts the
// whole build cost on one dispatch.
export const DEFAULT_PROMOTE_CAP = 10

interface PromotionGlobals {
  __REACT_REDUX_SIGNALS_COARSE_ONLY__?: unknown
  __REACT_REDUX_SIGNALS_PROMOTE_AFTER__?: unknown
  __REACT_REDUX_SIGNALS_PROMOTE_CAP__?: unknown
}

const nonNegative = (value: unknown): number | undefined =>
  typeof value === 'number' && value >= 0 ? value : undefined

// The globals are benchmark-only switches, not public API. Read once per
// store by `<SignalProvider>`. The coarse-only switch keeps every hook in
// the coarse tier.
export function readPromotionPolicy(): PromotionPolicy {
  const globals = globalThis as PromotionGlobals
  const promoteAfter =
    globals.__REACT_REDUX_SIGNALS_COARSE_ONLY__ === true
      ? Infinity
      : (nonNegative(globals.__REACT_REDUX_SIGNALS_PROMOTE_AFTER__) ??
        DEFAULT_PROMOTE_AFTER)
  return {
    promoteAfter,
    promoteCap:
      nonNegative(globals.__REACT_REDUX_SIGNALS_PROMOTE_CAP__) ??
      DEFAULT_PROMOTE_CAP,
    promotedThisDispatch: 0,
  }
}
