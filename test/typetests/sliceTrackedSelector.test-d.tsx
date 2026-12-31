import { createContext } from 'react'
import type {
  ReactReduxContextValue,
  TypedUseSelectorHook,
  UseSelector,
} from 'react-redux'
import {
  unstable_createSliceTrackedSelectorHook as createSliceTrackedSelectorHook,
  shallowEqual,
  unstable_useSliceTrackedSelector as useSliceTrackedSelector,
  useSelector,
} from 'react-redux'
import type { RootState } from './counterApp'

describe('type tests', () => {
  test('has the same type as useSelector', () => {
    expectTypeOf(useSliceTrackedSelector).toEqualTypeOf(useSelector)
  })

  test('pre-typed hooks setup', () => {
    const useAppSelector: TypedUseSelectorHook<RootState> =
      useSliceTrackedSelector

    expectTypeOf(useAppSelector).toBeCallableWith((state) => state.counter)
  })

  test('pre-typed hooks setup using `.withTypes()`', () => {
    const useAppSelector = useSliceTrackedSelector.withTypes<RootState>()

    expectTypeOf(useAppSelector).toBeCallableWith((state) => state.counter)

    expectTypeOf(useAppSelector).toEqualTypeOf(
      useSelector.withTypes<RootState>(),
    )
  })

  test('infers from arguments', () => {
    interface TestState {
      stateProp: string
    }

    const selected1 = useSliceTrackedSelector(
      (state: TestState) => state.stateProp,
      shallowEqual,
    )

    expectTypeOf(selected1).toBeString()

    const selected2 = useSliceTrackedSelector(
      (state: TestState) => state.stateProp,
      { equalityFn: shallowEqual, devModeChecks: { stabilityCheck: 'never' } },
    )

    expectTypeOf(selected2).toBeString()

    const useAppSelector = useSliceTrackedSelector.withTypes<TestState>()

    expectTypeOf(
      useAppSelector((state) => state.stateProp, shallowEqual),
    ).toBeString()
  })

  test('createSliceTrackedSelectorHook', () => {
    interface ContextState {
      property: string
    }
    interface ContextAction {
      type: 'TEST_ACTION'
    }

    const Context = createContext<ReactReduxContextValue<
      ContextState,
      ContextAction
    > | null>(null)

    expectTypeOf(createSliceTrackedSelectorHook()).toEqualTypeOf<UseSelector>()

    expectTypeOf(
      createSliceTrackedSelectorHook(Context),
    ).toEqualTypeOf<UseSelector>()
  })
})
