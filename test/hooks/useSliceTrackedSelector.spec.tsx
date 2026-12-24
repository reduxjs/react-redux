import Provider from '@internal/components/Provider'
import { ReactReduxContext } from '@internal/components/Context'
import {
  createSliceTrackedSelectorHook,
  useSliceTrackedSelector,
} from '@internal/hooks/useSliceTrackedSelector'
import type { UseSelector } from '@internal/hooks/useSelector'
import { getRootKeyRegistry } from '@internal/utils/rootKeyRegistry'
import type { RootKeyTracker } from '@internal/utils/rootKeyTracker'
import { runTracked } from '@internal/utils/rootKeyTracker'
import type { Subscription } from '@internal/utils/Subscription'
import * as rtl from '@testing-library/react'
import type { ReactNode } from 'react'
import React, {
  Suspense,
  startTransition,
  useContext,
  useLayoutEffect,
  useState,
} from 'react'
import type { Store } from 'redux'
import { createStore } from 'redux'

type State = {
  a: number
  b: number
  flag: boolean
  c?: number
}

type SetAction = { type: 'set'; patch: Partial<State> }

const reducer = (
  state: State = { a: 0, b: 0, flag: false },
  action: SetAction | { type: string },
): State =>
  action.type === 'set' && 'patch' in action
    ? { ...state, ...action.patch }
    : state

