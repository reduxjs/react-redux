/**
 * Reselect interop. Runs against both implementations via the
 * `react-redux` alias in vitest.config.mts.
 *
 * The interesting interaction is in signals mode. Reselect memoizes a
 * selector on its arguments (`argsMemoize`) before running any input
 * selector, and the signals implementation passes a tracking proxy as
 * the state argument. If two evaluations were handed the same proxy, the
 * second would be an args-cache hit that reads no state properties, and
 * the hook would record no dependencies. The implementation therefore
 * hands every evaluation a fresh root proxy, so the args layer always
 * misses, while child proxies stay cached by target identity so the
 * result layer still memoizes on unchanged inputs. The tests here pin
 * both halves: hooks keep updating, and result functions do not rerun
 * for unrelated changes.
 */
import {
  configureStore,
  createEntityAdapter,
  createSlice,
} from '@reduxjs/toolkit'
import { getProxyPath } from '@internal/signals/proxyIdentity'
import * as rtl from '@testing-library/react'
import React from 'react'
import { Provider, shallowEqual, useSelector } from 'react-redux'
import { createSelector, lruMemoize, weakMapMemoize } from 'reselect'
import { afterEach, describe, expect, it } from 'vitest'
import { IS_SIGNALS } from '../helpers/env'

interface Todo {
  id: number
  text: string
  completed: boolean
}

interface RootState {
  todos: Todo[]
  counter: { value: number }
  filter: { showCompleted: boolean }
}

const initialTodos: Todo[] = [
  { id: 1, text: 'write tests', completed: false },
  { id: 2, text: 'review code', completed: true },
]

const makeStore = () =>
  configureStore({
    reducer: {
      todos: (state: Todo[] = initialTodos, action: any) => {
        switch (action.type) {
          case 'toggle':
            return state.map((t) =>
              t.id === action.id ? { ...t, completed: !t.completed } : t,
            )
          case 'add':
            return [
              ...state,
              { id: action.id, text: action.text, completed: false },
            ]
          case 'editText':
            return state.map((t) =>
              t.id === action.id ? { ...t, text: action.text } : t,
            )
          default:
            return state
        }
      },
      counter: (state: { value: number } = { value: 0 }, action: any) =>
        action.type === 'increment' ? { value: state.value + 1 } : state,
      filter: (
        state: { showCompleted: boolean } = { showCompleted: true },
        action: any,
      ) =>
        action.type === 'setFilter' ? { showCompleted: action.payload } : state,
    },
  })

afterEach(() => {
  rtl.cleanup()
})

