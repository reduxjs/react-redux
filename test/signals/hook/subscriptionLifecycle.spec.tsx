/**
 * Subscription lifecycle: hiding, revealing, suspending, hydrating, swapping
 * stores and selectors, and recovering from errors. After each step the
 * screen must match what the selector returns for the current state.
 */
import * as rtl from '@testing-library/react'
import * as React from 'react'
import { renderToString } from 'react-dom/server'
import { createStore } from 'redux'
import { Provider, useSelector } from 'react-redux'
import { IS_SIGNALS } from '../helpers/env'

interface Item {
  v: number
}
interface State {
  a: number
  b: number
  c: number
  id: string
  items: Record<string, Item>
}
type Patch = Partial<State>

const initialState: State = {
  a: 0,
  b: 0,
  c: 0,
  id: 'x',
  items: { x: { v: 1 }, y: { v: 2 } },
}

const makeStore = (preloaded: Patch = {}) =>
  createStore(
    (
      state: State = { ...initialState, ...preloaded },
      action: { type: string; patch?: Patch },
    ): State => (action.patch ? { ...state, ...action.patch } : state),
  )
type TestStore = ReturnType<typeof makeStore>

const set = (store: TestStore, patch: Patch) =>
  store.dispatch({ type: 'patch', patch })
const actSet = (store: TestStore, ...patches: Patch[]) =>
  rtl.act(() => {
    patches.forEach((patch) => set(store, patch))
  })

const text = (id: string) => rtl.screen.getByTestId(id).textContent

const ShowA = () => <div data-testid="a">{useSelector((s: State) => s.a)}</div>
const ShowB = () => <div data-testid="b">{useSelector((s: State) => s.b)}</div>

class Boundary extends React.Component<
  { children: React.ReactNode },
  { message: string | null }
> {
  state = { message: null as string | null }
  static getDerivedStateFromError(error: unknown) {
    return { message: error instanceof Error ? error.message : String(error) }
  }
  render() {
    return this.state.message === null ? (
      this.props.children
    ) : (
      <div data-testid="error">{this.state.message}</div>
    )
  }
}

