import * as rtl from '@testing-library/react'
import * as React from 'react'
import { legacy_createStore as createStore } from 'redux'
import { createSelector } from 'reselect'
import { SignalProvider } from '../../../src/signals/SignalProvider'
import { useSignalSelector } from '../../../src/signals/useSignalSelector'
import { promoteOnFirstHit } from '../helpers/env'
import { replaceReducer } from '../helpers/react'

// Missing from React 18 and its types.
const { Activity } = React as unknown as {
  Activity?: React.ComponentType<{
    mode: 'visible' | 'hidden'
    children: React.ReactNode
  }>
}

describe('state objects embedded in a memoized result', () => {
  promoteOnFirstHit()

  it('updates when the object changes after a cache hit', () => {
    type State = { tick: number; user: { name: string; age: number } }
    const store = createStore(replaceReducer, {
      tick: 0,
      user: { name: 'a', age: 1 },
    })
    const selectHolder = createSelector([(s: State) => s.user], (user) => ({
      user,
    }))
    let seen: { user: State['user'] } | undefined
    function Comp() {
      seen = useSignalSelector((s: State) => {
        void s.tick
        void s.user.name
        return selectHolder(s)
      })
      return null
    }
    rtl.render(
      <SignalProvider store={store}>
        <Comp />
      </SignalProvider>,
    )
    const replace = (change: Partial<State>) =>
      rtl.act(() => {
        store.dispatch({
          type: 'replace',
          payload: { ...store.getState(), ...change },
        })
      })
    replace({ tick: 1 })
    replace({ tick: 2 })
    replace({ tick: 3 })
    replace({ user: { name: 'a', age: 2 } })
    expect(seen?.user.age).toBe(2)
  })
})

describe('selector swaps', () => {
  it('reruns for a new root key after swapping to a selector that lists root keys', () => {
    const store = createStore(replaceReducer, { a: 1 })
    let seen: unknown
    const readA = (s: { a: number }) => s.a
    const countKeys = (s: { a: number }) => {
      void s.a
      return Object.keys(s).length
    }
    function Comp({ count }: { count: boolean }) {
      seen = useSignalSelector(count ? countKeys : readA)
      return null
    }
    const ui = (count: boolean) => (
      <SignalProvider store={store}>
        <Comp count={count} />
      </SignalProvider>
    )
    const view = rtl.render(ui(false))
    view.rerender(ui(true))
    expect(seen).toBe(1)
    rtl.act(() => {
      store.dispatch({ type: 'replace', payload: { a: 1, b: 2 } })
    })
    expect(seen).toBe(2)
  })

  describe.skipIf(Activity === undefined)('while unsubscribed', () => {
    promoteOnFirstHit()
    const Hideable = Activity!

    it('returns the new selector result inside a hidden Activity', () => {
      const store = createStore(replaceReducer, { a: 1, b: 10 })
      const seen: { current: unknown } = { current: undefined }
      const readA = (s: { a: number; b: number }) => s.a
      const readB = (s: { a: number; b: number }) => s.b
      function Comp({ useB }: { useB: boolean }) {
        seen.current = useSignalSelector(useB ? readB : readA)
        return null
      }
      const ui = (useB: boolean, mode: 'visible' | 'hidden') => (
        <SignalProvider store={store}>
          <Hideable mode={mode}>
            <Comp useB={useB} />
          </Hideable>
        </SignalProvider>
      )
      const view = rtl.render(ui(false, 'visible'))
      for (const a of [2, 3, 4]) {
        rtl.act(() => {
          store.dispatch({ type: 'replace', payload: { a, b: 10 } })
        })
      }
      view.rerender(ui(false, 'hidden'))
      view.rerender(ui(true, 'hidden'))
      expect(seen.current).toBe(10)
      view.rerender(ui(true, 'visible'))
      expect(seen.current).toBe(10)
    })
  })
})

describe('coarse tier', () => {
  it('registers for root key changes once the selector starts listing root keys', () => {
    type State = { listKeys: boolean; extra?: number }
    const store = createStore(replaceReducer, { listKeys: false })
    let seen: unknown
    function Comp() {
      seen = useSignalSelector((s: State) =>
        s.listKeys ? Object.keys(s).length : 0,
      )
      return null
    }
    rtl.render(
      <SignalProvider store={store}>
        <Comp />
      </SignalProvider>,
    )
    rtl.act(() => {
      store.dispatch({ type: 'replace', payload: { listKeys: true } })
    })
    expect(seen).toBe(1)
    rtl.act(() => {
      store.dispatch({ type: 'replace', payload: { listKeys: true, extra: 1 } })
    })
    expect(seen).toBe(2)
  })

  it('checks a collection selector for promotion only once', () => {
    type State = { byId: Record<string, { id: string; n: number }> }
    const store = createStore(replaceReducer, {
      byId: { a: { id: 'a', n: 0 }, b: { id: 'b', n: 0 } },
    })
    const selector = vi.fn((s: State) => Object.values(s.byId).length)
    function Comp() {
      useSignalSelector(selector)
      return null
    }
    rtl.render(
      <SignalProvider store={store}>
        <Comp />
      </SignalProvider>,
    )
    const calls: number[] = []
    for (let n = 1; n <= 6; n++) {
      selector.mockClear()
      rtl.act(() => {
        store.dispatch({
          type: 'replace',
          payload: { byId: { a: { id: 'a', n }, b: { id: 'b', n: 0 } } },
        })
      })
      calls.push(selector.mock.calls.length)
    }
    expect(calls.slice(-3)).toEqual([1, 1, 1])
  })
})

describe('deep tier', () => {
  promoteOnFirstHit()

  const mountPromoted = (selector: (s: { a: number }) => unknown) => {
    const store = createStore(replaceReducer, { a: 0 })
    const seen: { current: unknown } = { current: undefined }
    function Comp() {
      seen.current = useSignalSelector(selector, {
        devModeChecks: { stabilityCheck: 'always' },
      })
      return null
    }
    rtl.render(
      <SignalProvider store={store}>
        <Comp />
      </SignalProvider>,
    )
    const setA = (a: number) =>
      store.dispatch({ type: 'replace', payload: { a } })
    for (const a of [1, 2, 3]) rtl.act(() => void setA(a))
    return { seen, setA }
  }

  it('renders the new value when a selector error clears before the render', () => {
    let broken = false
    const { seen, setA } = mountPromoted((s) => {
      if (broken) throw new Error('broken')
      return s.a
    })
    rtl.act(() => {
      broken = true
      setA(4)
      broken = false
    })
    expect(seen.current).toBe(4)
  })

  it('keeps running the stability check after promotion', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      let unstable = false
      const { setA } = mountPromoted((s) => (unstable ? { a: s.a } : s.a))
      expect(warn).not.toHaveBeenCalled()
      unstable = true
      setA(4)
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('returned a different result'),
        expect.anything(),
      )
    } finally {
      warn.mockRestore()
    }
  })
})