describe('createSelector with the default weakMapMemoize', () => {
  it('re-renders on relevant changes and skips irrelevant ones', () => {
    const store = makeStore()

    const selectCompletedCount = createSelector(
      [(s: RootState) => s.todos],
      (todos) => todos.filter((t) => t.completed).length,
    )

    let renderCount = 0
    function CompletedCount() {
      renderCount++
      const count = useSelector(selectCompletedCount)
      return <div data-testid="count">{count}</div>
    }

    const { getByTestId } = rtl.render(
      <Provider store={store}>
        <CompletedCount />
      </Provider>,
    )
    expect(getByTestId('count').textContent).toBe('1')
    expect(renderCount).toBe(1)

    // Irrelevant slice: no re-render.
    rtl.act(() => {
      store.dispatch({ type: 'increment' })
    })
    expect(renderCount).toBe(1)

    // Relevant slice: exactly one re-render with the new derived value.
    rtl.act(() => {
      store.dispatch({ type: 'toggle', id: 1 })
    })
    expect(getByTestId('count').textContent).toBe('2')
    expect(renderCount).toBe(2)
  })

  it('does not recompute the result function for unrelated dispatches', () => {
    const store = makeStore()

    let resultRuns = 0
    const selectTodoTexts = createSelector(
      [(s: RootState) => s.todos],
      (todos) => {
        resultRuns++
        return todos.map((t) => t.text)
      },
    )

    function Texts() {
      const texts = useSelector(selectTodoTexts)
      return <div data-testid="texts">{texts.join(',')}</div>
    }

    const { getByTestId } = rtl.render(
      <Provider store={store}>
        <Texts />
      </Provider>,
    )
    expect(getByTestId('texts').textContent).toBe('write tests,review code')

    const runsAfterMount = resultRuns
    expect(runsAfterMount).toBe(1)

    // The counter slice is not an input; the todos array reference is
    // unchanged, so the result function must not run again no matter
    // how many times the wrapper selector itself is evaluated.
    rtl.act(() => {
      store.dispatch({ type: 'increment' })
    })
    rtl.act(() => {
      store.dispatch({ type: 'increment' })
    })
    expect(resultRuns).toBe(runsAfterMount)

    rtl.act(() => {
      store.dispatch({ type: 'add', id: 3, text: 'ship it' })
    })
    expect(getByTestId('texts').textContent).toBe(
      'write tests,review code,ship it',
    )
    expect(resultRuns).toBe(runsAfterMount + 1)
  })

  it('keeps delivering updates after memoization cache hits', () => {
    // A memoization hit skips the selector body entirely — no state
    // properties are touched on that evaluation. If the implementation
    // rebuilt its dependency set from such a run, the hook would go
    // deaf. Force extra evaluations with unchanged state (parent
    // re-renders), then prove a relevant dispatch still lands.
    const store = makeStore()

    const selectFirstTodoText = createSelector(
      [(s: RootState) => s.todos],
      (todos) => todos[0].text,
    )

    function Text() {
      const text = useSelector(selectFirstTodoText)
      return <div data-testid="text">{text}</div>
    }

    function App({ tick }: { tick: number }) {
      return (
        <Provider store={store}>
          <div data-testid="tick">{tick}</div>
          <Text />
        </Provider>
      )
    }

    const { getByTestId, rerender } = rtl.render(<App tick={0} />)
    expect(getByTestId('text').textContent).toBe('write tests')

    // Same store state, new renders: every selector evaluation here is
    // a weakMapMemoize cache hit.
    rerender(<App tick={1} />)
    rerender(<App tick={2} />)
    expect(getByTestId('text').textContent).toBe('write tests')

    rtl.act(() => {
      store.dispatch({ type: 'toggle', id: 1 })
    })
    // toggle replaces the array and the todo object but keeps `text`;
    // the derived value is unchanged.
    expect(getByTestId('text').textContent).toBe('write tests')

    // A real change to the derived value must still come through — this
    // is the assertion that fails if cache-hit evaluations wiped the
    // hook's dependency tracking.
    rtl.act(() => {
      store.dispatch({ type: 'editText', id: 1, text: 'ship it' })
    })
    expect(getByTestId('text').textContent).toBe('ship it')
  })

  it('returns a stable derived object reference across components', () => {
    const store = makeStore()

    const selectVisibleTodos = createSelector(
      [(s: RootState) => s.todos, (s: RootState) => s.filter.showCompleted],
      (todos, showCompleted) =>
        showCompleted ? todos : todos.filter((t) => !t.completed),
    )

    const seenA: Todo[][] = []
    const seenB: Todo[][] = []

    function ListA() {
      seenA.push(useSelector(selectVisibleTodos))
      return null
    }
    function ListB() {
      seenB.push(useSelector(selectVisibleTodos))
      return null
    }

    rtl.render(
      <Provider store={store}>
        <ListA />
        <ListB />
      </Provider>,
    )

    // Both components got the same object from the shared memoized
    // selector, not two structurally-equal copies.
    expect(seenA.at(-1)).toBe(seenB.at(-1))

    rtl.act(() => {
      store.dispatch({ type: 'setFilter', payload: false })
    })
    expect(seenA.at(-1)).toEqual([initialTodos[0]])
    expect(seenA.at(-1)).toBe(seenB.at(-1))
  })

  it('re-renders exactly once when a derived object changes, with shared inputs', () => {
    const store = makeStore()

    const selectIncomplete = createSelector(
      [(s: RootState) => s.todos],
      (todos) => todos.filter((t) => !t.completed),
    )

    let renderCount = 0
    const results: Todo[][] = []
    function Incomplete() {
      renderCount++
      const todos = useSelector(selectIncomplete)
      results.push(todos)
      return <div data-testid="incomplete">{todos.length}</div>
    }

    const { getByTestId } = rtl.render(
      <Provider store={store}>
        <Incomplete />
      </Provider>,
    )
    expect(getByTestId('incomplete').textContent).toBe('1')
    expect(renderCount).toBe(1)

    rtl.act(() => {
      store.dispatch({ type: 'toggle', id: 2 })
    })
    expect(getByTestId('incomplete').textContent).toBe('2')
    expect(renderCount).toBe(2)
    expect(results.at(-1)).not.toBe(results[0])
  })
})

