/**
 * Notification timing: updates that land between a dispatch, its
 * notification, a render, and the effect that subscribes. The value on
 * screen must match the store once everything has settled.
 */
import * as rtl from '@testing-library/react'
import * as React from 'react'
import { flushSync } from 'react-dom'
import type { StoreEnhancer } from 'redux'
import { createStore } from 'redux'
import { configureStore, createSlice, SHOULD_AUTOBATCH } from '@reduxjs/toolkit'
import { connect, Provider, useSelector } from 'react-redux'
import { promoteOnFirstHit } from '../helpers/env'

interface State {
  a: number
  b: number
  flag: boolean
}

type Patch = Partial<State>

const initialState: State = { a: 0, b: 0, flag: false }

const reducer = (
  state: State = initialState,
  action: { type: string; patch?: Patch },
): State => (action.type === 'patch' ? { ...state, ...action.patch } : state)

const patch = (values: Patch) => ({ type: 'patch', patch: values })

const selectA = (s: State) => s.a

function manualNotifications() {
  const listeners = new Set<() => void>()
  const enhancer: StoreEnhancer = (next) => (r, preloaded) => ({
    ...next(r, preloaded),
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  })
  const store = createStore(reducer, enhancer)
  const notify = () =>
    rtl.act(() => {
      ;[...listeners].forEach((listener) => listener())
    })
  return { store, notify }
}

function ShowA() {
  return <div data-testid="a">{useSelector(selectA)}</div>
}

const text = (id: string) => rtl.screen.getByTestId(id).textContent

afterEach(() => {
  rtl.cleanup()
})

