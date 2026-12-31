import { JSDOM } from 'jsdom'
import type { Root } from 'react-dom/client'
import { createStore } from 'redux'
import { createSelector } from 'reselect'

/**
 * One measurement in its own process: an app with ten uneven slices, where 20
 * subscribers read `form`, 60% read `entities` and the rest read seven other
 * slices. Every dispatch re-renders exactly one row.
 *
 * Arguments: hook, subscriber count, slice to update, selector kind.
 */
interface Entity {
  id: number
  value: number
}
interface State {
  form: { fields: number[] }
  entities: { byId: Entity[] }
  [slice: `other${number}`]: { items: number[] }
}

const [hookName, nArg, update, kind] = process.argv.slice(2)
const n = Number(nArg)
const FIELDS = 20
const OTHERS = 8
const entityCount = Math.floor(n * 0.6)

const dom = new JSDOM('<!doctype html><body></body>')
Object.assign(globalThis, { window: dom.window, document: dom.window.document })
const React = await import('react')
const { flushSync } = await import('react-dom')
const { createRoot } = await import('react-dom/client')
const {
  Provider,
  useSelector,
  unstable_useSliceTrackedSelector: useSliceTrackedSelector,
} = await import('../../src/index')

const useAppSelector = (
  hookName === 'tracked' ? useSliceTrackedSelector : useSelector
).withTypes<State>()

const initial: State = {
  form: { fields: Array.from({ length: FIELDS }, () => 0) },
  entities: {
    byId: Array.from({ length: entityCount }, (_, id) => ({ id, value: 0 })),
  },
}
for (let i = 0; i < OTHERS; i++) {
  initial[`other${i}`] = { items: Array.from({ length: 50 }, (_, j) => j) }
}

const store = createStore(
  (state: State = initial, action: { type: string; next?: State }) =>
    action.next ?? state,
)

const selectDoubled = createSelector(
  (state: State) => state.entities.byId,
  (byId) => byId.map((entity) => entity.value * 2),
)

const makeEntitySelector = (id: number): ((state: State) => number) => {
  switch (kind) {
    case 'lookup':
      return (state) => state.entities.byId[id].value
    case 'memoPerRow':
      return createSelector(
        (state: State) => state.entities.byId[id],
        (entity) => entity.value * 2,
      )
    case 'memoShared':
      return (state) => selectDoubled(state)[id]
    case 'work':
      return (state) => {
        const { byId } = state.entities
        let matches = 0
        for (let i = 0; i < 200; i++) if (byId[i].id % 7 === id % 7) matches++
        return byId[id].value + matches
      }
    default:
      throw new Error(`Unknown selector kind ${kind}`)
  }
}

const makeSelector = (i: number): ((state: State) => number) => {
  if (i < FIELDS) return (state) => state.form.fields[i]
  if (i < FIELDS + entityCount) return makeEntitySelector(i - FIELDS)
  return (state) => state[`other${i % OTHERS}`].items[i % 50]
}

let renders = 0
const Row = ({ selector }: { selector: (state: State) => number }) => {
  renders++
  return <li>{useAppSelector(selector)}</li>
}

const container = document.createElement('ul')
document.body.appendChild(container)
const root: Root = createRoot(container)
const rows = Array.from({ length: n }, (_, i) => (
  <Row key={i} selector={makeSelector(i)} />
))
flushSync(() => root.render(<Provider store={store}>{rows}</Provider>))

let step = 0
const dispatchOne = () => {
  const state = store.getState()
  const i = step++
  let next: State
  if (update === 'form') {
    const fields = state.form.fields.slice()
    fields[i % FIELDS]++
    next = { ...state, form: { fields } }
  } else {
    const byId = state.entities.byId.slice()
    const id = i % entityCount
    byId[id] = { id, value: byId[id].value + 1 }
    next = { ...state, entities: { byId } }
  }
  flushSync(() => store.dispatch({ type: 'set', next }))
}

renders = 0
for (let i = 0; i < 50; i++) dispatchOne()
if (renders !== 50) throw new Error(`${renders} renders, expected 50`)

const warmEnd = performance.now() + 500
while (performance.now() < warmEnd) dispatchOne()
const start = performance.now()
let count = 0
while (performance.now() - start < 700) {
  dispatchOne()
  count++
}
console.log(((performance.now() - start) * 1000) / count)
