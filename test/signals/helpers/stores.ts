import type { PayloadAction } from '@reduxjs/toolkit'
import { configureStore, createSlice } from '@reduxjs/toolkit'

export function createCounterSlice<Name extends string>(
  name: Name,
  initialValue = 0,
) {
  return createSlice({
    name,
    initialState: { value: initialValue },
    reducers: {
      increment(state) {
        state.value += 1
      },
      incrementBy(state, action: PayloadAction<number>) {
        state.value += action.payload
      },
    },
  })
}

export function makeCounterStore(initialValue = 0) {
  const counter = createCounterSlice('counter', initialValue)
  const store = configureStore({ reducer: { counter: counter.reducer } })
  return { store, ...counter.actions }
}
