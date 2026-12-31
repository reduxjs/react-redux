import { createSweeper } from '../../../../src/signals/sweeper'
import { scenarios } from './scenarios'
import { simulate } from './simulate'

/**
 * Scenario -> the limit of the sweeper's fixed delay that makes it break the
 * scenario's limits. These follow from the policy, not from mistakes in the
 * code: the policies that learn a delay per path only do better in these
 * simulations and cost bundle size. test/signals/perf/sweepPolicy.perf.ts
 * compares them.
 */
const knownShortfalls: Record<string, string> = {
  'high-rate feed':
    'never grows its delay, so collections that come back after 17-60 dispatches are re-registered every time',
  'flag-dependent selector':
    'never grows its delay, so paths that come back after 17-40 dispatches are re-registered every time',
}

describe('the sweeper against usage scenarios', () => {
  for (const scenario of scenarios) {
    const shortfall = knownShortfalls[scenario.name]
    const run = shortfall === undefined ? it : it.fails
    const title =
      shortfall === undefined
        ? scenario.name
        : `${scenario.name} (known limit: ${shortfall})`
    run(title, () => {
      const metrics = simulate(() => createSweeper(), scenario.trace)
      expect(scenario.check(metrics, scenario.trace)).toEqual([])
    })
  }
})
