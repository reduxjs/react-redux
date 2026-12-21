/**
 * Hit-count promotion: a coarse hit re-runs the selector through a probe,
 * and the hook builds its deep tier only after `promoteAfter` earlier
 * hits left the result unchanged. The count is set through a benchmark-only
 * global read once per <SignalProvider>.
 */
import { configureStore, createSlice } from '@reduxjs/toolkit'
import * as rtl from '@testing-library/react'
import React, { Component } from 'react'
import type { ReactNode } from 'react'
import { SignalProvider, useSignalSelector } from '../../../src/signals/index'
import { noStabilityCheck } from '../helpers/env'
import { createRegistryCapture } from '../helpers/react'

const AFTER = '__REACT_REDUX_SIGNALS_PROMOTE_AFTER__'
const globals = globalThis as Record<string, unknown>
const savedAfter = globals[AFTER]

const setPolicy = (promoteAfter: number) => {
  globals[AFTER] = promoteAfter
}

const makeStore = () => {
  const slice = createSlice({
    name: 'root',
    initialState: {
      a: { value: 0 },
      b: { value: 0 },
      items: { x: { n: 1 } } as Record<string, { n: number }>,
    },
    reducers: {
      bumpA(state) {
        state.a.value++
      },
      bumpB(state) {
        state.b.value++
      },
      addItem(state, action: { payload: string }) {
        state.items[action.payload] = { n: 0 }
      },
      removeX(state) {
        delete state.items.x
      },
    },
  })
  const store = configureStore({ reducer: slice.reducer })
  return { store, ...slice.actions }
}

type AppState = ReturnType<ReturnType<typeof makeStore>['store']['getState']>

const restore = (key: string, value: unknown) => {
  if (value === undefined) delete globals[key]
  else globals[key] = value
}

afterEach(() => {
  restore(AFTER, savedAfter)
  rtl.cleanup()
})

