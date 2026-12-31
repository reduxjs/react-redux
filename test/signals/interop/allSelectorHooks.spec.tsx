/**
 * `useSelector`, `useSignalSelector` and `useSliceTrackedSelector` in one
 * app, and slice tracking under `SignalProvider`.
 */
import * as rtl from '@testing-library/react'
import type { Context } from 'react'
import React, { createContext, useLayoutEffect } from 'react'
import { renderToString } from 'react-dom/server'
import type { Store } from 'redux'
import { createStore } from 'redux'
import { describe, expect, it } from 'vitest'
import type { ReactReduxContextValue } from '../../../src/components/Context'
import type { UseSelector } from '../../../src/hooks/useSelector'
import { createSelectorHook, useSelector } from '../../../src/hooks/useSelector'
import {
  createSliceTrackedSelectorHook,
  useSliceTrackedSelector,
} from '../../../src/hooks/useSliceTrackedSelector'
import { SignalProvider } from '../../../src/signals/SignalProvider'
import {
  createSignalSelectorHook,
  useSignalSelector,
} from '../../../src/signals/useSignalSelector'
import { promoteOnFirstHit } from '../helpers/env'

interface State {
  counter: { value: number }
  other: { value: number }
  items: Record<string, { text: string }>
}

type Patch = Partial<State>

const initialState: State = {
  counter: { value: 0 },
  other: { value: 0 },
  items: { one: { text: 'first' }, two: { text: 'second' } },
}

const makeStore = (preloaded: State = initialState) =>
  createStore(
    (state: State = preloaded, action: { type: string; patch?: Patch }) =>
      action.patch ? { ...state, ...action.patch } : state,
  )

const patchStore = (store: Store, patch: Patch) => {
  rtl.act(() => {
    store.dispatch({ type: 'patch', patch })
  })
}

const HOOKS: Record<string, UseSelector<State>> = {
  useSelector: useSelector.withTypes<State>(),
  useSignalSelector:
    useSignalSelector.withTypes<State>() as unknown as UseSelector<State>,
  useSliceTrackedSelector: useSliceTrackedSelector.withTypes<State>(),
}
const HOOK_NAMES = Object.keys(HOOKS)
const HOOK_PAIRS = HOOK_NAMES.flatMap((parent) =>
  HOOK_NAMES.filter((child) => child !== parent).map(
    (child) => [parent, child] as const,
  ),
)

function defineSharedTests() {
  it('renders one consistent value per update when a component uses all three', () => {
    const store = makeStore()
    const rendered: number[][] = []
    function All() {
      const values = [
        HOOKS.useSelector((s) => s.counter.value),
        HOOKS.useSignalSelector((s) => s.counter.value),
        HOOKS.useSliceTrackedSelector((s) => s.counter.value),
      ]
      useLayoutEffect(() => {
        rendered.push(values)
      })
      return null
    }
    rtl.render(
      <SignalProvider store={store}>
        <All />
      </SignalProvider>,
    )

    for (const value of [1, 2, 3]) patchStore(store, { counter: { value } })

    expect(rendered).toEqual([
      [0, 0, 0],
      [1, 1, 1],
      [2, 2, 2],
      [3, 3, 3],
    ])
  })

  it('updates sibling components that each use a different hook', () => {
    const store = makeStore()
    const commits: Record<string, number> = {}
    const Reader = ({ name }: { name: string }) => {
      const value = HOOKS[name]((s) => s.counter.value)
      useLayoutEffect(() => {
        commits[name] = (commits[name] ?? 0) + 1
      })
      return <p>{value}</p>
    }
    const { container } = rtl.render(
      <SignalProvider store={store}>
        {HOOK_NAMES.map((name) => (
          <Reader key={name} name={name} />
        ))}
      </SignalProvider>,
    )

    patchStore(store, { counter: { value: 1 } })
    patchStore(store, { other: { value: 1 } })
    patchStore(store, { counter: { value: 2 } })

    expect(container.innerHTML).toBe('<p>2</p><p>2</p><p>2</p>')
    expect(commits).toEqual({
      useSelector: 3,
      useSignalSelector: 3,
      useSliceTrackedSelector: 3,
    })
  })

  it.each(HOOK_PAIRS)(
    'removes an item listed by %s and read by a %s child',
    (parentHook, childHook) => {
      const store = makeStore()
      const Child = ({ id }: { id: string }) => (
        <li>{HOOKS[childHook]((s) => s.items[id].text)}</li>
      )
      const Parent = () => {
        const ids = HOOKS[parentHook]((s) => Object.keys(s.items).join())
        return ids.split(',').map((id) => <Child key={id} id={id} />)
      }
      const { container } = rtl.render(
        <SignalProvider store={store}>
          <Parent />
        </SignalProvider>,
      )
      expect(container.innerHTML).toBe('<li>first</li><li>second</li>')

      // The first update moves signal hooks out of their mount-time state.
      patchStore(store, {
        items: { ...initialState.items, one: { text: 'edited' } },
      })
      expect(container.innerHTML).toBe('<li>edited</li><li>second</li>')

      patchStore(store, { items: { two: { text: 'second' } } })
      expect(container.innerHTML).toBe('<li>second</li>')
    },
  )

  it.each(HOOK_NAMES)(
    'shows a dispatch from a layout effect in every hook when %s triggers it',
    (triggerHook) => {
      const store = makeStore()
      const Trigger = () => {
        const value = HOOKS[triggerHook]((s) => s.counter.value)
        useLayoutEffect(() => {
          store.dispatch({ type: 'patch', patch: { other: { value } } })
        }, [value])
        return null
      }
      const Reader = ({ name }: { name: string }) => (
        <p>{HOOKS[name]((s) => `${s.counter.value}:${s.other.value}`)}</p>
      )
      const { container } = rtl.render(
        <SignalProvider store={store}>
          <Trigger />
          {HOOK_NAMES.map((name) => (
            <Reader key={name} name={name} />
          ))}
        </SignalProvider>,
      )

      patchStore(store, { counter: { value: 1 } })
      expect(container.innerHTML).toBe('<p>1:1</p><p>1:1</p><p>1:1</p>')

      patchStore(store, { counter: { value: 2 } })
      expect(container.innerHTML).toBe('<p>2:2</p><p>2:2</p><p>2:2</p>')
    },
  )
}

