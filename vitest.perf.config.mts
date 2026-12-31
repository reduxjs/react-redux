import { defineConfig } from 'vitest/config'

// Promotion-policy microbenchmarks and the sweep-policy comparison: `pnpm exec vitest --run -c vitest.perf.config.mts`.
// Production React and production library branches, no act().
export default defineConfig({
  oxc: { jsx: { runtime: 'automatic', development: false } },
  test: {
    environment: 'jsdom',
    include: ['test/signals/perf/**/*.perf.{ts,tsx}'],
    setupFiles: ['test/signals/perf/setup.ts'],
    env: { NODE_ENV: 'production' },
    testTimeout: 30 * 60 * 1000,
    fileParallelism: false,
    server: { deps: { inline: [/@reduxjs\/toolkit/] } },
  },
})