describe('createSelector with lruMemoize', () => {
  it('behaves the same as weakMapMemoize for a single subscriber', () => {
    const store = makeStore()

    let resultRuns = 0
    const selectCounterDouble = createSelector(
      [(s: RootState) => s.counter.value],
      (value) => {
        resultRuns++
        return value * 2
      },
      {
        memoize: lruMemoize,
        argsMemoize: lruMemoize,
        // Reselect's own dev-mode identity check calls the result
        // function one extra time on the first invocation; disable it
        // so the run counts below stay exact.
        devModeChecks: { identityFunctionCheck: 'never' },
      },
    )

    let renderCount = 0
    function Double() {
      renderCount++
      const doubled = useSelector(selectCounterDouble)
      return <div data-testid="double">{doubled}</div>
    }

    const { getByTestId } = rtl.render(
      <Provider store={store}>
        <Double />
      </Provider>,
    )
    expect(getByTestId('double').textContent).toBe('0')
    expect(resultRuns).toBe(1)

    rtl.act(() => {
      store.dispatch({ type: 'toggle', id: 1 })
    })
    expect(renderCount).toBe(1)
    expect(resultRuns).toBe(1)

    rtl.act(() => {
      store.dispatch({ type: 'increment' })
    })
    expect(getByTestId('double').textContent).toBe('2')
    expect(renderCount).toBe(2)
    expect(resultRuns).toBe(2)
  })
})

describe('layered memoized selectors', () => {
  it('a selector composed from other memoized selectors updates correctly', () => {
    const store = makeStore()

    const selectTodos = (s: RootState) => s.todos
    const selectCompleted = createSelector([selectTodos], (todos) =>
      todos.filter((t) => t.completed),
    )
    const selectCompletedCount = createSelector(
      [selectCompleted],
      (completed) => completed.length,
    )
    const selectSummary = createSelector(
      [selectTodos, selectCompletedCount],
      (all, completedCount) => `${completedCount}/${all.length}`,
    )

    let renderCount = 0
    function Summary() {
      renderCount++
      const summary = useSelector(selectSummary)
      return <div data-testid="summary">{summary}</div>
    }

    const { getByTestId } = rtl.render(
      <Provider store={store}>
        <Summary />
      </Provider>,
    )
    expect(getByTestId('summary').textContent).toBe('1/2')
    expect(renderCount).toBe(1)

    rtl.act(() => {
      store.dispatch({ type: 'increment' })
    })
    expect(renderCount).toBe(1)

    rtl.act(() => {
      store.dispatch({ type: 'toggle', id: 1 })
    })
    expect(getByTestId('summary').textContent).toBe('2/2')
    expect(renderCount).toBe(2)

    rtl.act(() => {
      store.dispatch({ type: 'add', id: 3, text: 'third' })
    })
    expect(getByTestId('summary').textContent).toBe('2/3')
    expect(renderCount).toBe(3)
  })

  it('an explicitly weakMapMemoize-configured selector works with per-item lookups', () => {
    const store = makeStore()

    const selectTodoById = createSelector(
      [(s: RootState) => s.todos, (_s: RootState, id: number) => id],
      (todos, id) => todos.find((t) => t.id === id),
      { memoize: weakMapMemoize, argsMemoize: weakMapMemoize },
    )

    function TodoText({ id }: { id: number }) {
      const todo = useSelector((s: RootState) => selectTodoById(s, id))
      return <div data-testid={`todo-${id}`}>{todo?.text}</div>
    }

    const { getByTestId } = rtl.render(
      <Provider store={store}>
        <TodoText id={1} />
        <TodoText id={2} />
      </Provider>,
    )
    expect(getByTestId('todo-1').textContent).toBe('write tests')
    expect(getByTestId('todo-2').textContent).toBe('review code')

    rtl.act(() => {
      store.dispatch({ type: 'toggle', id: 1 })
    })
    expect(getByTestId('todo-1').textContent).toBe('write tests')
    expect(getByTestId('todo-2').textContent).toBe('review code')
  })
})