function deferred() {
  let resolve = () => {}
  const promise = new Promise<void>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

// Missing from React 18 and its types.
const { use, Activity } = React as unknown as {
  use?: (promise: Promise<void>) => void
  Activity?: React.ComponentType<{
    mode: 'visible' | 'hidden'
    children: React.ReactNode
  }>
}

// React 18 suspends on a thrown promise.
function suspendOn(promise: Promise<void>) {
  if (use === undefined) throw promise
  use(promise)
}

afterEach(() => {
  rtl.cleanup()
  vi.restoreAllMocks()
})

describe.skipIf(Activity === undefined)(
  'hiding and revealing with Activity',
  () => {
    const Hideable = Activity!
    const content = <ShowA />
    const setup = (
      Wrapper: React.ComponentType<{ children: React.ReactNode }>,
    ) => {
      const store = makeStore()
      const ui = (mode: 'visible' | 'hidden') => (
        <Wrapper>
          <Provider store={store}>
            <ShowB />
            <Hideable mode={mode}>{content}</Hideable>
          </Provider>
        </Wrapper>
      )
      const { rerender } = rtl.render(ui('visible'))
      const mode = (m: 'visible' | 'hidden') => rerender(ui(m))
      return { store, mode }
    }

    for (const [label, Wrapper] of [
      ['without StrictMode', React.Fragment],
      ['with StrictMode', React.StrictMode],
    ] as const) {
      it(`shows an update made while hidden, ${label}`, () => {
        const { store, mode } = setup(Wrapper)
        mode('hidden')
        actSet(store, { a: 1 })
        mode('visible')
        expect(text('a')).toBe('1')
        actSet(store, { a: 2 })
        expect(text('a')).toBe('2')
      })

      it(`shows a value that returned to the first one while hidden, ${label}`, () => {
        const { store, mode } = setup(Wrapper)
        actSet(store, { a: 1 })
        expect(text('a')).toBe('1')
        mode('hidden')
        actSet(store, { a: 0 })
        mode('visible')
        expect(text('a')).toBe('0')
      })

      it(`shows updates after several hidden periods, ${label}`, () => {
        const { store, mode } = setup(Wrapper)
        for (let a = 1; a < 8; a += 2) {
          actSet(store, { a })
          mode('hidden')
          actSet(store, { b: a })
          actSet(store, { a: a + 1 })
          mode('visible')
          expect(text('a')).toBe(String(a + 1))
        }
      })
    }

    it('catches up when revealed without re-rendering the content', () => {
      const store = makeStore()
      const selectA = (s: State) => s.a
      let rerenderContent = () => {}
      const Content = React.memo(() => {
        const [, update] = React.useState(0)
        rerenderContent = () => update((n) => n + 1)
        return <div data-testid="a">{useSelector(selectA)}</div>
      })
      const ui = (mode: 'visible' | 'hidden') => (
        <Provider store={store}>
          <ShowB />
          <Hideable mode={mode}>
            <Content />
          </Hideable>
        </Provider>
      )
      const { rerender } = rtl.render(ui('visible'))
      // React checks the snapshot on reveal only if the last render changed it.
      rtl.act(() => rerenderContent())
      rerender(ui('hidden'))
      actSet(store, { a: 1 })
      rerender(ui('visible'))
      // Stock catches up on the next dispatch.
      if (process.env.TEST_IMPL) expect(text('a')).toBe('1')
      actSet(store, { b: 1 })
      expect(text('a')).toBe('1')
      actSet(store, { a: 2 })
      expect(text('a')).toBe('2')
    })

    it('shows an update dispatched in the same batch as the reveal', () => {
      const store = makeStore()
      let setMode: (m: 'visible' | 'hidden') => void = () => {}
      const Panel = () => {
        const [mode, update] = React.useState<'visible' | 'hidden'>('visible')
        setMode = update
        return <Hideable mode={mode}>{content}</Hideable>
      }
      rtl.render(
        <Provider store={store}>
          <Panel />
        </Provider>,
      )
      rtl.act(() => {
        setMode('hidden')
        set(store, { a: 1 })
      })
      rtl.act(() => {
        set(store, { a: 0 })
        setMode('visible')
      })
      expect(text('a')).toBe('0')
      rtl.act(() => {
        setMode('hidden')
      })
      rtl.act(() => {
        setMode('visible')
        set(store, { a: 4 })
      })
      expect(text('a')).toBe('4')
    })
  },
)

describe('changing the selector', () => {
  it('never renders the previous selector result after a prop change', () => {
    const store = makeStore()
    const log: string[] = []
    const Show = ({ id }: { id: string }) => {
      const v = useSelector((s: State) => s.items[id]?.v)
      log.push(`${id}:${v}`)
      return null
    }
    const ui = (id: string) => (
      <Provider store={store}>
        <Show id={id} />
      </Provider>
    )
    const { rerender } = rtl.render(ui('x'))
    rerender(ui('y'))
    rerender(ui('x'))
    expect(new Set(log)).toEqual(new Set(['x:1', 'y:2']))
  })

  it('follows a key first read after a local state change', () => {
    const store = makeStore()
    const Toggle = () => {
      const [key, setKey] = React.useState<'a' | 'b'>('a')
      const v = useSelector((s: State) => s[key])
      return (
        <button data-testid="t" onClick={() => setKey('b')}>
          {v}
        </button>
      )
    }
    rtl.render(
      <Provider store={store}>
        <Toggle />
      </Provider>,
    )
    actSet(store, { b: 5 })
    rtl.fireEvent.click(rtl.screen.getByTestId('t'))
    expect(text('t')).toBe('5')
    actSet(store, { b: 6 })
    expect(text('t')).toBe('6')
  })

  it('passes a consistent id and entity when one dispatch changes both', () => {
    const store = makeStore()
    const log: string[] = []
    const Child = ({ id }: { id: string }) => {
      const v = useSelector((s: State) => s.items[id]?.v)
      log.push(`${id}:${v}`)
      return <div data-testid="child">{v}</div>
    }
    const Parent = () => <Child id={useSelector((s: State) => s.id)} />
    rtl.render(
      <Provider store={store}>
        <Parent />
      </Provider>,
    )
    actSet(store, { id: 'z', items: { z: { v: 9 } } })
    expect(text('child')).toBe('9')
    expect(log).not.toContain('z:undefined')
    expect(log).not.toContain('x:undefined')
  })

  it('uses a replaced equality function for the next update', () => {
    const store = makeStore()
    const Show = ({ loose }: { loose: boolean }) => (
      <div data-testid="n">
        {useSelector(
          (s: State) => s.a,
          loose ? () => true : (x: number, y: number) => x === y,
        )}
      </div>
    )
    const ui = (loose: boolean) => (
      <Provider store={store}>
        <Show loose={loose} />
      </Provider>
    )
    const { rerender } = rtl.render(ui(true))
    actSet(store, { a: 1 })
    expect(text('n')).toBe('0')
    rerender(ui(false))
    actSet(store, { a: 2 })
    expect(text('n')).toBe('2')
  })
})

describe('transitions and Suspense', () => {
  const setup = () => {
    const store = makeStore()
    const gate = deferred()
    let ready = false
    let setKey: (key: 'a' | 'b') => void = () => {}
    const Show = ({ k }: { k: 'a' | 'b' }) => {
      const v = useSelector((s: State) => s[k])
      if (k === 'b' && !ready) suspendOn(gate.promise)
      return (
        <div data-testid="v">
          {k}:{v}
        </div>
      )
    }
    const App = () => {
      const [k, update] = React.useState<'a' | 'b'>('a')
      setKey = update
      return (
        <React.Suspense fallback={<i data-testid="fallback" />}>
          <Show k={k} />
        </React.Suspense>
      )
    }
    const view = rtl.render(
      <Provider store={store}>
        <App />
      </Provider>,
    )
    const finish = () =>
      rtl.act(async () => {
        ready = true
        gate.resolve()
        await gate.promise
      })
    return { store, finish, setKey: (k: 'a' | 'b') => setKey(k), view }
  }

  it('keeps the visible selector updating while a transition is suspended', async () => {
    const { store, finish, setKey } = setup()
    await rtl.act(async () => {
      React.startTransition(() => setKey('b'))
    })
    expect(text('v')).toBe('a:0')
    await rtl.act(async () => set(store, { b: 3 }))
    await rtl.act(async () => set(store, { a: 1 }))
    expect(text('v')).toBe('a:1')
    await rtl.act(async () => set(store, { a: 2 }))
    expect(text('v')).toBe('a:2')
    await finish()
    expect(text('v')).toBe('b:3')
    actSet(store, { b: 4 })
    expect(text('v')).toBe('b:4')
  })

  it('updates the visible key when it is the first to change during a suspended transition', async () => {
    const { store, setKey } = setup()
    await rtl.act(async () => {
      React.startTransition(() => setKey('b'))
    })
    await rtl.act(async () => set(store, { a: 1 }))
    expect(text('v')).toBe('a:1')
  })

  it('keeps a nested field updating while a transition to another entity never finishes', async () => {
    const store = makeStore()
    const never = new Promise<void>(() => {})
    let setId: (id: string) => void = () => {}
    const Show = ({ id }: { id: string }) => {
      const v = useSelector((s: State) => s.items[id].v)
      if (id === 'y') suspendOn(never)
      return <div data-testid="v">{v}</div>
    }
    const App = () => {
      const [id, update] = React.useState('x')
      setId = update
      return (
        <React.Suspense fallback={null}>
          <Show id={id} />
        </React.Suspense>
      )
    }
    rtl.render(
      <Provider store={store}>
        <App />
      </Provider>,
    )
    await rtl.act(async () => {
      React.startTransition(() => setId('y'))
    })
    const y = initialState.items.y
    await rtl.act(async () => set(store, { items: { x: { v: 5 }, y } }))
    expect(text('v')).toBe('5')
  })

  it('keeps using the visible equality function while a transition is suspended', async () => {
    const store = makeStore()
    const never = new Promise<void>(() => {})
    let setKey: (key: 'a' | 'b') => void = () => {}
    const seen: number[][] = []
    const Show = ({ k }: { k: 'a' | 'b' }) => {
      const pair = useSelector((s: State) => [s[k], s[k] * 2], {
        equalityFn: (x, y) => x[0] === y[0],
        devModeChecks: { stabilityCheck: 'never' },
      })
      if (k === 'b') suspendOn(never)
      React.useLayoutEffect(() => {
        seen.push(pair)
      }, [pair])
      return null
    }
    const App = () => {
      const [k, update] = React.useState<'a' | 'b'>('a')
      setKey = update
      return (
        <React.Suspense fallback={null}>
          <Show k={k} />
        </React.Suspense>
      )
    }
    rtl.render(
      <Provider store={store}>
        <App />
      </Provider>,
    )
    await rtl.act(async () => {
      React.startTransition(() => setKey('b'))
    })
    await rtl.act(async () => set(store, { c: 1 }))
    await rtl.act(async () => set(store, { b: 1 }))
    expect(seen).toEqual([[0, 0]])
    await rtl.act(async () => set(store, { a: 1 }))
    expect(seen).toEqual([
      [0, 0],
      [1, 2],
    ])
  })

  it('runs a new selector no further for unrelated updates once it is on screen', () => {
    const store = makeStore()
    const select = vi.fn((s: State, k: 'a' | 'b') => s[k])
    const Show = ({ k }: { k: 'a' | 'b' }) => (
      <div data-testid="v">
        {useSelector((s: State) => select(s, k), {
          devModeChecks: { stabilityCheck: 'never' },
        })}
      </div>
    )
    const ui = (k: 'a' | 'b') => (
      <Provider store={store}>
        <Show k={k} />
      </Provider>
    )
    const view = rtl.render(ui('a'))
    view.rerender(ui('b'))
    select.mockClear()
    actSet(store, { c: 1 })
    actSet(store, { a: 1 })
    if (IS_SIGNALS) expect(select).not.toHaveBeenCalled()
    actSet(store, { b: 6 })
    expect(text('v')).toBe('6')
  })
  it('keeps the visible selector updating after a transition is abandoned', async () => {
    const { store, setKey } = setup()
    await rtl.act(async () => {
      React.startTransition(() => setKey('b'))
    })
    await rtl.act(async () => setKey('a'))
    await rtl.act(async () => set(store, { b: 1 }))
    await rtl.act(async () => set(store, { a: 7 }))
    expect(text('v')).toBe('a:7')
  })

  it('shows updates made while the component was suspended', async () => {
    const { store, finish, setKey } = setup()
    await rtl.act(async () => setKey('b'))
    expect(rtl.screen.queryByTestId('fallback')).not.toBeNull()
    await rtl.act(async () => set(store, { b: 1 }))
    await rtl.act(async () => set(store, { b: 2 }))
    await finish()
    expect(text('v')).toBe('b:2')
    actSet(store, { b: 3 })
    expect(text('v')).toBe('b:3')
  })

  it('shows a dispatch made inside startTransition', async () => {
    const store = makeStore()
    let start: (fn: () => void) => void = () => {}
    const App = () => {
      const [pending, startTransition] = React.useTransition()
      start = startTransition
      return <div title={String(pending)}>{<ShowA />}</div>
    }
    rtl.render(
      <Provider store={store}>
        <App />
      </Provider>,
    )
    for (const a of [1, 0, 2]) {
      await rtl.act(async () => start(() => void set(store, { a })))
      expect(text('a')).toBe(String(a))
    }
  })
})

describe('StrictMode', () => {
  it('counts up through effects that dispatch from the selected value', () => {
    const store = makeStore()
    const Counter = () => {
      const a = useSelector((s: State) => s.a)
      React.useEffect(() => {
        if (a < 5) set(store, { a: a + 1 })
      }, [a])
      return <div data-testid="a">{a}</div>
    }
    rtl.render(
      <React.StrictMode>
        <Provider store={store}>
          <Counter />
        </Provider>
      </React.StrictMode>,
    )
    expect(text('a')).toBe('5')
    actSet(store, { a: 8 })
    expect(text('a')).toBe('8')
  })
})

describe('hydration', () => {
  it('hydrates the server value, then shows a newer client value and later updates', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const serverState = makeStore({ a: 1, b: 1 }).getState()
    const rendered: number[] = []
    const Show = () => {
      const a = useSelector((s: State) => s.a)
      rendered.push(a)
      return <div data-testid="a">{a}</div>
    }
    const ui = (store: TestStore) => (
      <Provider store={store} serverState={serverState}>
        <Show />
      </Provider>
    )
    const container = document.createElement('div')
    document.body.appendChild(container)
    container.innerHTML = renderToString(ui(makeStore({ a: 1 })))
    // React 18 warns about useLayoutEffect in server rendering.
    errors.mockClear()
    rendered.length = 0

    const store = makeStore({ a: 2 })
    await rtl.act(async () => {
      rtl.render(ui(store), { container, hydrate: true })
    })
    expect(rendered[0]).toBe(1)
    expect(text('a')).toBe('2')
    actSet(store, { b: 5 })
    actSet(store, { a: 1 })
    expect(text('a')).toBe('1')
    expect(errors).not.toHaveBeenCalled()
  })

  it('hydrates a suspended component after an effect dispatches', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const gate = deferred()
    let blocked = false
    const Lazy = () => {
      const a = useSelector((s: State) => s.a)
      if (blocked) suspendOn(gate.promise)
      return <div data-testid="lazy">{a}</div>
    }
    const Writer = ({ store }: { store: TestStore }) => {
      React.useEffect(() => {
        set(store, { a: 3 })
      }, [store])
      return null
    }
    const preloaded = makeStore({ a: 1 }).getState()
    const ui = (store: TestStore) => (
      <Provider store={store} serverState={preloaded}>
        <React.Suspense fallback={null}>
          <Lazy />
        </React.Suspense>
        <Writer store={store} />
      </Provider>
    )
    const container = document.createElement('div')
    document.body.appendChild(container)
    container.innerHTML = renderToString(ui(makeStore({ a: 1 })))
    // React 18 warns about useLayoutEffect in server rendering.
    errors.mockClear()
    blocked = true
    const store = makeStore({ a: 1 })
    await rtl.act(async () => {
      rtl.render(ui(store), { container, hydrate: true })
    })
    await rtl.act(async () => {
      blocked = false
      gate.resolve()
      await gate.promise
    })
    expect(text('lazy')).toBe('3')
    actSet(store, { a: 4 })
    expect(text('lazy')).toBe('4')
    expect(errors).not.toHaveBeenCalled()
  })
})

