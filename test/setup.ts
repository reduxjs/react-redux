import '@testing-library/jest-dom/vitest'

// Benchmark-only promotion switches, settable from the environment so the
// differential fuzzers can cover each mode: SIGNALS_COARSE_ONLY=1 keeps
// every hook coarse, SIGNALS_PROMOTE_AFTER sets the hit-count promotion
// policy.
const globals = globalThis as Record<string, unknown>
if (process.env.SIGNALS_COARSE_ONLY === '1') {
  globals.__REACT_REDUX_SIGNALS_COARSE_ONLY__ = true
}
if (process.env.SIGNALS_PROMOTE_AFTER !== undefined) {
  globals.__REACT_REDUX_SIGNALS_PROMOTE_AFTER__ = Number(
    process.env.SIGNALS_PROMOTE_AFTER,
  )
}
