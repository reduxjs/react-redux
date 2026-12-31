import * as rtl from '@testing-library/react'
import { legacy_createStore as createStore } from 'redux'
import { SignalProvider } from '../../../src/signals/SignalProvider'
import { SWEEP_DELAY } from '../../../src/signals/sweeper'
import { useSignalSelector } from '../../../src/signals/useSignalSelector'
import { promoteOnFirstHit } from '../helpers/env'
import { replaceReducer } from '../helpers/react'

describe('hooks that share a parent path', () => {
  promoteOnFirstHit()

  function renderPair<S extends object>(
    initial: S,
    warmUp: S,
    selectKept: (s: S) => unknown,
    selectRemoved: (s: S) => unknown,
  ) {
    const store = createStore(replaceReducer, initial)
    const seen: { current: unknown } = { current: undefined }
    function Kept() {
      seen.current = useSignalSelector(selectKept)
      return null
    }
    function Removed() {
      useSignalSelector(selectRemoved)
      return null
    }
    const ui = (both: boolean) => (
      <SignalProvider store={store}>
        <Kept />
        {both && <Removed />}
      </SignalProvider>
    )
    const view = rtl.render(ui(true))
    const replace = (payload: S) =>
      rtl.act(() => {
        store.dispatch({ type: 'replace', payload })
      })
    // A changed value moves each hook out of the coarse tier.
    replace(warmUp)
    replace(initial)
    return { seen, replace, removeOther: () => view.rerender(ui(false)) }
  }

  it('keeps updating one hook after the other unmounts', () => {
    type State = { user: { a: number; b: number } }
    const { seen, replace, removeOther } = renderPair<State>(
      { user: { a: 1, b: 1 } },
      { user: { a: 0, b: 0 } },
      (s) => s.user.a,
      (s) => s.user.b,
    )
    removeOther()
    replace({ user: { a: 2, b: 1 } })
    expect(seen.current).toBe(2)
  })

  it.each([
    ['a field', (s: { user: { a: { n: number } } }) => s.user.a.n],
    ['an object', (s: { user: { a: { n: number } } }) => s.user.a],
  ])(
    'keeps updating a hook that reads %s after the sweep of a released parent',
    (_name, selectKept) => {
      type State = { tick?: number; user: { a: { n: number } } }
      const user = { a: { n: 1 } }
      const { seen, replace, removeOther } = renderPair<State>(
        { user },
        { user: { a: { n: 0 } } },
        selectKept,
        (s) => s.user,
      )
      removeOther()
      for (let tick = 0; tick <= SWEEP_DELAY; tick++) replace({ tick, user })
      const next = { a: { n: 2 } }
      replace({ user: next })
      expect(seen.current).toBe(selectKept({ user: next }))
    },
  )
})
