import { defineConfig } from 'vitest/config'

const implEntries: Record<string, string> = {
  sliceTracked: 'test/entries/sliceTracked.ts',
}

const implEntry = implEntries[process.env.TEST_IMPL ?? '']

export default defineConfig({
  test: {
    environment: 'jsdom',
    setupFiles: ['test/setup.ts'],
    globals: true,
    alias: {
      // TEST_DIST runs the built package. TEST_IMPL=sliceTracked
      // presents `useSliceTrackedSelector` under the `useSelector` names, so
      // the stock spec files run against it.
      'react-redux': new URL(
        process.env.TEST_DIST
          ? 'node_modules/react-redux'
          : (implEntry ?? 'src/index.ts'),
        import.meta.url,
      ).pathname,
      // this mapping is disabled as we want `dist` imports in the tests only to be used for "type-only" imports which don't play a role for jest
      '@internal': new URL('src', import.meta.url).pathname,
    },
  },
})
