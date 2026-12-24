/**
 * The benchmark-only coarse-only switch keeps every hook in the coarse
 * tier: a coarse hit re-runs the selector through a fresh probe and
 * notifies React only when the result changed. It never builds tracking
 * proxies or path signals.
 */
import { configureStore, createSlice } from '@reduxjs/toolkit'
import * as rtl from '@testing-library/react'
import React, { Component } from 'react'
import type { ReactNode } from 'react'
import {
  unstable_SignalProvider as SignalProvider,
  unstable_useSignalSelector as useSignalSelector,
} from '../../../src/signals/index'
import { noStabilityCheck } from '../helpers/env'
import { createRegistryCapture } from '../helpers/react'

const FLAG = '__REACT_REDUX_SIGNALS_COARSE_ONLY__'
const globals = globalThis as Record<string, unknown>

const makeStore = () => {
  const slice = createSlice({
    name: 'root',
    initialState: {
      a: { value: 0 },
      b: { value: 0 },
      flag: false,
      items: { x: { n: 1 } } as Record<string, { n: number }>,
    },
    reducers: {
      bumpA(state) {
        state.a.value++
      },
      bumpB(state) {
        state.b.value++
      },
      toggle(state) {
        state.flag = !state.flag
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

beforeEach(() => {
  globals[FLAG] = true
})

afterEach(() => {
  delete globals[FLAG]
  rtl.cleanup()
})

describe('coarse-only switch', () => {
  it('re-runs the selector on a coarse hit without promoting', () => {
    const { store, bumpA, bumpB } = makeStore()
    const { registry, Capture } = createRegistryCapture()
    let selectorCalls = 0
    let renders = 0
    const selectA = (s: AppState) => {
      selectorCalls++
      return s.a.value
    }
    function Watcher() {
      renders++
      const value = useSignalSelector(selectA, noStabilityCheck)
      return <div data-testid="value">{value}</div>
    }
    const { getByTestId } = rtl.render(
      <SignalProvider store={store}>
        <Watcher />
        <Capture />
      </SignalProvider>,
    )
    expect(selectorCalls).toBe(1)

    rtl.act(() => {
      store.dispatch(bumpB())
    })
    expect(selectorCalls).toBe(1)
    expect(renders).toBe(1)

    rtl.act(() => {
      store.dispatch(bumpA())
    })
    expect(getByTestId('value').textContent).toBe('1')
    expect(renders).toBe(2)
    expect(registry().size()).toBe(0)
    expect(registry().segmentIndex.size()).toBe(1)

    rtl.act(() => {
      store.dispatch(bumpA())
    })
    expect(getByTestId('value').textContent).toBe('2')
    expect(registry().size()).toBe(0)
  })

  it('does not re-render when a coarse hit leaves the result unchanged', () => {
    const { store, bumpA } = makeStore()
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
      </SignalProvider>,
    )
    rtl.act(() => {
      store.dispatch(bumpA())
    })
    expect(renders).toBe(1)
  })

  it('refreshes the footprint when top-level reads depend on state', () => {
    const { store, bumpB, toggle } = makeStore()
    function Watcher() {
      const value = useSignalSelector(
        (s: AppState) => (s.flag ? s.b.value : s.a.value),
        noStabilityCheck,
      )
      return <div data-testid="value">{value}</div>
    }
    const { getByTestId } = rtl.render(
      <SignalProvider store={store}>
        <Watcher />
      </SignalProvider>,
    )
    rtl.act(() => {
      store.dispatch(toggle())
    })
    expect(getByTestId('value').textContent).toBe('0')
    // `b` was not in the mount footprint; the re-probe after the toggle
    // must have added it.
    rtl.act(() => {
      store.dispatch(bumpB())
    })
    expect(getByTestId('value').textContent).toBe('1')
  })

  it('surfaces a selector error from a coarse hit into render', () => {
    const { store, removeX } = makeStore()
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
      </SignalProvider>,
    )
    expect(() =>
      rtl.act(() => {
        store.dispatch(removeX())
      }),
    ).not.toThrow()
    expect(getByTestId('error').textContent).toBe('caught')
    spy.mockRestore()
  })
})
