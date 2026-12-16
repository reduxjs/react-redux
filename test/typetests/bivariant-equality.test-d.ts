import {
  shallowEqual,
  type TypedUseSelectorHook,
  useSelector,
} from 'react-redux'

type RootState = { plans: Record<string, { key: string }> }
type Selected = { plans: Record<string, { key: string }> }
type IsAny<T> = 0 extends 1 & T ? true : false
type NotAny<T> = IsAny<T> extends true ? never : T

const useAppSelector: TypedUseSelectorHook<RootState> = useSelector
const result = useAppSelector((s) => ({ plans: s.plans }), shallowEqual)
const checkedResult: NotAny<typeof result> = result
expectTypeOf(checkedResult).toEqualTypeOf<Selected>()

const useAppSelector2 = useSelector.withTypes<RootState>()
const result2 = useAppSelector2((s) => ({ plans: s.plans }), shallowEqual)
const checkedResult2: NotAny<typeof result2> = result2
expectTypeOf(checkedResult2).toEqualTypeOf<Selected>()

const result3 = useSelector(
  (s: RootState) => ({ plans: s.plans }),
  shallowEqual,
)
const checkedResult3: NotAny<typeof result3> = result3
expectTypeOf(checkedResult3).toEqualTypeOf<Selected>()