describe('useSliceTrackedSelector', () => {
  let store: Store<State, SetAction | { type: string }>
  let subscription: Subscription | null
  const useAppSelector: UseSelector<State> =
    useSliceTrackedSelector.withTypes<State>()

  const set = (patch: Partial<State>) => {
    rtl.act(() => {
      store.dispatch({ type: 'set', patch })
    })
  }

  const CaptureSubscription = () => {
    subscription = useContext(ReactReduxContext)!.subscription
    return null
  }

  const renderWithStore = (children: ReactNode) =>
    rtl.render(
      <Provider
        store={store}
        stabilityCheck="never"
        identityFunctionCheck="never"
      >
        <CaptureSubscription />
        {children}
      </Provider>,
    )

  const trackRuns = <T,>(selector: (state: State) => T) => {
    const runs = { count: 0 }
    const tracked = (state: State) => {
      runs.count++
      return selector(state)
    }
    return { runs, tracked }
  }

  beforeEach(() => {
    store = createStore(reducer)
    subscription = null
  })

  it('does not rerun a selector when only an unread key changes', () => {
    const { runs, tracked } = trackRuns((s) => s.a)
    const Comp = () => <div>{useAppSelector(tracked)}</div>
    const { container } = renderWithStore(<Comp />)

    const before = runs.count
    set({ b: 1 })
    set({ flag: true })
    expect(runs.count).toBe(before)

    set({ a: 5 })
    expect(runs.count).toBeGreaterThan(before)
    expect(container.textContent).toBe('5')
  })

  it('notifies when a key that was missing on read appears', () => {
    const { runs, tracked } = trackRuns((s) => `${s.a}:${s.c ?? 'none'}`)
    const Comp = () => <div>{useAppSelector(tracked)}</div>
    const { container } = renderWithStore(<Comp />)
    expect(container.textContent).toBe('0:none')

    const before = runs.count
    set({ b: 1 })
    expect(runs.count).toBe(before)

    set({ c: 3 })
    expect(container.textContent).toBe('0:3')
  })

  describe('when a change is undone before its notification', () => {
    let notify: () => void

    beforeEach(() => {
      const listeners = new Set<() => void>()
      store = createStore(reducer)
      store.subscribe = (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      }
      notify = () => rtl.act(() => listeners.forEach((listener) => listener()))
    })

    const ShowA = () => <p>{useAppSelector((s) => s.a)}</p>
    const ShowB = () => <i>{useAppSelector((s) => s.b)}</i>
    const ui = (children: ReactNode) => (
      <Provider store={store}>{children}</Provider>
    )

    it('corrects a component that rendered the change', () => {
      const { container, rerender } = rtl.render(ui(<ShowA />))
      set({ a: 1 })
      rerender(ui(<ShowA />))
      expect(container.textContent).toBe('1')

      set({ a: 0 })
      notify()
      expect(container.textContent).toBe('0')
    })

    it('corrects a component that mounted with the change', () => {
      const { container, rerender } = rtl.render(ui(<ShowB />))
      set({ a: 1 })
      rerender(
        ui(
          <>
            <ShowB />
            <ShowA />
          </>,
        ),
      )
      expect(container.textContent).toBe('01')

      set({ a: 0 })
      notify()
      expect(container.textContent).toBe('00')
    })

    it('goes back to skipping unread keys after that notification', () => {
      const { runs, tracked } = trackRuns((s) => s.a)
      const Tracked = () => <p>{useAppSelector(tracked)}</p>
      const { rerender } = rtl.render(ui(<Tracked />))
      set({ a: 1 })
      rerender(ui(<Tracked />))
      set({ a: 0 })
      notify()

      const before = runs.count
      set({ b: 1 })
      notify()
      expect(runs.count).toBe(before)
    })
  })

  it('tracks keys read through `in` and property descriptors', () => {
    const { runs, tracked } = trackRuns(
      (s) => `${'c' in s}:${Object.getOwnPropertyDescriptor(s, 'a')?.value}`,
    )
    const Comp = () => <div>{useAppSelector(tracked)}</div>
    const { container } = renderWithStore(<Comp />)
    expect(container.textContent).toBe('false:0')

    const before = runs.count
    set({ b: 1 })
    expect(runs.count).toBe(before)

    set({ a: 2 })
    expect(container.textContent).toBe('false:2')
    set({ c: 1 })
    expect(container.textContent).toBe('true:2')
  })

  it('reruns selectors that enumerate the root or read no keys on every change', () => {
    const keysSel = trackRuns((s) => Object.keys(s).length)
    const spreadSel = trackRuns((s) => ({ ...s }).a)
    const constSel = trackRuns(() => 42)
    const Comp = () => {
      const keyCount = useAppSelector(keysSel.tracked)
      useAppSelector(spreadSel.tracked)
      useAppSelector(constSel.tracked)
      return <div>{keyCount}</div>
    }
    const { container } = renderWithStore(<Comp />)
    expect(container.textContent).toBe('3')

    const before = [keysSel, spreadSel, constSel].map((s) => s.runs.count)
    set({ b: 1 })
    const after = [keysSel, spreadSel, constSel].map((s) => s.runs.count)
    after.forEach((count, i) => expect(count).toBeGreaterThan(before[i]))

    set({ c: 1 })
    expect(container.textContent).toBe('4')
  })

  it('updates the key set when a selector reads conditionally', () => {
    const { runs, tracked } = trackRuns((s) => (s.flag ? s.a : s.b))
    const Comp = () => <div>{useAppSelector(tracked)}</div>
    const { container } = renderWithStore(<Comp />)

    let before = runs.count
    set({ a: 1 })
    expect(runs.count).toBe(before)

    set({ flag: true })
    expect(container.textContent).toBe('1')

    before = runs.count
    set({ b: 7 })
    expect(runs.count).toBe(before)

    set({ a: 9 })
    expect(container.textContent).toBe('9')
  })

  it('updates the key set when a prop changes what the selector reads', () => {
    let setKey: (key: 'a' | 'b') => void = () => {}
    const Comp = () => {
      const [key, setKeyState] = useState<'a' | 'b'>('a')
      setKey = setKeyState
      return <div>{useAppSelector((s) => s[key])}</div>
    }
    const { container } = renderWithStore(<Comp />)

    rtl.act(() => setKey('b'))
    set({ b: 4 })
    expect(container.textContent).toBe('4')
  })

  it('returns the real root, not the proxy, when the selector returns its input', () => {
    let selected: State | undefined
    const Comp = () => {
      selected = useAppSelector((s) => s)
      return null
    }
    renderWithStore(<Comp />)
    expect(selected).toBe(store.getState())

    set({ b: 1 })
    expect(selected).toBe(store.getState())
  })

  it('still runs the identity function check', () => {
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const Comp = () => {
      useAppSelector((s) => s)
      return null
    }
    rtl.render(
      <Provider store={store} identityFunctionCheck="always">
        <Comp />
      </Provider>,
    )
    expect(spy).toHaveBeenCalledWith(
      expect.stringContaining('Selector unknown returned the root state'),
      expect.anything(),
    )
    spy.mockRestore()
  })

  it('removes registry entries on unmount', () => {
    const { runs, tracked } = trackRuns((s) => s.a)
    const Comp = () => {
      useAppSelector(tracked)
      useAppSelector((s) => s.b)
      return null
    }
    const Root = ({ show }: { show: boolean }) => (show ? <Comp /> : null)
    const { rerender } = renderWithStore(<Root show />)
    const sub = subscription!
    expect(getRootKeyRegistry(store, sub).entries.size).toBe(2)
    expect(sub.getListeners().get().length).toBe(1)

    rerender(
      <Provider
        store={store}
        stabilityCheck="never"
        identityFunctionCheck="never"
      >
        <CaptureSubscription />
        <Root show={false} />
      </Provider>,
    )
    expect(getRootKeyRegistry(store, sub).entries.size).toBe(0)
    expect(sub.getListeners().get().length).toBe(0)

    const before = runs.count
    set({ a: 1 })
    expect(runs.count).toBe(before)
  })

  it('works with a custom context', () => {
    const CustomContext = React.createContext(
      null as React.ContextType<typeof ReactReduxContext>,
    )
    const useCustomSelector =
      createSliceTrackedSelectorHook(CustomContext).withTypes<State>()
    const { runs, tracked } = trackRuns((s) => s.a)
    const Comp = () => <div>{useCustomSelector(tracked)}</div>
    const { container } = rtl.render(
      <Provider store={store} context={CustomContext}>
        <Comp />
      </Provider>,
    )
    const before = runs.count
    set({ b: 1 })
    expect(runs.count).toBe(before)
    set({ a: 3 })
    expect(container.textContent).toBe('3')
  })
})

