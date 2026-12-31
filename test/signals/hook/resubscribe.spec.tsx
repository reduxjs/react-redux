/**
 * React can drop and re-create a hook's subscription without rendering it
 * again (StrictMode's extra effect pass, `<Activity>`). A dispatch that
 * lands while the hook is unsubscribed must still reach the screen.
 */
import * as rtl from '@testing-library/react'
import * as React from 'react'
import { legacy_createStore as createStore } from 'redux'
import {
  unstable_SignalProvider as SignalProvider,
  unstable_useSignalSelector as useSignalSelector,
} from '../../../src/signals/index'

type State = { count: number; other: number }
const reducer = (
  state: State = { count: 0, other: 0 },
  action: { type: string },
) => (action.type === 'inc' ? { ...state, count: state.count + 1 } : state)

afterEach(() => {
  rtl.cleanup()
})

// Enumerating the root builds the deep tier on the first subscribe; a plain
// read stays in the coarse tier.
const selectors: Array<[string, (s: State) => string]> = [
  [
    'deep',
    (s) =>
      Object.keys(s)
        .map((k) => s[k as keyof State])
        .join(','),
  ],
  ['coarse', (s) => `${s.count},${s.other}`],
]

describe.each(selectors)('re-subscribing in the %s tier', (_, select) => {
  it.each(['before', 'after'])(
    'shows a dispatch from an effect %s the hook in the StrictMode effect pass',
    (order) => {
      const store = createStore(reducer)
      let runs = 0
      function Dispatcher() {
        React.useEffect(() => {
          if (++runs === 2) store.dispatch({ type: 'inc' })
        }, [])
        return null
      }
      function Value() {
        return <div data-testid="value">{useSignalSelector(select)}</div>
      }
      const view = rtl.render(
        <React.StrictMode>
          <SignalProvider store={store}>
            {order === 'before' && <Dispatcher />}
            <Value />
            {order === 'after' && <Dispatcher />}
          </SignalProvider>
        </React.StrictMode>,
      )
      expect(runs).toBe(2)
      expect(view.getByTestId('value').textContent).toBe('1,0')
    },
  )
})