describe('all three selector hooks in one app', () => {
  describe('with the default signal promotion', defineSharedTests)

  describe('with signal hooks promoted on their first hit', () => {
    promoteOnFirstHit()
    defineSharedTests()
  })

  it('supports hooks created for a custom context', () => {
    const CustomContext = createContext<ReactReduxContextValue | null>(null)
    const hookContext =
      CustomContext as Context<ReactReduxContextValue<any> | null>
    const useStock = createSelectorHook(hookContext)
    const useSignal = createSignalSelectorHook(hookContext)
    const useSliceTracked = createSliceTrackedSelectorHook(hookContext)
    const store = makeStore()
    const All = () => (
      <p>
        {[
          useStock((s: State) => s.counter.value),
          useSignal((s: State) => s.counter.value),
          useSliceTracked((s: State) => s.counter.value),
        ].join()}
      </p>
    )
    const { container } = rtl.render(
      <SignalProvider store={store} context={CustomContext}>
        <All />
      </SignalProvider>,
    )

    patchStore(store, { counter: { value: 1 } })
    expect(container.textContent).toBe('1,1,1')
  })
})

describe('useSliceTrackedSelector under SignalProvider', () => {
  const useSliceTracked = HOOKS.useSliceTrackedSelector

  it('skips updates to slices the selector does not read', () => {
    const store = makeStore()
    let runs = 0
    const selectValue = (s: State) => {
      runs++
      return s.counter.value
    }
    const Reader = () => <p>{useSliceTracked(selectValue)}</p>
    const { container } = rtl.render(
      <SignalProvider store={store}>
        <Reader />
      </SignalProvider>,
    )

    const before = runs
    patchStore(store, { other: { value: 1 } })
    patchStore(store, { items: {} })
    expect(runs).toBe(before)

    patchStore(store, { counter: { value: 5 } })
    expect(runs).toBeGreaterThan(before)
    expect(container.textContent).toBe('5')
  })

  it('returns the real state objects, not signal proxies', () => {
    const store = makeStore()
    let selected: State['items'] | undefined
    const Reader = () => {
      selected = useSliceTracked((s) => s.items)
      return null
    }
    rtl.render(
      <SignalProvider store={store}>
        <Reader />
      </SignalProvider>,
    )
    expect(selected).toBe(store.getState().items)

    patchStore(store, { items: {} })
    expect(selected).toBe(store.getState().items)
  })

  it('keeps updating after the last hook unmounts and another mounts', () => {
    const store = makeStore()
    const Reader = () => <p>{useSliceTracked((s) => s.counter.value)}</p>
    const ui = (shown: boolean) => (
      <SignalProvider store={store}>{shown && <Reader />}</SignalProvider>
    )
    const { container, rerender } = rtl.render(ui(true))
    rerender(ui(false))
    patchStore(store, { counter: { value: 1 } })
    rerender(ui(true))
    expect(container.textContent).toBe('1')

    patchStore(store, { counter: { value: 2 } })
    expect(container.textContent).toBe('2')
  })

  it('follows the new store when the store prop changes', () => {
    const first = makeStore()
    const second = makeStore({ ...initialState, counter: { value: 10 } })
    const Reader = () => <p>{useSliceTracked((s) => s.counter.value)}</p>
    const ui = (store: Store) => (
      <SignalProvider store={store}>
        <Reader />
      </SignalProvider>
    )
    const { container, rerender } = rtl.render(ui(first))
    rerender(ui(second))
    expect(container.textContent).toBe('10')

    patchStore(first, { counter: { value: 1 } })
    expect(container.textContent).toBe('10')
    patchStore(second, { counter: { value: 11 } })
    expect(container.textContent).toBe('11')
  })

  it('renders from serverState on the server', () => {
    const store = makeStore()
    const Reader = () => <p>{useSliceTracked((s) => s.counter.value)}</p>
    const markup = renderToString(
      <SignalProvider
        store={store}
        serverState={{ ...initialState, counter: { value: 7 } }}
      >
        <Reader />
      </SignalProvider>,
    )
    expect(markup).toBe('<p>7</p>')
  })
})
