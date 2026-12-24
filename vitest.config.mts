import { configDefaults, defineConfig } from 'vitest/config'

// Which implementation the shared spec files run against. Each entry presents
// its implementation under the stock public names, so one spec file validates
// all of them without being copied.
const implEntries: Record<string, string> = {
  signals: 'test/entries/signals.ts',
  sliceTracked: 'test/entries/sliceTracked.ts',
}

const implEntry =
  implEntries[process.env.TEST_IMPL ?? ''] ?? 'test/entries/stock.ts'

export default defineConfig({
  test: {
    environment: 'jsdom',
    exclude: [...configDefaults.exclude, '.codenomad/**'],
    setupFiles: ['test/setup.ts'],
    globals: true,
    server: {
      deps: {
        // RTK's `query/react` entry imports `react-redux` at runtime.
        // Externalized deps are loaded by Node, which never applies the
        // alias below: the import fails (this repo IS react-redux, so it
        // isn't installed), and any copy Node did find would be a second
        // module instance with its own context, ignoring TEST_IMPL.
        // Inlining runs RTK through Vite so it shares the aliased instance
        // the tests use.
        inline: [/@reduxjs\/toolkit/],
      },
    },
    alias: {
      // TEST_DIST=1 runs the built package instead of a source entry.
      'react-redux': new URL(
        process.env.TEST_DIST ? 'node_modules/react-redux' : implEntry,
        import.meta.url,
      ).pathname,
      // this mapping is disabled as we want `dist` imports in the tests only to be used for "type-only" imports which don't play a role for jest
      '@internal': new URL('src', import.meta.url).pathname,
    },
  },
})
