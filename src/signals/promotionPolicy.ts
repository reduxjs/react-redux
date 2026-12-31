// When a coarse-tier hook builds its deep tier. A coarse hit re-runs the
// selector through a probe proxy; a hook promotes once it has seen
// `promoteAfter` hits that left its result unchanged. A ready hook whose
// selector enumerates a keyed collection stays coarse instead (see
// onCoarseHit in useSignalSelector). `promoteAfter: 0`, used by tests,
// promotes every hook on its first hit, including those. Promotions are not
// limited per dispatch: that would turn a one-time cost into one where every
// waiting hook re-runs its probe on each dispatch until its turn comes.
export interface PromotionPolicy {
  promoteAfter: number
}

export const DEFAULT_PROMOTE_AFTER = 1

interface PromotionGlobals {
  __REACT_REDUX_SIGNALS_COARSE_ONLY__?: unknown
  __REACT_REDUX_SIGNALS_PROMOTE_AFTER__?: unknown
}

const nonNegative = (value: unknown): number | undefined =>
  typeof value === 'number' && value >= 0 ? value : undefined

export function createPromotionPolicy(
  overrides: Partial<PromotionPolicy> = {},
): PromotionPolicy {
  return {
    promoteAfter: overrides.promoteAfter ?? DEFAULT_PROMOTE_AFTER,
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
  })
}
