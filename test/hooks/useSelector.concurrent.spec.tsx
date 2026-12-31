import * as rtl from '@testing-library/react'
import React, {
  StrictMode,
  Suspense,
  startTransition,
  useLayoutEffect,
  useState,
} from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import type { EqualityFn } from 'react-redux'
import { Provider, shallowEqual, useSelector } from 'react-redux'
import type { Store } from 'redux'
import { createStore } from 'redux'

type State = { a: string; b: string; count: number }
type IncAction =
  | { type: 'inc' }
  | { type: 'noop' }
  | { type: 'setB'; b: string }

const makeStore = (): Store<State, IncAction> =>
  createStore(
    (state: State = { a: 'A', b: 'B', count: 0 }, action: IncAction) =>
      action.type === 'inc'
        ? { ...state, count: state.count + 1 }
        : action.type === 'setB'
          ? { ...state, b: action.b }
          : state,
  )

const selectA = (s: State) => s.a
const selectB = (s: State) => s.b
const fieldSelectors = { a: selectA, b: selectB }

const never = new Promise<never>(() => {})

describe('React', () => {
  describe('hooks', () => {
    describe('useSelector with concurrent rendering', () => {
      let store: Store<State, IncAction>

      beforeEach(() => {
        store = makeStore()
      })

      it('does not keep the selection from a transition render that React discarded', async () => {
        const committed: string[] = []
        let fieldRenders = 0
        let setField: (f: 'a' | 'b') => void = () => {}
        let setSuspend: (s: boolean) => void = () => {}
        let rerender: () => void = () => {}

        function Field({ field }: { field: 'a' | 'b' }) {
          fieldRenders++
          const value = useSelector(fieldSelectors[field])
          useLayoutEffect(() => {
            committed.push(value)
          })
          return <div>{value}</div>
        }

        function Suspender({ suspend }: { suspend: boolean }) {
          if (suspend) throw never
          return null
        }

        function App() {
          const [field, _setField] = useState<'a' | 'b'>('a')
          const [suspend, _setSuspend] = useState(false)
          const [, setTick] = useState(0)
          setField = _setField
          setSuspend = _setSuspend
          rerender = () => setTick((t) => t + 1)
          return (
            <Suspense fallback="loading">
              <Field field={field} />
              <Suspender suspend={suspend} />
            </Suspense>
          )
        }

        const { container } = rtl.render(
          <Provider store={store}>
            <App />
          </Provider>,
        )
        expect(committed).toEqual(['A'])

        // The transition renders Field with selectB, then suspends. React keeps
        // showing the committed UI and throws the render away.
        await rtl.act(async () => {
          startTransition(() => {
            setField('b')
            setSuspend(true)
          })
        })
        expect(container.textContent).toBe('A')
        expect(committed).toEqual(['A'])

        // The committed Field still selects `a`, so a change to `b` must not
        // re-render it.
        const rendersBeforeDispatch = fieldRenders
        rtl.act(() => {
          store.dispatch({ type: 'setB', b: 'B2' })
        })
        expect(fieldRenders).toBe(rendersBeforeDispatch)
        expect(committed).toEqual(['A'])

        // An urgent update renders Field with selectA again and the same store
        // state. It must not reuse the selection from the discarded render.
        rtl.act(() => {
          rerender()
        })
        expect(container.textContent).toBe('A')
        expect(committed).toEqual(['A', 'A'])
      })

      it('does not expose a suspended selection when the current selection is frozen', async () => {
        let suspended = false
        let showB: () => void = () => {}
        let freeze: () => void = () => {}

        function Field() {
          const [field, setField] = useState<'a' | 'b'>('a')
          const [frozen, setFrozen] = useState(false)
          showB = () => setField('b')
          freeze = () => setFrozen(true)
          const selected = useSelector(
            fieldSelectors[field],
            frozen ? () => true : undefined,
          )
          if (field === 'b') {
            suspended = true
            throw never
          }
          return (
            <div>
              {field}:{selected}
            </div>
          )
        }

        const { container } = rtl.render(
          <Provider store={store}>
            <Suspense fallback="loading">
              <Field />
            </Suspense>
          </Provider>,
        )
        await rtl.act(async () => {
          startTransition(showB)
        })
        expect(suspended).toBe(true)
        expect(container.textContent).toBe('a:A')

        // An urgent update freezes the visible field. The last committed
        // selection is A, even though the transition has evaluated B.
        rtl.act(freeze)
        expect(container.textContent).toBe('a:A')
      })

      it('does not show different store states in siblings when the store changes during a time-sliced transition', async () => {
        const CHILDREN = 12
        const values: number[] = Array.from({ length: CHILDREN }, () => -1)
        const commits: number[][] = []
        const renderedValues = new Set<number>()
        let dispatchScheduled = false

        function Slow({ i }: { i: number }) {
          const count = useSelector((s: State) => s.count)
          renderedValues.add(count)
          if (i === 0 && !dispatchScheduled) {
            dispatchScheduled = true
            // Runs when React yields to the event loop after its first slice.
            setTimeout(() => store.dispatch({ type: 'inc' }), 0)
          }
          const start = performance.now()
          while (performance.now() - start < 3) {
            // Keep each child slow enough that React yields between siblings.
          }
          useLayoutEffect(() => {
            values[i] = count
          })
          return <div>{count}</div>
        }

        function List() {
          useLayoutEffect(() => {
            commits.push([...values])
          })
          const out: React.ReactNode[] = []
          for (let i = 0; i < CHILDREN; i++) out.push(<Slow key={i} i={i} />)
          return <>{out}</>
        }

        let show: () => void = () => {}
        function App() {
          const [visible, setVisible] = useState(false)
          show = () => setVisible(true)
          return visible ? <List /> : null
        }

        const g = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
        const previousActEnvironment = g.IS_REACT_ACT_ENVIRONMENT
        g.IS_REACT_ACT_ENVIRONMENT = false
        const container = document.createElement('div')
        document.body.appendChild(container)
        const root = createRoot(container)
        try {
          flushSync(() => {
            root.render(
              <Provider store={store}>
                <App />
              </Provider>,
            )
          })
          startTransition(() => show())
          const deadline = Date.now() + 5000
          while (
            (commits.length === 0 || store.getState().count === 0) &&
            Date.now() < deadline
          ) {
            await new Promise((resolve) => setTimeout(resolve, 10))
          }
          await new Promise((resolve) => setTimeout(resolve, 50))
        } finally {
          root.unmount()
          container.remove()
          g.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment
        }

        // The store changed while the list was rendering, so the render saw
        // both states. Otherwise this test checked nothing.
        expect(renderedValues).toEqual(new Set([0, 1]))
        expect(commits.length).toBeGreaterThan(0)
        for (const commit of commits) {
          expect(new Set(commit).size).toBe(1)
        }
        expect(commits[commits.length - 1][0]).toBe(1)
      })

      it('uses a new selector passed with the same store state', () => {
        const rendered: string[] = []
        let setField: (f: 'a' | 'b') => void = () => {}

        function Field() {
          const [field, _setField] = useState<'a' | 'b'>('a')
          setField = _setField
          const value = useSelector(fieldSelectors[field])
          rendered.push(value)
          return <div>{value}</div>
        }

        rtl.render(
          <Provider store={store}>
            <Field />
          </Provider>,
        )
        rtl.act(() => {
          setField('b')
        })
        expect(rendered[rendered.length - 1]).toBe('B')
        rtl.act(() => {
          setField('a')
        })
        expect(rendered[rendered.length - 1]).toBe('A')
      })

      it('uses a new equality function passed with the same store state', () => {
        const rendered: number[] = []
        const alwaysEqual: EqualityFn<number> = () => true
        const refEqual: EqualityFn<number> = (a, b) => a === b
        let setEquality: (eq: EqualityFn<number>) => void = () => {}

        const selectCount = (s: State) => s.count
        function Count() {
          const [equalityFn, _setEquality] = useState(() => alwaysEqual)
          setEquality = (eq) => _setEquality(() => eq)
          const value = useSelector(selectCount, equalityFn)
          rendered.push(value)
          return <div>{value}</div>
        }

        rtl.render(
          <Provider store={store}>
            <Count />
          </Provider>,
        )
        rtl.act(() => {
          store.dispatch({ type: 'inc' })
        })
        // alwaysEqual hides the change, so no re-render.
        expect(rendered).toEqual([0])

        rtl.act(() => {
          setEquality(refEqual)
        })
        expect(rendered[rendered.length - 1]).toBe(1)

        rtl.act(() => {
          store.dispatch({ type: 'inc' })
        })
        expect(rendered[rendered.length - 1]).toBe(2)
      })

      it('keeps the same selected reference across StrictMode double renders, parent re-renders and unrelated dispatches', () => {
        const committed: { a: string }[] = []
        let renders = 0
        let rerender: () => void = () => {}

        function Obj() {
          renders++
          const obj = useSelector((s: State) => ({ a: s.a }), shallowEqual)
          useLayoutEffect(() => {
            committed.push(obj)
          })
          return <div>{obj.a}</div>
        }

        function App() {
          const [, setTick] = useState(0)
          rerender = () => setTick((t) => t + 1)
          return <Obj />
        }

        rtl.render(
          <StrictMode>
            <Provider store={store}>
              <App />
            </Provider>
          </StrictMode>,
        )
        rtl.act(() => {
          rerender()
        })
        const rendersBeforeDispatch = renders
        rtl.act(() => {
          store.dispatch({ type: 'inc' })
        })

        // The dispatch changed nothing Obj selects, so it does not re-render.
        expect(renders).toBe(rendersBeforeDispatch)
        expect(committed.length).toBeGreaterThanOrEqual(2)
        for (const obj of committed) {
          expect(obj).toBe(committed[0])
        }
      })
    })
  })
})