describe('args-memoization cache hits', () => {
  // Reselect memoizes the whole selector on its arguments (argsMemoize)
  // before it even runs the input selectors. If two hook evaluations hand
  // it the same state argument, the second is an args-cache hit: no input
  // selector runs, no state property is read, and a tracking hook would
  // record nothing. Every test here dispatches several times so that a
  // hook that tracked correctly once and then went deaf still fails.
  const selectSummary = () =>
    createSelector([(s: RootState) => s.counter.value], (value) => ({
      doubled: value * 2,
    }))

  const incrementTimes = (store: ReturnType<typeof makeStore>, n: number) => {
    for (let i = 0; i < n; i++) {
      rtl.act(() => {
        store.dispatch({ type: 'increment' })
      })
    }
  }

  it('a selector shared by two components keeps updating both', () => {
    const store = makeStore()
    const selectDoubled = selectSummary()
    let rendersA = 0
    let rendersB = 0

    function A() {
      rendersA++
      return <div data-testid="a">{useSelector(selectDoubled).doubled}</div>
    }
    function B() {
      rendersB++
      return <div data-testid="b">{useSelector(selectDoubled).doubled}</div>
    }

    const { getByTestId } = rtl.render(
      <Provider store={store}>
        <A />
        <B />
      </Provider>,
    )

    for (const expected of ['2', '4', '6']) {
      incrementTimes(store, 1)
      expect(getByTestId('a').textContent).toBe(expected)
      expect(getByTestId('b').textContent).toBe(expected)
    }
    expect(rendersA).toBe(4)
    expect(rendersB).toBe(4)
  })

  it('a component mounted after the selector is already cached still updates', () => {
    const store = makeStore()
    const selectDoubled = selectSummary()

    function A() {
      return <div data-testid="a">{useSelector(selectDoubled).doubled}</div>
    }
    function B() {
      return <div data-testid="b">{useSelector(selectDoubled).doubled}</div>
    }
    function App({ showB }: { showB: boolean }) {
      return (
        <Provider store={store}>
          <A />
          {showB && <B />}
        </Provider>
      )
    }

    const { getByTestId, rerender } = rtl.render(<App showB={false} />)
    incrementTimes(store, 1)
    expect(getByTestId('a').textContent).toBe('2')

    // A has already evaluated selectDoubled against the current state.
    rerender(<App showB />)
    expect(getByTestId('b').textContent).toBe('2')

    for (const expected of ['4', '6', '8']) {
      incrementTimes(store, 1)
      expect(getByTestId('a').textContent).toBe(expected)
      expect(getByTestId('b').textContent).toBe(expected)
    }
  })

  it('an inline wrapper around a memoized selector keeps updating', () => {
    // The inline arrow is a new function every render, so after each
    // dispatch the hook re-evaluates against the SAME state a second time.
    const store = makeStore()
    const selectDoubled = selectSummary()

    function A() {
      const doubled = useSelector((s: RootState) => selectDoubled(s).doubled)
      return <div data-testid="a">{doubled}</div>
    }

    const { getByTestId } = rtl.render(
      <Provider store={store}>
        <A />
      </Provider>,
    )
    for (const expected of ['2', '4', '6']) {
      incrementTimes(store, 1)
      expect(getByTestId('a').textContent).toBe(expected)
    }
  })

  it('a parametrized (state, arg) memoized selector keeps updating', () => {
    const store = makeStore()
    let resultRuns = 0
    const selectScaled = createSelector(
      [
        (s: RootState) => s.counter.value,
        (_s: RootState, factor: number) => factor,
      ],
      (value, factor) => {
        resultRuns++
        return { scaled: value * factor }
      },
    )

    function Scaled({ factor }: { factor: number }) {
      const scaled = useSelector(
        (s: RootState) => selectScaled(s, factor).scaled,
      )
      return <div data-testid={`x${factor}`}>{scaled}</div>
    }

    const { getByTestId } = rtl.render(
      <Provider store={store}>
        <Scaled factor={2} />
        <Scaled factor={3} />
      </Provider>,
    )
    expect(getByTestId('x2').textContent).toBe('0')
    expect(getByTestId('x3').textContent).toBe('0')

    for (const value of [1, 2, 3]) {
      incrementTimes(store, 1)
      expect(getByTestId('x2').textContent).toBe(String(value * 2))
      expect(getByTestId('x3').textContent).toBe(String(value * 3))
    }
    // The result function is memoized on the input VALUES, so it runs
    // once per (value, factor) pair regardless of how many times the
    // wrapper selector was evaluated.
    expect(resultRuns).toBe(8)
  })

  it('nested memoized input selectors keep updating', () => {
    const store = makeStore()
    const selectIncompleteCount = createSelector(
      [(s: RootState) => s.todos],
      (todos) => todos.filter((t) => !t.completed).length,
    )
    const selectCounterValue = createSelector(
      [(s: RootState) => s.counter],
      (counter) => counter.value,
    )
    const selectReport = createSelector(
      [selectIncompleteCount, selectCounterValue],
      (incomplete, value) => ({
        label: `${incomplete} open / ${value} clicks`,
      }),
    )

    function Report() {
      return <div data-testid="report">{useSelector(selectReport).label}</div>
    }
    function Mirror() {
      return <div data-testid="mirror">{useSelector(selectReport).label}</div>
    }

    const { getByTestId } = rtl.render(
      <Provider store={store}>
        <Report />
        <Mirror />
      </Provider>,
    )
    expect(getByTestId('report').textContent).toBe('1 open / 0 clicks')

    incrementTimes(store, 2)
    expect(getByTestId('report').textContent).toBe('1 open / 2 clicks')
    expect(getByTestId('mirror').textContent).toBe('1 open / 2 clicks')

    rtl.act(() => {
      store.dispatch({ type: 'toggle', id: 2 })
    })
    expect(getByTestId('report').textContent).toBe('2 open / 2 clicks')
    expect(getByTestId('mirror').textContent).toBe('2 open / 2 clicks')

    incrementTimes(store, 1)
    expect(getByTestId('report').textContent).toBe('2 open / 3 clicks')
    expect(getByTestId('mirror').textContent).toBe('2 open / 3 clicks')
  })

  it('lruMemoize for both memoize and argsMemoize keeps updating', () => {
    const store = makeStore()
    const selectDoubled = createSelector(
      [(s: RootState) => s.counter.value],
      (value) => ({ doubled: value * 2 }),
      {
        memoize: lruMemoize,
        argsMemoize: lruMemoize,
        devModeChecks: { identityFunctionCheck: 'never' },
      },
    )

    function A() {
      const doubled = useSelector((s: RootState) => selectDoubled(s).doubled)
      return <div data-testid="a">{doubled}</div>
    }
    function B() {
      return <div data-testid="b">{useSelector(selectDoubled).doubled}</div>
    }

    const { getByTestId } = rtl.render(
      <Provider store={store}>
        <A />
        <B />
      </Provider>,
    )
    for (const expected of ['2', '4', '6']) {
      incrementTimes(store, 1)
      expect(getByTestId('a').textContent).toBe(expected)
      expect(getByTestId('b').textContent).toBe(expected)
    }
  })

  it.each([
    ['weakMapMemoize', 'lruMemoize', weakMapMemoize, lruMemoize],
    ['lruMemoize', 'weakMapMemoize', lruMemoize, weakMapMemoize],
  ] as const)(
    'memoize: %s with argsMemoize: %s keeps updating',
    (_m, _a, memoize, argsMemoize) => {
      const store = makeStore()
      let resultRuns = 0
      const selectDoubled = createSelector(
        [(s: RootState) => s.counter.value],
        (value) => {
          resultRuns++
          return { doubled: value * 2 }
        },
        {
          memoize,
          argsMemoize,
          devModeChecks: { identityFunctionCheck: 'never' },
        },
      )

      function A() {
        const doubled = useSelector((s: RootState) => selectDoubled(s).doubled)
        return <div data-testid="a">{doubled}</div>
      }
      function B() {
        return <div data-testid="b">{useSelector(selectDoubled).doubled}</div>
      }

      const { getByTestId } = rtl.render(
        <Provider store={store}>
          <A />
          <B />
        </Provider>,
      )
      for (const expected of ['2', '4', '6']) {
        incrementTimes(store, 1)
        expect(getByTestId('a').textContent).toBe(expected)
        expect(getByTestId('b').textContent).toBe(expected)
      }
      // The result layer keys on the input value, so it runs once per
      // distinct counter value no matter which args layer sits above it.
      expect(resultRuns).toBe(4)
    },
  )

  it('lruMemoize args with shallowEqual keeps updating, at the cost of coarse tracking', () => {
    // shallowEqual has to enumerate the root and read every top-level
    // slice to compare two state arguments, so the hook depends on all of
    // them. It re-evaluates on every dispatch but only re-renders when the
    // derived value changes.
    const store = makeStore()
    let resultRuns = 0
    const selectDoubled = createSelector(
      [(s: RootState) => s.counter.value],
      (value) => {
        resultRuns++
        return { doubled: value * 2 }
      },
      {
        memoize: lruMemoize,
        argsMemoize: lruMemoize,
        argsMemoizeOptions: { equalityCheck: shallowEqual },
        devModeChecks: { identityFunctionCheck: 'never' },
      },
    )

    let renders = 0
    function A() {
      renders++
      return <div data-testid="a">{useSelector(selectDoubled).doubled}</div>
    }

    const { getByTestId } = rtl.render(
      <Provider store={store}>
        <A />
      </Provider>,
    )
    expect(renders).toBe(1)

    for (const expected of ['2', '4', '6']) {
      incrementTimes(store, 1)
      expect(getByTestId('a').textContent).toBe(expected)
    }
    expect(renders).toBe(4)
    expect(resultRuns).toBe(4)

    rtl.act(() => {
      store.dispatch({ type: 'toggle', id: 1 })
    })
    expect(getByTestId('a').textContent).toBe('6')
    expect(renders).toBe(4)
    expect(resultRuns).toBe(4)
  })

  it('a selector memoized on a slice, not the root, stays correct and skips unrelated slices', () => {
    // Here the cache key is `s.todos`, which the hook reads before calling
    // the memoized helper, so that read is tracked even when the helper
    // itself short-circuits.
    const store = makeStore()
    let resultRuns = 0
    const selectTexts = createSelector([(todos: Todo[]) => todos], (todos) => {
      resultRuns++
      return todos.map((t) => t.text).join(',')
    })

    let renders = 0
    function Texts() {
      renders++
      const texts = useSelector((s: RootState) => selectTexts(s.todos))
      return <div data-testid="texts">{texts}</div>
    }

    const { getByTestId } = rtl.render(
      <Provider store={store}>
        <Texts />
      </Provider>,
    )
    expect(getByTestId('texts').textContent).toBe('write tests,review code')
    expect(renders).toBe(1)
    expect(resultRuns).toBe(1)

    incrementTimes(store, 2)
    expect(renders).toBe(1)
    expect(resultRuns).toBe(1)

    for (const [id, text] of [
      [1, 'ship it'],
      [2, 'merge it'],
    ] as const) {
      rtl.act(() => {
        store.dispatch({ type: 'editText', id, text })
      })
    }
    expect(getByTestId('texts').textContent).toBe('ship it,merge it')
    expect(renders).toBe(3)
    expect(resultRuns).toBe(3)
  })

  it('a selector memoized on a slice and shared by several components keeps updating all of them', () => {
    // The second component to evaluate gets a cache hit: its selector
    // run reads `s.todos` and nothing inside it.
    const store = makeStore()
    let resultRuns = 0
    const selectOpen = createSelector([(todos: Todo[]) => todos], (todos) => {
      resultRuns++
      return todos.filter((t) => !t.completed)
    })
    const renders = [0, 0, 0]

    function Open({ n }: { n: number }) {
      renders[n]++
      const open = useSelector((s: RootState) => selectOpen(s.todos))
      return (
        <div data-testid={`open-${n}`}>{open.map((t) => t.text).join(',')}</div>
      )
    }

    const { getByTestId } = rtl.render(
      <Provider store={store}>
        <Open n={0} />
        <Open n={1} />
        <Open n={2} />
      </Provider>,
    )
    const texts = () =>
      [0, 1, 2].map((n) => getByTestId(`open-${n}`).textContent)
    expect(texts()).toEqual(['write tests', 'write tests', 'write tests'])

    incrementTimes(store, 2)
    expect(renders).toEqual([1, 1, 1])

    rtl.act(() => {
      store.dispatch({ type: 'toggle', id: 2 })
    })
    expect(texts()).toEqual([
      'write tests,review code',
      'write tests,review code',
      'write tests,review code',
    ])
    rtl.act(() => {
      store.dispatch({ type: 'editText', id: 1, text: 'ship it' })
    })
    rtl.act(() => {
      store.dispatch({ type: 'add', id: 3, text: 'release' })
    })
    expect(texts()).toEqual([
      'ship it,review code,release',
      'ship it,review code,release',
      'ship it,review code,release',
    ])
    expect(renders).toEqual([4, 4, 4])
    expect(resultRuns).toBe(4)
  })

  it('a hand-written WeakMap memo keyed on a slice and shared by several components keeps updating all of them', () => {
    const store = makeStore()
    const cache = new WeakMap<Todo[], Todo[]>()
    const selectOpen = (s: RootState) => {
      let open = cache.get(s.todos)
      if (open === undefined) {
        open = s.todos.filter((t) => !t.completed)
        cache.set(s.todos, open)
      }
      return open
    }
    const seen: Todo[][][] = [[], []]

    function Open({ n }: { n: number }) {
      const open = useSelector(selectOpen)
      seen[n].push(open)
      return (
        <div data-testid={`open-${n}`}>{open.map((t) => t.text).join(',')}</div>
      )
    }

    const { getByTestId } = rtl.render(
      <Provider store={store}>
        <Open n={0} />
        <Open n={1} />
      </Provider>,
    )
    const texts = () => [0, 1].map((n) => getByTestId(`open-${n}`).textContent)
    expect(texts()).toEqual(['write tests', 'write tests'])

    incrementTimes(store, 2)
    expect(seen.map((s) => s.length)).toEqual([1, 1])

    for (const action of [
      { type: 'toggle', id: 2 },
      { type: 'editText', id: 1, text: 'ship it' },
      { type: 'toggle', id: 1 },
    ]) {
      rtl.act(() => {
        store.dispatch(action)
      })
    }
    expect(texts()).toEqual(['review code', 'review code'])
    expect(seen.map((s) => s.length)).toEqual([4, 4])

    // Components receive raw state objects, never tracking proxies.
    const raw = store.getState().todos[1]
    expect(seen[0].at(-1)![0]).toBe(raw)
    expect(seen[1].at(-1)![0]).toBe(raw)
    expect(getProxyPath(seen[0].at(-1)![0])).toBeUndefined()
  })

  it('calling the same memoized selector with raw state outside React does not break the hook', () => {
    const store = makeStore()
    const selectDoubled = selectSummary()

    function A() {
      return <div data-testid="a">{useSelector(selectDoubled).doubled}</div>
    }

    const { getByTestId } = rtl.render(
      <Provider store={store}>
        <A />
      </Provider>,
    )

    for (const expected of ['2', '4', '6']) {
      incrementTimes(store, 1)
      // A thunk or listener reading through the same selector with the
      // raw state populates a separate cache entry.
      expect(selectDoubled(store.getState()).doubled).toBe(Number(expected))
      expect(getByTestId('a').textContent).toBe(expected)
    }
  })
})

