/**
 * Test entry point that presents the stock implementation under its own
 * names. See `./signals.ts` for how the two are selected.
 *
 * Explicit local exports shadow `export *`, so the stock run uses the
 * stock hooks regardless of what `src/exports.ts` exports under these
 * names.
 */
export * from '../../src/index'

export { default as Provider } from '../../src/components/Provider'
export { useSelector, createSelectorHook } from '../../src/hooks/useSelector'
