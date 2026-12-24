import type { Context } from 'react'
import { React } from '../utils/react'
import type { Action, UnknownAction } from 'redux'
import type { ReactReduxContextValue } from '../components/Context'
import { ReactReduxContext } from '../components/Context'
import type { ProviderProps } from '../components/Provider'
import { createSubscription } from '../utils/Subscription'
import { useIsomorphicLayoutEffect } from '../utils/useIsomorphicLayoutEffect'
import type { SignalContextValue } from './context'
import { createPathSignalRegistry } from './pathSignalRegistry'
import { reconcileState } from './diff'
import { alienEngine } from './engine'
import { counters } from './counters'
import { readPromotionPolicy } from './promotionPolicy'
import { createStateLog } from './stateLog'
import type { CoarseSub } from './segmentIndex'

export interface SignalProviderProps<
  A extends Action<string> = UnknownAction,
  S = unknown,
> extends ProviderProps<A, S> {}

export function SignalProvider<
  A extends Action<string> = UnknownAction,
  S extends object = object,
>(providerProps: SignalProviderProps<A, S>) {
  if (process.env.NODE_ENV !== 'production') {
    // The React Server Components build of React has no effect hooks
    if (typeof useIsomorphicLayoutEffect !== 'function') {
      throw new Error(
        'The React Redux `unstable_SignalProvider` component requires React hooks ' +
          'that are not available in a React Server Component. This usually ' +
          'means you are rendering `unstable_SignalProvider` in a Server Component. ' +
          'Add the `"use client"` directive to the top of the file that ' +
          'renders `unstable_SignalProvider` (or a parent that ends up rendering it) ' +
          'so it is treated as a Client Component. See ' +
          'https://react.dev/reference/rsc/use-client for more information.',
      )
    }
  }

  const { children, context, serverState, store } = providerProps

  // The signal graph and the diff baseline are keyed to the store:
  // swapping the `store` prop starts over with a fresh registry, the
  // same way stock Provider rebuilds its Subscription. `log.notified` is
  // mutable — onStateChange advances it on each notification, and the
  // subscribe effect compares it to catch a dispatch before subscribing.
  const signalState = React.useMemo(
    () => ({
      registry: createPathSignalRegistry(alienEngine),
      log: createStateLog(store.getState()),
      promotion: readPromotionPolicy(),
    }),
    [store],
  )
  const registry = signalState.registry

  // Build context value: standard ReactReduxContextValue + signal fields
  const contextValue = React.useMemo(() => {
    const subscription = createSubscription(store)

    const baseContextValue: SignalContextValue<S, A> = {
      store,
      subscription,
      getServerState: serverState != null ? () => serverState : undefined,
      registry,
      promotion: signalState.promotion,
      stateLog: signalState.log,
    }

    if (process.env.NODE_ENV === 'production') {
      return baseContextValue
    } else {
      const { identityFunctionCheck = 'once', stabilityCheck = 'once' } =
        providerProps

      return Object.assign(baseContextValue, {
        stabilityCheck,
        identityFunctionCheck,
      })
    }
  }, [store, serverState, registry, signalState])

  // Standard Provider subscription logic (from components/Provider.tsx)
  // + signal diff on each dispatch
  useIsomorphicLayoutEffect(() => {
    const { subscription } = contextValue
    const { log } = signalState
    // Notification order: hooks in the deep tier during the diff, then
    // coarse-tier hooks, then nested subscribers (useSelector, connect).
    const onStateChange = () => {
      const prev = log.notified
      const next = store.getState()
      const { early } = log
      const earlyReaders = early.length > 0 ? [...log.earlyReaders] : null
      log.notified = next
      if (earlyReaders !== null) {
        log.early = []
        log.earlyReaders.clear()
      }
      try {
        // Signals and footprints can come from an early state, so each one
        // is a step of the diff. Every step is its own batch: a signal that
        // changes and changes back within one batch wakes nothing.
        const steps = earlyReaders !== null ? [...early, next] : [next]
        let from = prev
        for (const to of steps) {
          reconcileState(from, to, registry, alienEngine)
          from = to
        }

        // Coarse tier: wake deferred subscribers whose read paths changed.
        // Runs before notifyNestedSubs so a promoted hook's
        // deep graph and current result are ready when React reads its
        // snapshot. collect() returns a snapshot array — subscribers
        // unregister themselves from the index inside onCoarseHit.
        if (prev !== next || earlyReaders !== null) {
          if (counters !== null) counters.dispatches++
          let hits: Iterable<CoarseSub>
          if (earlyReaders === null) {
            hits = registry.segmentIndex.collect(prev, next)
          } else {
            const merged = new Set<CoarseSub>()
            from = prev
            for (const to of steps) {
              for (const sub of registry.segmentIndex.collect(from, to)) {
                merged.add(sub)
              }
              from = to
            }
            hits = merged
          }
          for (const sub of hits) sub.onCoarseHit()

          if (earlyReaders !== null) {
            for (const recheck of earlyReaders) recheck()
          }
          if (log.commitPending.size > 0) {
            for (const check of Array.from(log.commitPending)) check()
          }
        }
      } finally {
        subscription.notifyNestedSubs()
      }
    }
    subscription.onStateChange = onStateChange
    subscription.trySubscribe()

    // A dispatch between render and this effect: log.notified is still the
    // render-time state, because onStateChange wasn't attached yet. Run the
    // full handler so the diff baseline advances along with the signals;
    // notifying alone would leave signals seeded from the newer state
    // diffed against the older baseline on the next dispatch.
    if (log.notified !== store.getState() || log.early.length > 0) {
      onStateChange()
    }
    return () => {
      subscription.tryUnsubscribe()
      subscription.onStateChange = undefined
    }
  }, [contextValue, signalState])

  const Context = (context ||
    ReactReduxContext) as Context<ReactReduxContextValue<S, A> | null>

  return (
    <Context.Provider value={contextValue as ReactReduxContextValue<S, A>}>
      {children}
    </Context.Provider>
  )
}
