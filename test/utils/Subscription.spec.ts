import { createSubscription } from '@internal/utils/Subscription'
import type { Subscription } from 'react-redux'
import type { Store } from 'redux'

describe('Subscription', () => {
  let notifications: string[]
  let store: Store
  let parent: Subscription

  beforeEach(() => {
    notifications = []
    store = { subscribe: () => vi.fn() } as unknown as Store

    parent = createSubscription(store)
    parent.onStateChange = () => {}
    parent.trySubscribe()
  })

  function subscribeChild(name: string) {
    const child = createSubscription(store, parent)
    child.onStateChange = () => notifications.push(name)
    child.trySubscribe()
    return child
  }

  it('listeners are notified in order', () => {
    subscribeChild('child1')
    subscribeChild('child2')
    subscribeChild('child3')
    subscribeChild('child4')

    parent.notifyNestedSubs()

    expect(notifications).toEqual(['child1', 'child2', 'child3', 'child4'])
  })

  it('listeners subscribed during notification are not called until the next notification', () => {
    const child1 = createSubscription(store, parent)
    child1.onStateChange = () => {
      notifications.push('child1')
      subscribeChild('child2')
    }
    child1.trySubscribe()

    parent.notifyNestedSubs()
    expect(notifications).toEqual(['child1'])

    parent.notifyNestedSubs()
    expect(notifications).toEqual(['child1', 'child1', 'child2'])
  })

  it('listeners can be unsubscribed', () => {
    const child1 = subscribeChild('child1')
    const child2 = subscribeChild('child2')
    const child3 = subscribeChild('child3')

    child2.tryUnsubscribe()
    parent.notifyNestedSubs()

    expect(notifications).toEqual(['child1', 'child3'])
    notifications.length = 0

    child1.tryUnsubscribe()
    parent.notifyNestedSubs()

    expect(notifications).toEqual(['child3'])
    notifications.length = 0

    child3.tryUnsubscribe()
    parent.notifyNestedSubs()

    expect(notifications).toEqual([])
  })
})
