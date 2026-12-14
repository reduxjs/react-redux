import { fireEvent, render, screen } from '@testing-library/react'
import React from 'react'
import { renderToString } from 'react-dom/server'
import { Provider } from 'react-redux'
import { useDispatch, useSelector } from 'react-redux-v9'
import { createStore } from 'redux'

interface State {
  count: number
}

function LegacyCounter() {
  const count = useSelector((state: State) => state.count)
  const dispatch = useDispatch()

  return (
    <button onClick={() => dispatch({ type: 'increment' })}>{count}</button>
  )
}

function makeStore() {
  return createStore((state: State = { count: 0 }, action) =>
    action.type === 'increment' ? { count: state.count + 1 } : state,
  )
}

describe('published v9 hooks under the current Provider', () => {
  it('reads, subscribes and dispatches through the shared context', () => {
    render(
      <Provider store={makeStore()}>
        <LegacyCounter />
      </Provider>,
    )

    expect(screen.getByRole('button')).toHaveTextContent('0')
    fireEvent.click(screen.getByRole('button'))
    expect(screen.getByRole('button')).toHaveTextContent('1')
  })

  it('uses the server snapshot supplied by the current Provider', () => {
    const html = renderToString(
      <Provider store={makeStore()} serverState={{ count: 7 }}>
        <LegacyCounter />
      </Provider>,
    )

    expect(html).toBe('<button>7</button>')
  })
})