describe('useSliceTrackedSelector key registry', () => {
  it('stores each entry under the keys it read', () => {
    const store = createStore(reducer)
    let subscription: Subscription | null = null
    const Comp = () => {
      subscription = useContext(ReactReduxContext)!.subscription
      useSliceTrackedSelector((s: State) => s.a + s.b)
      useSliceTrackedSelector((s: State) => Object.keys(s))
      return null
    }
    rtl.render(
      <Provider store={store} stabilityCheck="never">
        <Comp />
      </Provider>,
    )
    const registry = getRootKeyRegistry(store, subscription!)
    expect([...registry.byKey.keys()]).toEqual(['a', 'b'])
    expect(registry.all.size).toBe(1)
  })
})

describe('uncommitted renders', () => {
  const useAppSelector: UseSelector<State> =
    useSliceTrackedSelector.withTypes<State>()

  const setup = () => {
    const store = createStore(reducer)
    const runs = { a: 0, b: 0 }
    const selectors = {
      a: (s: State) => {
        runs.a++
        return `a${s.a}`
      },
      b: (s: State) => {
        runs.b++
        return `b${s.b}`
      },
    }
    const control: {
      show: (key: 'a' | 'b', wait: Promise<void> | null) => void
    } = { show: () => {} }

    const Field = ({ name }: { name: 'a' | 'b' }) => (
      <>{useAppSelector(selectors[name])}</>
    )
    const Suspender = ({ wait }: { wait: { done: boolean } | null }) => {
      if (wait && !wait.done) throw pending.promise
      return null
    }
    const pending: { promise: Promise<void>; resolve: () => void } = {
      promise: Promise.resolve(),
      resolve: () => {},
    }
    pending.promise = new Promise((resolve) => {
      pending.resolve = resolve
    })
    const gate = { done: false }
    const App = () => {
      const [state, setState] = useState<{ name: 'a' | 'b'; wait: boolean }>({
        name: 'a',
        wait: false,
      })
      control.show = (name, wait) => setState({ name, wait: wait !== null })
      return (
        <Suspense fallback="loading">
          <Field name={state.name} />
          <Suspender wait={state.wait ? gate : null} />
        </Suspense>
      )
    }
    const { container } = rtl.render(
      <Provider
        store={store}
        stabilityCheck="never"
        identityFunctionCheck="never"
      >
        <App />
      </Provider>,
    )
    const set = (patch: Partial<State>) =>
      rtl.act(() => {
        store.dispatch({ type: 'set', patch })
      })
    const startPending = () =>
      rtl.act(async () => {
        startTransition(() => control.show('b', pending.promise))
      })
    const finishPending = () =>
      rtl.act(async () => {
        gate.done = true
        pending.resolve()
        await pending.promise
      })
    return { container, control, runs, set, startPending, finishPending }
  }

  it('keeps listening to the committed key while another render is pending', async () => {
    const { container, runs, set, startPending } = setup()
    await startPending()
    expect(runs.b).toBeGreaterThan(0)
    expect(container.textContent).toBe('a0')

    set({ a: 1 })
    expect(container.textContent).toBe('a1')
    set({ b: 1 })
    set({ a: 2 })
    expect(container.textContent).toBe('a2')
  })

  it('shows the latest value when a pending render commits', async () => {
    const { container, set, startPending, finishPending } = setup()
    await startPending()
    set({ a: 1 })
    set({ b: 1 })
    await finishPending()
    expect(container.textContent).toBe('b1')

    set({ b: 2 })
    expect(container.textContent).toBe('b2')
    set({ b: 3 })
    expect(container.textContent).toBe('b3')
  })

  it('keeps listening to the committed key after a pending render is replaced', async () => {
    const { container, control, set, startPending } = setup()
    await startPending()
    rtl.act(() => control.show('a', null))
    expect(container.textContent).toBe('a0')

    set({ b: 1 })
    set({ a: 1 })
    expect(container.textContent).toBe('a1')
    set({ a: 2 })
    expect(container.textContent).toBe('a2')
  })

  it('drops the old key after the first wake that follows a commit', () => {
    const { container, control, runs, set } = setup()
    rtl.act(() => control.show('b', null))
    expect(container.textContent).toBe('b0')

    set({ a: 1 })
    const before = { ...runs }
    set({ a: 2 })
    expect(runs).toEqual(before)

    set({ b: 1 })
    expect(container.textContent).toBe('b1')
  })

  it('keeps the new key when a layout effect changes and restores the state', () => {
    let current: State = { a: 0, b: 0, flag: false }
    const store = createStore((state: State = current, action) =>
      action.type === 'sync' ? current : state,
    )
    const put = (next: State) => {
      current = next
      store.dispatch({ type: 'sync' })
    }
    const selectors = { a: (s: State) => s.a, b: (s: State) => s.b }
    let show: (name: 'a' | 'b') => void = () => {}
    const Field = () => {
      const [name, setName] = useState<'a' | 'b'>('a')
      show = setName
      const value = useAppSelector(selectors[name])
      useLayoutEffect(() => {
        if (name === 'b') {
          const original = current
          put({ ...original, a: 1 })
          put(original)
        }
      }, [name])
      return <>{`${name}${value}`}</>
    }
    const { container } = rtl.render(
      <Provider
        store={store}
        stabilityCheck="never"
        identityFunctionCheck="never"
      >
        <Field />
      </Provider>,
    )
    rtl.act(() => show('b'))
    expect(container.textContent).toBe('b0')

    rtl.act(() => put({ ...current, b: 1 }))
    expect(container.textContent).toBe('b1')
  })
})