describe('stores and roots', () => {
  it('follows a swapped store and ignores the old one', () => {
    const [first, second] = [makeStore(), makeStore({ a: 10 })]
    const child = <ShowA />
    const ui = (store: TestStore) => <Provider store={store}>{child}</Provider>
    const { rerender } = rtl.render(ui(first))
    actSet(first, { a: 1 })
    rerender(ui(second))
    expect(text('a')).toBe('10')
    actSet(first, { a: 2 })
    expect(text('a')).toBe('10')
    actSet(second, { a: 11 })
    expect(text('a')).toBe('11')
    rerender(ui(first))
    expect(text('a')).toBe('2')
    actSet(first, { a: 3 })
    expect(text('a')).toBe('3')
  })

  it('keeps updating one root after another root on the same store unmounts', () => {
    const store = makeStore()
    const ui = (child: React.ReactNode) => (
      <Provider store={store}>{child}</Provider>
    )
    const one = rtl.render(ui(<ShowA />))
    const two = rtl.render(ui(<ShowB />))
    actSet(store, { a: 1, b: 1 })
    expect([text('a'), text('b')]).toEqual(['1', '1'])
    one.unmount()
    actSet(store, { b: 2 })
    expect(text('b')).toBe('2')
    two.unmount()
    rtl.render(ui(<ShowA />))
    actSet(store, { a: 5 })
    expect(text('a')).toBe('5')
  })

  it('resumes updates after every subscriber unmounted and one mounts again', () => {
    const store = makeStore()
    const ui = (show: boolean) => (
      <Provider store={store}>{show && <ShowA />}</Provider>
    )
    const { rerender } = rtl.render(ui(true))
    rerender(ui(false))
    actSet(store, { a: 1 })
    rerender(ui(true))
    expect(text('a')).toBe('1')
    actSet(store, { a: 0 })
    expect(text('a')).toBe('0')
  })

  it('stops running the selector after unmount', () => {
    const store = makeStore()
    const select = vi.fn((s: State) => s.a)
    const Show = () => <i>{useSelector(select)}</i>
    const ui = (show: boolean) => (
      <Provider store={store}>
        <ShowA />
        {show && <Show />}
      </Provider>
    )
    const { rerender } = rtl.render(ui(true))
    actSet(store, { a: 1 })
    rerender(ui(false))
    select.mockClear()
    actSet(store, { a: 2 })
    expect(text('a')).toBe('2')
    expect(select).not.toHaveBeenCalled()
  })
})