describe.each([
  ['default promotion', false],
  ['promotion on the first hit', true],
])('a value rendered before its notification arrives, %s', (_label, eager) => {
  if (eager) promoteOnFirstHit()

  it('returns to the earlier value when the change is undone before the notification', () => {
    const { store, notify } = manualNotifications()
    const ui = (n: number) => (
      <Provider store={store}>
        <div title={String(n)}>
          <ShowA />
        </div>
      </Provider>
    )
    const { rerender } = rtl.render(ui(0))

    store.dispatch(patch({ a: 1 }))
    rerender(ui(1))
    expect(text('a')).toBe('1')

    store.dispatch(patch({ a: 0 }))
    notify()
    expect(text('a')).toBe('0')
  })

  it('returns to the earlier value after the component has already updated once', () => {
    const { store, notify } = manualNotifications()
    const ui = (n: number) => (
      <Provider store={store}>
        <div title={String(n)}>
          <ShowA />
        </div>
      </Provider>
    )
    const { rerender } = rtl.render(ui(0))
    for (const a of [5, 6, 7]) {
      store.dispatch(patch({ a }))
      notify()
    }
    expect(text('a')).toBe('7')

    store.dispatch(patch({ a: 8 }))
    rerender(ui(1))
    expect(text('a')).toBe('8')

    store.dispatch(patch({ a: 7 }))
    notify()
    expect(text('a')).toBe('7')
  })

  it('updates a component that mounted during the gap when the change is undone', () => {
    const { store, notify } = manualNotifications()
    const ui = (show: boolean) => (
      <Provider store={store}>
        <Other />
        {show && <ShowA />}
      </Provider>
    )
    const Other = () => <i>{useSelector((s: State) => s.b)}</i>
    const { rerender } = rtl.render(ui(false))

    store.dispatch(patch({ a: 1 }))
    rerender(ui(true))
    expect(text('a')).toBe('1')

    store.dispatch(patch({ a: 0 }))
    notify()
    expect(text('a')).toBe('0')
  })

  it('stays correct on later updates after the undone change', () => {
    const { store, notify } = manualNotifications()
    const ui = (n: number) => (
      <Provider store={store}>
        <div title={String(n)}>
          <ShowA />
        </div>
      </Provider>
    )
    const { rerender } = rtl.render(ui(0))
    store.dispatch(patch({ a: 1 }))
    rerender(ui(1))
    store.dispatch(patch({ a: 0 }))
    notify()

    store.dispatch(patch({ b: 1 }))
    notify()
    expect(text('a')).toBe('0')
  })

  it('follows a key first read during the gap when its change is undone and then repeated', () => {
    const { store, notify } = manualNotifications()
    const ShowKey = ({ k }: { k: 'a' | 'b' }) => (
      <div data-testid="key">{useSelector((s: State) => s[k])}</div>
    )
    const ui = (k: 'a' | 'b') => (
      <Provider store={store}>
        <ShowKey k={k} />
      </Provider>
    )
    const { rerender } = rtl.render(ui('b'))
    store.dispatch(patch({ b: 1 }))
    notify()

    store.dispatch(patch({ a: 1 }))
    rerender(ui('a'))
    expect(text('key')).toBe('1')
    store.dispatch(patch({ a: 0 }))
    notify()
    expect(text('key')).toBe('0')

    store.dispatch(patch({ a: 1 }))
    notify()
    expect(text('key')).toBe('1')
  })

  it('shows the restored value with the default RTK store and auto-batched actions', async () => {
    const slice = createSlice({
      name: 'loading',
      initialState: false,
      reducers: {
        set: {
          reducer: (_, action: { payload: boolean; type: string }) =>
            action.payload,
          prepare: (payload: boolean) => ({
            payload,
            meta: { [SHOULD_AUTOBATCH]: true },
          }),
        },
      },
    })
    const store = configureStore({ reducer: { loading: slice.reducer } })
    type RootState = ReturnType<typeof store.getState>
    function Status() {
      const loading = useSelector((s: RootState) => s.loading)
      return <div data-testid="status">{loading ? 'loading' : 'idle'}</div>
    }
    const ui = (n: number) => (
      <Provider store={store}>
        <div title={String(n)}>
          <Status />
        </div>
      </Provider>
    )
    const { rerender } = rtl.render(ui(0))

    store.dispatch(slice.actions.set(true))
    rerender(ui(1))
    expect(text('status')).toBe('loading')
    store.dispatch(slice.actions.set(false))

    await rtl.act(() => new Promise<void>((r) => setTimeout(r, 60)))
    expect(store.getState().loading).toBe(false)
    expect(text('status')).toBe('idle')
  })

  it('shows the restored value when an earlier store listener renders synchronously and dispatches', () => {
    const store = createStore(reducer)
    let rerenderParent = () => {}
    let undo = true
    store.subscribe(() => {
      if (store.getState().a === 1 && undo) {
        undo = false
        flushSync(rerenderParent)
        store.dispatch(patch({ a: 0 }))
      }
    })
    function Parent() {
      const [n, setN] = React.useState(0)
      rerenderParent = () => setN((v) => v + 1)
      return (
        <div title={String(n)}>
          <ShowA />
        </div>
      )
    }
    rtl.render(
      <Provider store={store}>
        <Parent />
      </Provider>,
    )
    rtl.act(() => {
      store.dispatch(patch({ a: 1 }))
    })
    expect(store.getState().a).toBe(0)
    expect(text('a')).toBe('0')
  })
})

describe('updates between render and subscribe', () => {
  it('shows a dispatch from a later sibling layout effect during mount', () => {
    const store = createStore(reducer)
    function Writer() {
      React.useLayoutEffect(() => {
        store.dispatch(patch({ a: 3 }))
      }, [])
      return null
    }
    rtl.render(
      <Provider store={store}>
        <ShowA />
        <Writer />
      </Provider>,
    )
    expect(text('a')).toBe('3')
  })

  it('shows a dispatch from an earlier sibling effect during mount', () => {
    const store = createStore(reducer)
    function Writer() {
      React.useEffect(() => {
        store.dispatch(patch({ a: 3 }))
      }, [])
      return null
    }
    rtl.render(
      <Provider store={store}>
        <Writer />
        <ShowA />
      </Provider>,
    )
    expect(text('a')).toBe('3')
  })

  it('follows keys that became relevant because of a dispatch before subscribing', () => {
    const store = createStore(reducer)
    const select = (s: State) => (s.flag ? s.b : s.a)
    const Conditional = () => <div data-testid="c">{useSelector(select)}</div>
    function Writer() {
      React.useLayoutEffect(() => {
        store.dispatch(patch({ flag: true, b: 10 }))
      }, [])
      return null
    }
    rtl.render(
      <Provider store={store}>
        <Conditional />
        <Writer />
      </Provider>,
    )
    expect(text('c')).toBe('10')
    rtl.act(() => {
      store.dispatch(patch({ b: 11 }))
    })
    expect(text('c')).toBe('11')
  })

  it('keeps existing components subscribed when another mounts and dispatches in its layout effect', () => {
    const store = createStore(reducer)
    function Late() {
      const b = useSelector((s: State) => s.b)
      React.useLayoutEffect(() => {
        store.dispatch(patch({ a: store.getState().a + 1 }))
      }, [])
      return <div data-testid="late">{b}</div>
    }
    const ui = (show: boolean) => (
      <Provider store={store}>
        <ShowA />
        {show && <Late />}
      </Provider>
    )
    const { rerender } = rtl.render(ui(false))
    rerender(ui(true))
    expect(text('a')).toBe('1')
    rtl.act(() => {
      store.dispatch(patch({ a: 5, b: 6 }))
    })
    expect(text('a')).toBe('5')
    expect(text('late')).toBe('6')
  })
})