describe('hit-count promotion', () => {
  it('stays coarse across changes to state it does not read', () => {
    setPolicy(1)
    const { store, bumpB } = makeStore()
    const { registry, Capture } = createRegistryCapture()
    let selectorCalls = 0
    let renders = 0
    function Watcher() {
      renders++
      const value = useSignalSelector((s: AppState) => {
        selectorCalls++
        return s.a.value
      }, noStabilityCheck)
      return <div>{value}</div>
    }
    rtl.render(
      <SignalProvider store={store}>
        <Watcher />
        <Capture />
      </SignalProvider>,
    )
    for (let i = 0; i < 3; i++) {
      rtl.act(() => {
        store.dispatch(bumpB())
      })
    }
    expect(selectorCalls).toBe(1)
    expect(renders).toBe(1)
    expect(registry().segmentIndex.size()).toBe(1)
    expect(registry().size()).toBe(0)
  })

  it('promotes after the configured number of unchanged hits, without re-rendering', () => {
    setPolicy(2)
    const { store, bumpA } = makeStore()
    const { registry, Capture } = createRegistryCapture()
    let renders = 0
    function Watcher() {
      renders++
      const value = useSignalSelector(
        (s: AppState) => s.a.value >= 0,
        noStabilityCheck,
      )
      return <div>{String(value)}</div>
    }
    rtl.render(
      <SignalProvider store={store}>
        <Watcher />
        <Capture />
      </SignalProvider>,
    )
    for (let i = 0; i < 2; i++) {
      rtl.act(() => {
        store.dispatch(bumpA())
      })
      expect(registry().segmentIndex.size()).toBe(1)
      expect(registry().size()).toBe(0)
    }
    rtl.act(() => {
      store.dispatch(bumpA())
    })
    expect(registry().segmentIndex.size()).toBe(0)
    expect(registry().size()).toBeGreaterThan(0)
    expect(renders).toBe(1)
  })

  it('updates while coarse when the result changes, and changed hits do not count', () => {
    setPolicy(1)
    const { store, bumpA } = makeStore()
    const { registry, Capture } = createRegistryCapture()
    let renders = 0
    function Watcher() {
      renders++
      const value = useSignalSelector(
        (s: AppState) => s.a.value,
        noStabilityCheck,
      )
      return <div data-testid="value">{value}</div>
    }
    const { getByTestId } = rtl.render(
      <SignalProvider store={store}>
        <Watcher />
        <Capture />
      </SignalProvider>,
    )
    for (let i = 1; i <= 3; i++) {
      rtl.act(() => {
        store.dispatch(bumpA())
      })
      expect(getByTestId('value').textContent).toBe(String(i))
      expect(renders).toBe(i + 1)
      expect(registry().segmentIndex.size()).toBe(1)
      expect(registry().size()).toBe(0)
    }
  })

  it('promotes every ready hook on the same dispatch by default', () => {
    restore(AFTER, undefined)
    const { store, bumpA } = makeStore()
    const { registry, Capture } = createRegistryCapture()
    const count = 25
    let renders = 0
    function Watcher() {
      renders++
      const value = useSignalSelector(
        (s: AppState) => s.a.value >= 0,
        noStabilityCheck,
      )
      return <div>{String(value)}</div>
    }
    rtl.render(
      <SignalProvider store={store}>
        {Array.from({ length: count }, (_, i) => (
          <Watcher key={i} />
        ))}
        <Capture />
      </SignalProvider>,
    )
    rtl.act(() => {
      store.dispatch(bumpA())
    })
    expect(registry().segmentIndex.size()).toBe(count)
    rtl.act(() => {
      store.dispatch(bumpA())
    })
    expect(registry().segmentIndex.size()).toBe(0)
    expect(renders).toBe(count)
  })

  it('stops watching when a coarse hook unmounts', () => {
    setPolicy(1)
    const { store, bumpA } = makeStore()
    const { registry, Capture } = createRegistryCapture()
    let selectorCalls = 0
    const selectNonNegative = (s: AppState) => {
      selectorCalls++
      return s.a.value >= 0
    }
    function Watcher() {
      const value = useSignalSelector(selectNonNegative, noStabilityCheck)
      return <div>{String(value)}</div>
    }
    function App({ show }: { show: boolean }) {
      return (
        <>
          {show && <Watcher />}
          <Capture />
        </>
      )
    }
    const { rerender } = rtl.render(
      <SignalProvider store={store}>
        <App show />
      </SignalProvider>,
    )
    rtl.act(() => {
      store.dispatch(bumpA())
    })
    expect(registry().segmentIndex.size()).toBe(1)

    rerender(
      <SignalProvider store={store}>
        <App show={false} />
      </SignalProvider>,
    )
    expect(registry().segmentIndex.size()).toBe(0)
    selectorCalls = 0
    rtl.act(() => {
      store.dispatch(bumpA())
    })
    expect(selectorCalls).toBe(0)
  })

  it('surfaces a selector error from a coarse hit and does not promote on it', () => {
    setPolicy(1)
    const { store, addItem, removeX } = makeStore()
    const { registry, Capture } = createRegistryCapture()
    class Boundary extends Component<
      { children: ReactNode },
      { error: unknown }
    > {
      state = { error: null as unknown }
      static getDerivedStateFromError(error: unknown) {
        return { error }
      }
      render() {
        return this.state.error ? (
          <div data-testid="error">caught</div>
        ) : (
          this.props.children
        )
      }
    }
    function Item() {
      const n = useSignalSelector(
        (s: AppState) => s.items.x.n,
        noStabilityCheck,
      )
      return <div>{n}</div>
    }
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { getByTestId } = rtl.render(
      <SignalProvider store={store}>
        <Boundary>
          <Item />
        </Boundary>
        <Capture />
      </SignalProvider>,
    )
    // One unchanged hit: the next hit is a promotion candidate.
    rtl.act(() => {
      store.dispatch(addItem('y'))
    })
    expect(registry().segmentIndex.size()).toBe(1)

    expect(() =>
      rtl.act(() => {
        store.dispatch(removeX())
      }),
    ).not.toThrow()
    expect(getByTestId('error').textContent).toBe('caught')
    expect(registry().size()).toBe(0)
    spy.mockRestore()
  })
})
