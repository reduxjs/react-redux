/**
 * Legacy roots (`ReactDOM.render`, React 18 and earlier) re-render
 * synchronously inside a hook's store notification, so other hooks can mount
 * and subscribe while a dispatch is still being delivered.
 */
import * as rtl from '@testing-library/react'
import React from 'react'
import type { ReactNode } from 'react'
import * as ReactDOM from 'react-dom'
import { legacy_createStore as createStore } from 'redux'
import {
  unstable_SignalProvider as SignalProvider,
  unstable_useSignalSelector as useSignalSelector,
} from '../../../src/signals/index'
import { noStabilityCheck } from '../helpers/env'

const legacyDOM = ReactDOM as unknown as {
  render?: (ui: ReactNode, container: Element) => void
  unmountComponentAtNode?: (container: Element) => boolean
}

interface AppState {
  open: number
  value: number
}

const reducer = (
  state: AppState = { open: 0, value: 0 },
  action: { type: string },
): AppState => {
  switch (action.type) {
    case 'open':
      return { ...state, open: state.open + 1 }
    case 'increment':
      return { ...state, value: state.value + 1 }
    default:
      return state
  }
}

// Enumerating the root puts the hook in the deep tier at mount.
const selectDeep = (key: keyof AppState) => (state: AppState) =>
  Object.keys(state).length > 0 ? state[key] : -1

const selectOpen = selectDeep('open')
const selectValue = selectDeep('value')

describe.skipIf(legacyDOM.render === undefined)('legacy roots', () => {
  const actGlobals = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  let savedActEnvironment: boolean | undefined
  let container: HTMLElement

  beforeEach(() => {
    savedActEnvironment = actGlobals.IS_REACT_ACT_ENVIRONMENT
    container = document.createElement('div')
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    legacyDOM.unmountComponentAtNode!(container)
    actGlobals.IS_REACT_ACT_ENVIRONMENT = savedActEnvironment
    vi.restoreAllMocks()
  })

  it('keeps updating a hook that subscribed while another hook was being notified', () => {
    const store = createStore(reducer)
    function Child() {
      const value = useSignalSelector(selectValue, noStabilityCheck)
      return <i>{value}</i>
    }
    function Parent() {
      const open = useSignalSelector(selectOpen, noStabilityCheck)
      return open > 0 ? <Child /> : null
    }
    // Notified after Parent. React runs Child's pending subscribe before it
    // re-renders this component, inside this hook's notification.
    function Sibling() {
      return <b>{useSignalSelector(selectOpen, noStabilityCheck)}</b>
    }
    rtl.act(() => {
      legacyDOM.render!(
        <SignalProvider store={store}>
          <Parent />
          <Sibling />
        </SignalProvider>,
        container,
      )
    })
    // act would batch the updates that legacy roots otherwise run at once.
    actGlobals.IS_REACT_ACT_ENVIRONMENT = false

    store.dispatch({ type: 'open' })
    const shown: (string | null)[] = []
    for (let i = 0; i < 3; i++) {
      store.dispatch({ type: 'increment' })
      shown.push(container.querySelector('i')!.textContent)
    }
    expect(shown).toEqual(['1', '2', '3'])
  })
})
