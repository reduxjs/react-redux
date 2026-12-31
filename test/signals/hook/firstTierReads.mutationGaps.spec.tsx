import * as rtl from '@testing-library/react'
import { legacy_createStore as createStore } from 'redux'
import { createSelector } from 'reselect'
import { SignalProvider } from '../../../src/signals/SignalProvider'
import { useSignalSelector } from '../../../src/signals/useSignalSelector'
import { replaceReducer } from '../helpers/react'

describe('reads before a hook is promoted', () => {
  function renderSelector<S extends object, R>(
    initial: S,
    select: (s: S) => R,
  ) {
    const store = createStore(replaceReducer, initial)
    const seen: { current: R | undefined } = { current: undefined }
    function Reader() {
      seen.current = useSignalSelector(select)
      return null
    }
    rtl.render(
      <SignalProvider store={store}>
        <Reader />
      </SignalProvider>,
    )
    const replace = (payload: S) =>
      rtl.act(() => {
        store.dispatch({ type: 'replace', payload })
      })
    return { seen, replace }
  }

  it('tracks a nested object kept inside a memoized result', () => {
    type State = {
      tick: number
      user: { age: number; profile: { name: string } }
    }
    const selectParts = createSelector([(s: State) => s.user], (user) => ({
      profile: user.profile,
    }))
    const user = { age: 1, profile: { name: 'a' } }
    const { seen, replace } = renderSelector<State, string>(
      { tick: 0, user },
      (s) => `${s.tick} ${selectParts(s).profile.name} ${s.user.age}`,
    )
    replace({ tick: 1, user })
    expect(seen.current).toBe('1 a 1')
    replace({ tick: 1, user: { age: 1, profile: { name: 'b' } } })
    expect(seen.current).toBe('1 b 1')
  })

  it('tracks a Date read beside another field', () => {
    type State = { meta: { name: string; at: Date } }
    const { seen, replace } = renderSelector<State, string>(
      { meta: { name: 'a', at: new Date(1) } },
      (s) => `${s.meta.name} ${s.meta.at.getTime()}`,
    )
    replace({ meta: { name: 'a', at: new Date(2) } })
    expect(seen.current).toBe('a 2')
  })

  it('tracks the whole entity that a map callback reads and returns', () => {
    type Entity = { on: boolean; name: string }
    type State = { ids: string[]; byId: Record<string, Entity> }
    const ids = ['a']
    const { seen, replace } = renderSelector<State, (Entity | null)[]>(
      { ids, byId: { a: { on: true, name: 'first' } } },
      (s) => s.ids.map((id) => (s.byId[id].on ? s.byId[id] : null)),
    )
    replace({ ids, byId: { a: { on: true, name: 'second' } } })
    expect(seen.current).toEqual([{ on: true, name: 'second' }])
  })
})