describe('errors', () => {
  const strictV = (id: string) => (s: State) => {
    const item = s.items[id]
    if (!item) throw new Error(`no ${id}`)
    return item.v
  }

  it.each([1, 7])(
    'recovers when a selector throws and is fixed in the same batch with value %i',
    (v) => {
      const store = makeStore()
      const select = strictV('x')
      const Show = () => <div data-testid="x">{useSelector(select)}</div>
      rtl.render(
        <Provider store={store}>
          <Boundary>
            <Show />
          </Boundary>
        </Provider>,
      )
      actSet(store, { items: {} }, { items: { x: { v } } })
      expect(text('x')).toBe(String(v))
      actSet(store, { items: { x: { v: 20 } } })
      expect(text('x')).toBe('20')
    },
  )

  it('follows a newly selected item that is added in the same batch', () => {
    const store = makeStore()
    const select = (s: State) => s.items[s.id].v
    const Show = () => <div data-testid="x">{useSelector(select)}</div>
    rtl.render(
      <Provider store={store}>
        <Show />
      </Provider>,
    )
    // The selector throws on the first of these dispatches.
    actSet(
      store,
      { id: 'z' },
      { items: { ...initialState.items, z: { v: 9 } } },
    )
    expect(text('x')).toBe('9')
    actSet(store, { items: { ...initialState.items, z: { v: 10 } } })
    expect(text('x')).toBe('10')
  })

  it('shows a selector error in the boundary and still updates other components', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const store = makeStore()
    const Show = ({ id }: { id: string }) => (
      <div data-testid={id}>{useSelector(strictV(id))}</div>
    )
    rtl.render(
      <Provider store={store}>
        <Boundary>
          <Show id="x" />
        </Boundary>
        <Show id="y" />
        <ShowA />
      </Provider>,
    )
    actSet(store, { items: { y: { v: 3 } }, a: 1 })
    expect(text('error')).toBe('no x')
    expect(text('y')).toBe('3')
    expect(text('a')).toBe('1')
    actSet(store, { items: { y: { v: 4 } }, a: 2 })
    expect(text('y')).toBe('4')
    expect(text('a')).toBe('2')
  })

  it('unmounts a child whose entity was removed without surfacing its error', () => {
    const store = makeStore()
    const Row = ({ id }: { id: string }) => (
      <li data-testid={id}>{useSelector(strictV(id))}</li>
    )
    const List = () => {
      const ids = useSelector(
        (s: State) => Object.keys(s.items),
        (p, n) => p.join() === n.join(),
      )
      return ids.map((id) => <Row key={id} id={id} />)
    }
    rtl.render(
      <Provider store={store}>
        <Boundary>
          <List />
        </Boundary>
      </Provider>,
    )
    actSet(store, { items: { y: { v: 5 } } })
    expect(rtl.screen.queryByTestId('error')).toBeNull()
    expect(rtl.screen.queryByTestId('x')).toBeNull()
    expect(text('y')).toBe('5')
  })

  const throwOn13 = (x: number, y: number) => {
    if (y === 13) throw new Error('unlucky')
    return x === y
  }
  const ShowPicky = () => (
    <div data-testid="p">{useSelector((s: State) => s.a, throwOn13)}</div>
  )

  it('surfaces an equality function error in the boundary', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const store = makeStore()
    rtl.render(
      <Provider store={store}>
        <Boundary>
          <ShowPicky />
        </Boundary>
      </Provider>,
    )
    actSet(store, { a: 13 })
    expect(rtl.screen.queryByTestId('p')).toBeNull()
    expect(text('error')).toBe('unlucky')
  })

  it('recovers when an equality function throws and the next dispatch fixes it', () => {
    const store = makeStore()
    rtl.render(
      <Provider store={store}>
        <Boundary>
          <ShowPicky />
        </Boundary>
      </Provider>,
    )
    actSet(store, { a: 13 }, { a: 14 })
    expect(text('p')).toBe('14')
    actSet(store, { a: 13 }, { a: 14 })
    expect(text('p')).toBe('14')
  })

  it('tracks a newly read key when the equality function threw on that run', () => {
    const store = makeStore()
    const Show = () => (
      <div data-testid="p">
        {useSelector((s: State) => (s.c ? s.b : s.a), throwOn13)}
      </div>
    )
    rtl.render(
      <Provider store={store}>
        <Boundary>
          <Show />
        </Boundary>
      </Provider>,
    )
    actSet(store, { c: 1, b: 13 }, { b: 2 })
    expect(text('p')).toBe('2')
    actSet(store, { b: 3 })
    expect(text('p')).toBe('3')
  })
})

