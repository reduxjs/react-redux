/**
 * Test entry that presents `useSliceTrackedSelector` under the stock
 * `useSelector` names, so the stock spec files run against it unchanged.
 * `vitest.config.mts` picks this entry when `TEST_IMPL=sliceTracked`.
 * Explicit local exports shadow `export *`.
 */
export * from '../../src/index'

export {
  useSliceTrackedSelector as useSelector,
  createSliceTrackedSelectorHook as createSelectorHook,
} from '../../src/hooks/useSliceTrackedSelector'