describe('runTracked', () => {
  const createTracker = (): RootKeyTracker => ({
    keys: null,
    recorded: null,
    count: 0,
    readAll: false,
  })
  const state = { a: 1, b: 2, c: 3 }

  it('keeps the keys of nested runs separate', () => {
    const outer = createTracker()
    const inner = createTracker()
    const result = runTracked(
      outer,
      (s: typeof state) => {
        const a = s.a
        const count = runTracked(
          inner,
          (t: typeof state) => t.b + Object.keys(t).length,
          state,
        )
        return a + count + s.c
      },
      state,
    )
    expect(result).toBe(9)
    expect(outer.keys).toEqual(['a', 'c'])
    expect(inner.keys).toBe(null)
  })

  it('restores the outer run when a nested selector throws', () => {
    const outer = createTracker()
    const inner = createTracker()
    runTracked(
      outer,
      (s: typeof state) => {
        try {
          runTracked(
            inner,
            (t: typeof state) => {
              throw new Error(`failed at ${t.b}`)
            },
            state,
          )
        } catch {
          return s.a
        }
      },
      state,
    )
    expect(outer.keys).toEqual(['a'])
  })

  it('keeps the same keys array when a run reads the same keys', () => {
    const tracker = createTracker()
    const selector = (s: typeof state) => s.a + s.b
    runTracked(tracker, selector, state)
    const { keys } = tracker
    expect(keys).toEqual(['a', 'b'])
    runTracked(tracker, selector, { ...state, a: 5 })
    expect(tracker.keys).toBe(keys)
  })

  it('updates the keys when reads are added, removed, reordered or repeated', () => {
    const tracker = createTracker()
    const read = (...keys: (keyof typeof state)[]) => {
      runTracked(
        tracker,
        (s: typeof state) => keys.reduce((sum, key) => sum + s[key], 0),
        state,
      )
      return tracker.keys
    }
    expect(read('a', 'b')).toEqual(['a', 'b'])
    expect(read('a', 'b', 'c')).toEqual(['a', 'b', 'c'])
    expect(read('a')).toEqual(['a'])
    expect(read('b', 'a')).toEqual(['b', 'a'])
    expect(read('c', 'a', 'c', 'a')).toEqual(['c', 'a'])
    expect(read()).toBe(null)
    expect(read('b')).toEqual(['b'])
  })

  it('keeps the last completed keys when the selector throws', () => {
    const tracker = createTracker()
    runTracked(tracker, (s: typeof state) => s.a, state)
    expect(() =>
      runTracked(
        tracker,
        (s: typeof state) => {
          throw new Error(`failed at ${s.b}`)
        },
        state,
      ),
    ).toThrow('failed at 2')
    expect(tracker.keys).toEqual(['a'])
    runTracked(tracker, (s: typeof state) => s.a, state)
    expect(tracker.keys).toEqual(['a'])
  })
})

describe('root state dev check', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  const loadHook = async () => {
    vi.resetModules()
    return import('@internal/hooks/useSliceTrackedSelector')
  }

  class ClassRoot {
    a = 1
  }

  it('warns only once when the root is not a plain object', async () => {
    const hook = await loadHook()
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const Comp = () => (
      <div>{hook.useSliceTrackedSelector((s: ClassRoot) => s.a)}</div>
    )
    const store = createStore(() => new ClassRoot())
    rtl.render(
      <Provider store={store}>
        <Comp />
        <Comp />
      </Provider>,
    )
    expect(spy).toHaveBeenCalledTimes(1)
    expect(spy).toHaveBeenCalledWith(
      expect.stringContaining('requires the root state to be a plain object'),
    )
  })

  it('does not check again after the first hook', async () => {
    const hook = await loadHook()
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const Comp = () => (
      <div>{hook.useSliceTrackedSelector((s: { a: number }) => s.a)}</div>
    )
    for (const root of [{ a: 1 }, new ClassRoot()]) {
      rtl.render(
        <Provider store={createStore(() => root)}>
          <Comp />
        </Provider>,
      )
    }
    expect(spy).not.toHaveBeenCalled()
  })
})