describe('equality functions and new references', () => {
  it.each([
    ['the stability check off', 'never'],
    ['the development stability check on', 'once'],
  ] as const)(
    'passes raw state to the equality function with %s',
    (_, stabilityCheck) => {
      const store = makeStore()
      const calls: [Item, Item][] = []
      const Show = () => (
        <div data-testid="v">
          {
            useSelector((s: State) => s.items.x, {
              equalityFn: (x: Item, y: Item) => {
                calls.push([x, y])
                return x.v === y.v
              },
              devModeChecks: { stabilityCheck },
            }).v
          }
        </div>
      )
      rtl.render(
        <Provider store={store}>
          <Show />
        </Provider>,
      )
      const next = { v: 6 }
      actSet(store, { items: { x: next } })
      expect(text('v')).toBe('6')
      expect(calls.length).toBeGreaterThan(0)
      const allowed = [initialState.items.x, next]
      for (const pair of calls) {
        for (const item of pair) expect(allowed.includes(item)).toBe(true)
      }
    },
  )

  it('notices a change after an update the equality function treated as equal', () => {
    const store = makeStore({ items: { x: { v: 1 } } })
    const seen: Item[] = []
    const Show = () => {
      const item = useSelector(
        (s: State) => s.items.x,
        (x: Item, y: Item) => Math.floor(x.v) === Math.floor(y.v),
      )
      seen.push(item)
      return <div data-testid="v">{item.v}</div>
    }
    rtl.render(
      <Provider store={store}>
        <Show />
      </Provider>,
    )
    actSet(store, { items: { x: { v: 1.2 } } })
    expect(text('v')).toBe('1')
    actSet(store, { items: { x: { v: 1.9 } } })
    actSet(store, { items: { x: { v: 2.1 } } })
    expect(text('v')).toBe('2.1')
    expect(new Set(seen).size).toBe(2)
  })

  it('settles when a selector returns a new object on every run', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const store = makeStore()
    let renders = 0
    const Show = () => {
      const { a } = useSelector((s: State) => ({ a: s.a }))
      renders++
      return <div data-testid="v">{a}</div>
    }
    rtl.render(
      <Provider store={store}>
        <Show />
      </Provider>,
    )
    actSet(store, { a: 1 })
    expect(text('v')).toBe('1')
    expect(renders).toBeLessThanOrEqual(3)
  })

  it('never renders two related values from different states', () => {
    const store = makeStore()
    const pairs: string[] = []
    const Pair = () => {
      const a = useSelector((s: State) => s.a)
      const b = useSelector((s: State) => s.b)
      pairs.push(`${a}:${b}`)
      return null
    }
    rtl.render(
      <Provider store={store}>
        <Pair />
        <ShowB />
      </Provider>,
    )
    for (const n of [1, 2, 3]) actSet(store, { a: n, b: n })
    expect([...new Set(pairs)]).toEqual(['0:0', '1:1', '2:2', '3:3'])
  })

  it('does not re-render a memoized child whose item did not change', () => {
    const store = makeStore()
    const renders: string[] = []
    const Row = React.memo(function Row({
      id,
      item,
    }: {
      id: string
      item: Item
    }) {
      renders.push(`${id}:${item.v}`)
      return null
    })
    const List = () => {
      const rows = useSelector(
        (s: State) => Object.entries(s.items),
        (p, n) => p.every(([, item], i) => item === n[i]?.[1]),
      )
      return rows.map(([id, item]) => <Row key={id} id={id} item={item} />)
    }
    rtl.render(
      <Provider store={store}>
        <List />
      </Provider>,
    )
    renders.length = 0
    actSet(store, { items: { ...initialState.items, y: { v: 8 } } })
    expect(renders).toEqual(['y:8'])
  })
})