describe('entity adapter selectors feeding result functions', () => {
  // The derived-selectors benchmark shape: `selectAll` (ids.map(id =>
  // entities[id])) feeds result functions that filter the whole array.
  // In signals mode the arrays must reach the result function as raw
  // objects, or every element read becomes a proxy trap plus a signal
  // registration, per component, per dispatch.
  interface Post {
    id: number
    title: string
    score: number
  }
  interface Comment {
    id: number
    postId: number
  }

  const postsAdapter = createEntityAdapter<Post>()
  const commentsAdapter = createEntityAdapter<Comment>()

  const postsSlice = createSlice({
    name: 'posts',
    initialState: postsAdapter.getInitialState(undefined, [
      { id: 1, title: 'one', score: 10 },
      { id: 2, title: 'two', score: 20 },
      { id: 3, title: 'three', score: 30 },
    ]),
    reducers: { updateScore: postsAdapter.updateOne },
  })
  const commentsSlice = createSlice({
    name: 'comments',
    initialState: commentsAdapter.getInitialState(undefined, [
      { id: 1, postId: 1 },
      { id: 2, postId: 1 },
      { id: 3, postId: 2 },
    ]),
    reducers: { addComment: commentsAdapter.addOne },
  })

  const makeEntityStore = () =>
    configureStore({
      reducer: { posts: postsSlice.reducer, comments: commentsSlice.reducer },
    })
  type EntityState = ReturnType<ReturnType<typeof makeEntityStore>['getState']>

  const { selectById: selectPostById } = postsAdapter.getSelectors(
    (s: EntityState) => s.posts,
  )
  const { selectAll: selectAllComments } = commentsAdapter.getSelectors(
    (s: EntityState) => s.comments,
  )

  it('result functions receive raw arrays and every consumer keeps updating', () => {
    const store = makeEntityStore()
    let resultRuns = 0
    let sawProxy = false
    const selectPostWithComments = createSelector(
      [
        (s: EntityState, postId: number) => selectPostById(s, postId),
        selectAllComments,
      ],
      (post, comments) => {
        resultRuns++
        if (
          getProxyPath(comments) !== undefined ||
          comments.some((c) => getProxyPath(c) !== undefined)
        ) {
          sawProxy = true
        }
        return {
          ...post,
          commentCount: comments.filter((c) => c.postId === post.id).length,
        }
      },
    )

    const renders: Record<number, number> = { 1: 0, 2: 0, 3: 0 }
    function PostCard({ postId }: { postId: number }) {
      renders[postId]++
      const data = useSelector((s: EntityState) =>
        selectPostWithComments(s, postId),
      )
      return (
        <div data-testid={`post-${postId}`}>
          {data.title}:{data.score}:{data.commentCount}
        </div>
      )
    }

    const { getByTestId } = rtl.render(
      <Provider store={store}>
        <PostCard postId={1} />
        <PostCard postId={2} />
        <PostCard postId={3} />
      </Provider>,
    )
    expect(getByTestId('post-1').textContent).toBe('one:10:2')
    expect(getByTestId('post-2').textContent).toBe('two:20:1')
    expect(getByTestId('post-3').textContent).toBe('three:30:0')
    expect(sawProxy).toBe(false)
    expect(renders).toEqual({ 1: 1, 2: 1, 3: 1 })
    resultRuns = 0

    // Every post's result function depends on the comments array, so all
    // three recompute and, because each returns a fresh object, all three
    // re-render (same as stock).
    rtl.act(() => {
      store.dispatch(commentsSlice.actions.addComment({ id: 4, postId: 3 }))
    })
    expect(getByTestId('post-3').textContent).toBe('three:30:1')
    expect(resultRuns).toBe(3)
    expect(renders).toEqual({ 1: 2, 2: 2, 3: 2 })
    expect(sawProxy).toBe(false)
    resultRuns = 0

    // A score change replaces one post entity: one recompute, one render.
    rtl.act(() => {
      store.dispatch(
        postsSlice.actions.updateScore({ id: 2, changes: { score: 25 } }),
      )
    })
    expect(getByTestId('post-2').textContent).toBe('two:25:1')
    expect(resultRuns).toBe(1)
    expect(renders).toEqual({ 1: 2, 2: 3, 3: 2 })
    resultRuns = 0

    rtl.act(() => {
      store.dispatch(commentsSlice.actions.addComment({ id: 5, postId: 2 }))
    })
    expect(getByTestId('post-2').textContent).toBe('two:25:2')
    // Posts 1 and 3 saw one unchanged coarse hit (the score change), so this
    // dispatch promotes them. Before promoting, each runs once more against
    // the read-only inspectors that check for collection enumeration, then
    // once through the tracking proxies. Both miss the memo entry the coarse
    // re-run filled.
    expect(resultRuns).toBe(IS_SIGNALS ? 7 : 3)
    expect(renders).toEqual({ 1: 3, 2: 4, 3: 3 })
    expect(sawProxy).toBe(false)
  })

  it('a component that only gets selectAll cache hits keeps updating after the component that ran it unmounts', () => {
    // Only the first hook to evaluate after a change runs selectAll's body
    // and reads ids/entities; the others get the memoized array back and
    // depend on the `comments` object itself.
    const store = makeEntityStore()
    const selectCount = (s: EntityState) => selectAllComments(s).length
    const selectIds = (s: EntityState) =>
      selectAllComments(s)
        .map((c) => c.id)
        .join(',')

    function Count() {
      return <div data-testid="count">{useSelector(selectCount)}</div>
    }
    function Ids() {
      return <div data-testid="ids">{useSelector(selectIds)}</div>
    }
    function App({ showCount }: { showCount: boolean }) {
      return (
        <>
          {showCount && <Count />}
          <Ids />
        </>
      )
    }

    const { getByTestId, rerender } = rtl.render(
      <Provider store={store}>
        <App showCount />
      </Provider>,
    )
    rtl.act(() => {
      store.dispatch(commentsSlice.actions.addComment({ id: 4, postId: 3 }))
    })
    expect(getByTestId('count').textContent).toBe('4')
    expect(getByTestId('ids').textContent).toBe('1,2,3,4')

    rerender(
      <Provider store={store}>
        <App showCount={false} />
      </Provider>,
    )
    for (const id of [5, 6]) {
      rtl.act(() => {
        store.dispatch(commentsSlice.actions.addComment({ id, postId: 1 }))
      })
    }
    expect(getByTestId('ids').textContent).toBe('1,2,3,4,5,6')
  })
})
