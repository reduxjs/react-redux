import { afterEach, beforeEach } from 'vitest'

/** True when the suite runs with `react-redux` aliased to the signal hooks. */
export const IS_SIGNALS = process.env.TEST_IMPL === 'signals'

/** Hook options that turn off the dev-mode selector stability check. */
export const noStabilityCheck = {
  devModeChecks: { stabilityCheck: 'never' as const },
}

const PROMOTE_AFTER = '__REACT_REDUX_SIGNALS_PROMOTE_AFTER__'

/**
 * Makes hooks promote to the deep tier on their first coarse hit, for tests
 * that check deep-tier behavior after a single dispatch. Call inside a
 * `describe` (or at file top level); the policy is read when a Provider
 * mounts, so it applies to every render in scope.
 */
export function promoteOnFirstHit(): void {
  const globals = globalThis as Record<string, unknown>
  let previous: unknown
  beforeEach(() => {
    previous = globals[PROMOTE_AFTER]
    globals[PROMOTE_AFTER] = 0
  })
  afterEach(() => {
    if (previous === undefined) delete globals[PROMOTE_AFTER]
    else globals[PROMOTE_AFTER] = previous
  })
}