describe('dispatching while subscribers are being notified', () => {
  it('delivers a nested dispatch that undoes the outer one', () => {
    const store = createStore(reducer)
    rtl.render(
      <Provider store={store}>
        <ShowA />
      </Provider>,
    )
    store.subscribe(() => {
      if (store.getState().a === 1) store.dispatch(patch({ a: 0 }))
    })
    rtl.act(() => {
      store.dispatch(patch({ a: 1 }))
    })
    expect(text('a')).toBe('0')
  })

  it('notifies a component when an earlier listener makes a no-op dispatch and mounts another component', () => {
    const store = createStore(reducer)
    let show: (v: boolean) => void = () => {}
    let mounted = false
    store.subscribe(() => {
      if (!mounted) {
        mounted = true
        store.dispatch({ type: 'noop' })
        flushSync(() => show(true))
      }
    })
    function Slot() {
      const [visible, setVisible] = React.useState(false)
      show = setVisible
      return visible ? <Extra /> : null
    }
    const Extra = () => (
      <div data-testid="extra">{useSelector((s: State) => s.a * 10)}</div>
    )
    rtl.render(
      <Provider store={store}>
        <ShowA />
        <Slot />
      </Provider>,
    )
    rtl.act(() => {
      store.dispatch(patch({ a: 1 }))
    })
    expect(text('a')).toBe('1')
    expect(text('extra')).toBe('10')
    rtl.act(() => {
      store.dispatch(patch({ a: 2 }))
    })
    expect(text('a')).toBe('2')
    expect(text('extra')).toBe('20')
  })

  it('applies two dispatches in one batch that each change half of a derived value', () => {
    const store = createStore(reducer)
    const select = (s: State) => s.flag && s.a === 1
    const Both = () => (
      <div data-testid="both">{String(useSelector(select))}</div>
    )
    rtl.render(
      <Provider store={store}>
        <Both />
      </Provider>,
    )
    rtl.act(() => {
      store.dispatch(patch({ a: 1 }))
      store.dispatch(patch({ flag: true }))
    })
    expect(text('both')).toBe('true')
    rtl.act(() => {
      store.dispatch(patch({ a: 2 }))
    })
    expect(text('both')).toBe('false')
  })
})

describe('children of a connected parent', () => {
  it('shows the current value when a child layout effect undoes the change that re-rendered it', () => {
    const store = createStore(reducer)
    const Child = ({ a }: { a: number }) => {
      React.useLayoutEffect(() => {
        if (a === 1) store.dispatch(patch({ a: 0 }))
      }, [a])
      return <ShowA />
    }
    const Parent = connect((s: State) => ({ a: s.a }))(Child)
    rtl.render(
      <Provider store={store}>
        <Parent />
      </Provider>,
    )
    rtl.act(() => {
      store.dispatch(patch({ a: 1 }))
    })
    expect(store.getState().a).toBe(0)
    expect(text('a')).toBe('0')
  })

  it('updates a nested hook for keys the connected parent does not read', () => {
    const store = createStore(reducer)
    const Child = () => (
      <div data-testid="b">{useSelector((s: State) => s.b)}</div>
    )
    const Parent = connect((s: State) => ({ a: s.a }))(Child)
    rtl.render(
      <Provider store={store}>
        <Parent />
      </Provider>,
    )
    rtl.act(() => {
      store.dispatch(patch({ a: 1 }))
    })
    rtl.act(() => {
      store.dispatch(patch({ b: 4 }))
    })
    expect(text('b')).toBe('4')
  })
})
