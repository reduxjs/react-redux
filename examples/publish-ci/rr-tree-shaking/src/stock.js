// The same stock app as main.tsx, in plain JS so Webpack can build it without
// a loader.

import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { Provider, connect, useDispatch, useSelector } from 'react-redux'
import { createStore } from 'redux'

function reducer(state = { count: 0 }, action) {
  return action.type === 'increment' ? { count: state.count + 1 } : state
}

const store = createStore(reducer)

function Counter() {
  const count = useSelector((s) => s.count)
  const dispatch = useDispatch()
  return createElement(
    'button',
    { onClick: () => dispatch({ type: 'increment' }) },
    count,
  )
}

const ConnectedLabel = connect((s) => ({ count: s.count }))(({ count }) =>
  createElement('span', null, count),
)

createRoot(document.getElementById('root')).render(
  createElement(
    Provider,
    { store },
    createElement(Counter),
    createElement(ConnectedLabel),
  ),
)
