import {
  shallowEqual,
  type TypedUseSelectorHook,
  useSelector,
} from 'react-redux'

type RootState = { plans: Record<string, { key: string }> }
const useAppSelector: TypedUseSelectorHook<RootState> = useSelector

const result = useAppSelector((s) => ({ plans: s.plans }), shallowEqual)
// @ts-expect-error
const probe: number = result

const useAppSelector2 = useSelector.withTypes<RootState>()
const result2 = useAppSelector2((s) => ({ plans: s.plans }), shallowEqual)
// @ts-expect-error
const probe2: number = result2

const result3 = useSelector(
  (s: RootState) => ({ plans: s.plans }),
  shallowEqual,
)
// @ts-expect-error
const probe3: number = result3

void probe
void probe2
void probe3
