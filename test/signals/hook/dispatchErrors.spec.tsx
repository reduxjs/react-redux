/**
 * Errors thrown by a user's equality function or selector while the store
 * is dispatching. As in stock `useSelector`, the error belongs to the
 * component that owns the hook: it surfaces during render, and the dispatch
 * and every other subscriber carry on.
 */
import * as rtl from '@testing-library/react'
import * as React from 'react'
import { legacy_createStore as createStore } from 'redux'
import { Provider, useSelector } from '../../../src/index'
import {
  unstable_SignalProvider as SignalProvider,
  unstable_useSignalSelector as useSignalSelector,
} from '../../../src/signals/index'
import { ErrorBoundary } from '../helpers/react'

const AFTER = '__REACT_REDUX_SIGNALS_PROMOTE_AFTER__'
const globals = globalThis as Record<string, unknown>

type Todo = { id: string; text: string }
type State = { todos: Record<string, Todo>; other: number }

const initialState: State = { todos: { a: { id: 'a', text: 'x' } }, other: 0 }
const reducer = (state: State = initialState, action: { type: string }) => {
  switch (action.type) {
    case 'touch':
      return {
        ...state,
        todos: { a: { ...state.todos.a, text: state.todos.a.text + '!' } },
      }
    case 'removeAndBump':
      return { todos: {} as Record<string, Todo>, other: state.other + 1 }
    default:
      return state
  }
}

const selectTodo = (s: State) => s.todos.a
const selectTodoCopy = (s: State) => ({ id: s.todos.a?.id })
// Throws once the entity is gone.
const sameId = (x: Todo, y: Todo) => x.id === y.id
const sameDefinedId = (x: { id?: string }, y: { id?: string }) =>
  x.id!.length === y.id!.length

let previous: unknown
let consoleError: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  previous = globals[AFTER]
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  if (previous === undefined) delete globals[AFTER]
  else globals[AFTER] = previous
  consoleError.mockRestore()
  rtl.cleanup()
})

function setup(useTodo: () => unknown, signals = true) {
  const store = createStore(reducer)
  const Wrapper = (signals ? SignalProvider : Provider) as typeof Provider
  const useOther = signals ? useSignalSelector : useSelector
  function Todo() {
    useTodo()
    return <div data-testid="todo">ok</div>
  }
  function Other() {
    return <div data-testid="other">{useOther((s: State) => s.other)}</div>
  }
  function Nested() {
    return <div data-testid="nested">{useSelector((s: State) => s.other)}</div>
  }
  const view = rtl.render(
    <Wrapper store={store}>
      <ErrorBoundary>
        <Todo />
      </ErrorBoundary>
      <Other />
      <Nested />
    </Wrapper>,
  )
  const dispatch = (type: string) =>
    rtl.act(() => {
      store.dispatch({ type })
    })
  return { store, view, dispatch }
}

function expectErrorIsolated({
  store,
  view,
  dispatch,
}: ReturnType<typeof setup>) {
  const listener = vi.fn()
  store.subscribe(listener)
  expect(() => dispatch('removeAndBump')).not.toThrow()
  expect(listener).toHaveBeenCalledTimes(1)
  expect(view.getByTestId('other').textContent).toBe('1')
  expect(view.getByTestId('nested').textContent).toBe('1')
  expect(view.queryByTestId('boundary')).not.toBeNull()
}

describe('an equality function that throws during a dispatch', () => {
  it('stock useSelector surfaces it in render', () => {
    expectErrorIsolated(setup(() => useSelector(selectTodo, sameId), false))
  })

  it.each([
    ['coarse', Infinity],
    ['deep', 0],
  ])('%s tier, selector returning a state object', (_, promoteAfter) => {
    globals[AFTER] = promoteAfter
    const app = setup(() => useSignalSelector(selectTodo, sameId))
    app.dispatch('touch')
    app.dispatch('touch')
    expectErrorIsolated(app)
  })

  it.each([
    ['coarse', Infinity],
    ['deep', 0],
  ])('%s tier, selector returning a new object', (_, promoteAfter) => {
    globals[AFTER] = promoteAfter
    const app = setup(() => useSignalSelector(selectTodoCopy, sameDefinedId))
    app.dispatch('touch')
    app.dispatch('touch')
    expectErrorIsolated(app)
  })

  it('on the dispatch that promotes the hook', () => {
    globals[AFTER] = 0
    expectErrorIsolated(setup(() => useSignalSelector(selectTodo, sameId)))
  })

  it('is not lost when a second dispatch lands before React renders', () => {
    globals[AFTER] = 0
    // The second dispatch re-runs the selector, which returns the same value.
    const select = (s: State) => (s.other >= 0 ? s.todos.a : undefined)
    const sameLength = (x?: Todo, y?: Todo) => x!.id.length === y!.id.length
    const app = setup(() => useSignalSelector(select, sameLength))
    app.dispatch('touch')
    app.dispatch('touch')
    rtl.act(() => {
      app.store.dispatch({ type: 'removeAndBump' })
      app.store.dispatch({ type: 'removeAndBump' })
    })
    expect(app.view.queryByTestId('boundary')).not.toBeNull()
    expect(app.view.getByTestId('nested').textContent).toBe('2')
  })
})

it.each([
  ['coarse', Infinity],
  ['deep', 0],
])(
  'a module-level selector that throws in the %s tier surfaces in render',
  (_, promoteAfter) => {
    globals[AFTER] = promoteAfter
    const selectText = (s: State) => s.todos.a.text.length > 0
    const app = setup(() => useSignalSelector(selectText))
    app.dispatch('touch')
    app.dispatch('touch')
    expectErrorIsolated(app)
  },
)

it('nested subscribers are notified when the state diff throws', () => {
  globals[AFTER] = 0
  type S = { a: { value: number }; other: number }
  const store = createStore(
    (state: S = { a: { value: 0 }, other: 0 }, action: { type: string }): S => {
      if (action.type === 'touch') return { ...state, a: { ...state.a } }
      if (action.type !== 'poison') return state
      const a = {
        get value(): number {
          throw new Error('unreadable')
        },
      }
      return { a, other: state.other + 1 }
    },
  )
  function Value() {
    return <div>{useSignalSelector((s: S) => s.a.value)}</div>
  }
  function Nested() {
    return <div data-testid="nested">{useSelector((s: S) => s.other)}</div>
  }
  const view = rtl.render(
    <SignalProvider store={store}>
      <ErrorBoundary>
        <Value />
      </ErrorBoundary>
      <Nested />
    </SignalProvider>,
  )
  rtl.act(() => {
    store.dispatch({ type: 'touch' })
  })
  let thrown: unknown
  rtl.act(() => {
    try {
      store.dispatch({ type: 'poison' })
    } catch (e) {
      thrown = e
    }
  })
  expect((thrown as Error).message).toBe('unreadable')
  expect(view.getByTestId('nested').textContent).toBe('1')
})
