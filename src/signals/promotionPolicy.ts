// When a coarse-tier hook builds its deep tier. A coarse hit re-runs the
// selector through a probe proxy; a hook promotes once it has seen
// `promoteAfter` hits that left its result unchanged, and at most
// `promoteCap` hooks promote per dispatch (the rest stay coarse and try
// again on their next hit; uncapped by default). `promoteAfter: 0`
// promotes on the first hit without a re-run. A ready hook whose selector
// enumerates a keyed collection stays coarse instead (see onCoarseHit in
// useSignalSelector).
export interface PromotionPolicy {
  promoteAfter: number
  promoteCap: number
  // Promotions in the dispatch currently being delivered. Reset by
  // `<SignalProvider>` before it walks the coarse hits.
  promotedThisDispatch: number
}

export const DEFAULT_PROMOTE_AFTER = 1
// A fixed per-dispatch cap turns a one-time promotion cost into one that
// lasts (waiting hooks / cap) dispatches, each re-running every waiting
// hook's probe, which is worse for large mounted trees.
export const DEFAULT_PROMOTE_CAP = Infinity

interface PromotionGlobals {
  __REACT_REDUX_SIGNALS_COARSE_ONLY__?: unknown
  __REACT_REDUX_SIGNALS_PROMOTE_AFTER__?: unknown
  __REACT_REDUX_SIGNALS_PROMOTE_CAP__?: unknown
}

const nonNegative = (value: unknown): number | undefined =>
  typeof value === 'number' && value >= 0 ? value : undefined

export function createPromotionPolicy(
  overrides: Partial<Pick<PromotionPolicy, 'promoteAfter' | 'promoteCap'>> = {},
): PromotionPolicy {
  return {
    promoteAfter: overrides.promoteAfter ?? DEFAULT_PROMOTE_AFTER,
    promoteCap: overrides.promoteCap ?? DEFAULT_PROMOTE_CAP,
    promotedThisDispatch: 0,
  }
}

// The globals are benchmark-only switches, not public API. Read once per
// store by `<SignalProvider>`. The coarse-only switch keeps every hook in
// the coarse tier.
export function readPromotionPolicy(): PromotionPolicy {
  const globals = globalThis as PromotionGlobals
  return createPromotionPolicy({
    promoteAfter:
      globals.__REACT_REDUX_SIGNALS_COARSE_ONLY__ === true
        ? Infinity
        : nonNegative(globals.__REACT_REDUX_SIGNALS_PROMOTE_AFTER__),
    promoteCap: nonNegative(globals.__REACT_REDUX_SIGNALS_PROMOTE_CAP__),
  })
}
