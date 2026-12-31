import { configureStore, createSlice, type PayloadAction } from '@reduxjs/toolkit'
export type Item = { id: number; text: string; done: boolean }
export type RootState = {
  counter: { value: number }
  items: { ids: number[]; entities: Record<number, Item> }
}
const preloaded = (): RootState => ({
  counter: { value: 41 },
  items: {
    ids: [1, 2, 3],
    entities: Object.fromEntries(
      [1, 2, 3].map((id) => [id, { id, text: 'item-' + id, done: false }]),
    ),
  },
})
const counter = createSlice({
  name: 'counter',
  initialState: { value: 0 },
  reducers: {
    inc: (s) => {
      s.value++
    },
  },
})
const items = createSlice({
  name: 'items',
  initialState: { ids: [], entities: {} } as RootState['items'],
  reducers: {
    toggle: (s, a: PayloadAction<number>) => {
      s.entities[a.payload].done = !s.entities[a.payload].done
    },
    add: (s, a: PayloadAction<number>) => {
      s.ids.push(a.payload)
      s.entities[a.payload] = { id: a.payload, text: 'item-' + a.payload, done: false }
    },
    remove: (s, a: PayloadAction<number>) => {
      s.ids = s.ids.filter((id) => id !== a.payload)
      delete s.entities[a.payload]
    },
  },
})
export const { inc } = counter.actions
export const { toggle, add, remove } = items.actions
export const makeStore = () =>
  configureStore({
    reducer: { counter: counter.reducer, items: items.reducer },
    preloadedState: preloaded(),
  })
