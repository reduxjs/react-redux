import type { Context } from 'react'
import { React } from '../utils/react'
import type { DevModeChecks, UseSelectorOptions } from '../hooks/useSelector'
import type { ReactReduxContextValue } from '../components/Context'
import type { EqualityFn } from '../types'
import {
  markEscaped,
  runProbe,
  selectorEnumeratesCollection,
} from './probeProxy'
import type { ProbeRecord, RecNode } from './probeProxy'
import type { CoarseSub } from './segmentIndex'
import type { SignalContextValue } from './context'
import {
  createSignalContextHook,
  ReactReduxContext,
  useSignalContext,
} from './context'
import {
  createLeafTracker,
  createTrackingProxy,
  finalizeDependencies,
} from './trackingProxy'
import { getProxyPath } from './proxyIdentity'
import { computed, effect, signal, untracked } from './reactiveSystem'
import { untrackResult } from './untrack'
import { isPlainObject } from './objects'
import { createPromotionPolicy } from './promotionPolicy'
import { counters } from './counters'
import { noteCommittedHook } from './patternWarnings'
import { noteRead } from './stateLog'

const refEquality: EqualityFn<any> = Object.is

// Returned by the computed when the selector threw. A unique sentinel
// (never a real result) so alien-signals sees the value as changed and
// keeps propagating to the effect — returning the previous result would
// cut off propagation and React would never be notified of the error.
const SELECTOR_THREW = /* @__PURE__ */ Symbol('selector threw') as unknown

// For a context value not built by <SignalProvider>.
const DEFAULT_PROMOTION = /* @__PURE__ */ createPromotionPolicy()

/**
 * A React hook that selects state from a Redux store using signal-based
 * dependency tracking. A store update re-runs only the selectors that read
 * a changed path, and the component re-renders only when the selected
 * value changes.
 *
 * Must be used within a <SignalProvider>.
 * @param selector - Function that extracts a value from the store state
 * @param equalityFnOrOptions - Equality function, or an options object
 *   with `equalityFn` and `devModeChecks` (same shape as stock
 *   `useSelector`)
 * @param useBoundSignalContext - Internal: the context hook to read the
 *   signal context from. Bound by `createSignalSelectorHook`.
 * @returns The selected value
 */
const useSignalSelectorImpl = <S, R>(
  selector: (state: S) => R,
  equalityFnOrOptions: EqualityFn<R> | UseSelectorOptions<R> = {},
  useBoundSignalContext: <SS>() => SignalContextValue<SS> = useSignalContext,
): R => {
  const { equalityFn = refEquality as EqualityFn<R>, devModeChecks = {} } =
    typeof equalityFnOrOptions === 'function'
      ? { equalityFn: equalityFnOrOptions, devModeChecks: {} }
      : equalityFnOrOptions

  if (process.env.NODE_ENV !== 'production') {
    if (!selector) {
      throw new Error(`You must pass a selector to useSignalSelector`)
    }
    if (typeof selector !== 'function') {
      throw new Error(
        `You must pass a function as a selector to useSignalSelector`,
      )
    }
    if (typeof equalityFn !== 'function') {
      throw new Error(
        `You must pass a function as an equality function to useSignalSelector`,
      )
    }
  }

  const reduxContext = useBoundSignalContext<S>()
  const { store, registry } = reduxContext

  const bridge = React.useMemo(() => {
    let equal = equalityFn
    let checks = devModeChecks
    let context = reduxContext
    // Each bridge owns its selector, seeded from the render that created
    // it. A bridge built for a new store (or StrictMode's extra useMemo
    // call) never runs a selector that another bridge was handed.
    let currentSelector = selector
    let currentResult: R
    // Whether currentResult has ever been seeded. User equality
    // functions must never be called with the unseeded value — stock
    // useSelector never compares against a nonexistent previous result.
    let hasResult = false
    let notifyReact: (() => void) | null = null
    let suppressNotify = false
    // Set when the selector threw during an effect re-evaluation (classic
    // zombie child: an entity was removed while a component selecting it
    // is still mounted). getSnapshot retries and rethrows if it persists.
    let pendingError: unknown = null
    // The last comparison threw, so currentResult may be out of date.
    // Separate from pendingError because re-evaluating the selector clears
    // that one, and an unchanged selector result would not be compared again.
    let adoptFailed = false

    // --- Coarse tier state ---
    // The hook starts "unbuilt": no tracking proxies, no path signals,
    // no alien-signals effect. At mount, one shallow probe records which
    // top-level state keys the selector reads; the hook then waits in
    // the segment index and is promoted to the deep tier on the first
    // dispatch that changes one of those keys.
    let built = false
    let disposeEffect: (() => void) | null = null
    let coarseSub: CoarseSub | null = null
    let probePaths: RecNode = { children: null, whole: false }
    // The last probe's record. The next probe records into its tree in
    // place and reports whether the paths changed.
    let probeRecord: ProbeRecord | null = null
    let pathsChanged = false
    // Footprint can't be gated: the selector read no state keys,
    // returned the root, or enumerated root keys — or the root isn't a
    // plain object. Such hooks build the deep tier eagerly.
    let ungateable = false
    // State ref that probePaths/currentResult were probed against.
    let probedState: unknown = null
    // Development only: removes this hook from the shared-enumeration
    // counts (see patternWarnings) when it unsubscribes.
    let releasePatternCheck: (() => void) | null = null
    // State ref that currentResult was last computed against. getSnapshot
    // compares it to store.getState() to catch dispatches whose listener
    // notification hasn't arrived yet.
    let lastSnapshotState: unknown = null
    // Freshness cache for getServerSnapshot, keyed on the serverState ref.
    let lastServerState: unknown = null
    let serverResult: R
    const promotion = reduxContext.promotion ?? DEFAULT_PROMOTION
    const log = reduxContext.stateLog
    // The last state this hook ran its selector against ahead of the
    // Provider's notification.
    let earlyState: unknown = null

    // React can render a new selector and never commit it (a suspended or
    // abandoned transition), while tracking follows the last rendered one.
    // From a selector change until React is seen reading the new selector's
    // snapshot getter, the hook is checked on every store change.
    let checkingCommit = false
    // Coarse hits whose re-run left the result unchanged, counted over the
    // whole mount: a changed result in between does not reset it.
    let totalUnchangedHits = 0
    // The selector enumerated a keyed collection when the hook was ready to
    // promote, so it stays in the coarse tier for this mount.
    let stayCoarse = false

    const recheck = (): void => {
      if (earlyState !== store.getState()) lastSnapshotState = null
      earlyState = null
      notifyReact?.()
    }

    // Hooks that aren't subscribed are checked by React when they
    // subscribe.
    const noteStateRead = (state: unknown): void => {
      if (log === undefined || notifyReact === null) return
      if (state === log.notified && log.early.length === 0) return
      earlyState = state
      noteRead(log, state, recheck)
    }

    const checkCommit = (): void => {
      if (notifyReact === null) return
      checkingCommit = true
      notifyReact()
    }

    // Adopt a freshly computed value unless the user's equality function
    // says it matches the current one. Keeping the PREVIOUS reference for
    // equal-but-new results (`() => [1, 2, 3]` with a custom equalityFn)
    // is what makes the equality check stick: React only sees a new value
    // when the selector's output actually changed. The equality function
    // is never called before the first value is seeded.
    const adopt = (value: R): boolean => {
      adoptFailed = true
      const unchanged = hasResult && equal(currentResult, value)
      adoptFailed = false
      if (unchanged) {
        return false
      }
      currentResult = value
      hasResult = true
      return true
    }

    // Adopt outside of render, where an equality function's error must not
    // reach the dispatch. Returns whether React has to read the snapshot
    // again: the value changed, or the comparison threw and getSnapshot has
    // to repeat it during render.
    const adoptSafely = (value: R): boolean => {
      try {
        return adopt(value)
      } catch {
        return true
      }
    }

    // Bumped when the component re-renders with a different selector
    // function (e.g., an inline selector closing over changed props).
    // The computed reads it, so bumping forces a re-evaluation with the
    // new closure — otherwise the selector would keep returning the old
    // closure's result until an unrelated store change fired a signal.
    let selectorVersionSignal: ReturnType<typeof signal<number>>
    let selectorComputed: ReturnType<typeof computed<R>>

    const build = () => {
      selectorVersionSignal = signal(0)
      selectorComputed = computed(evaluate)
      built = true
    }

    // Force a fresh evaluation of the computed WITHOUT notifying React.
    // Bumping the version signal dirties the computed; a plain .get()
    // alone would return the cached value. On a selector error the
    // computed records pendingError and yields the SELECTOR_THREW
    // sentinel, which must never replace the last good result.
    const recomputeInPlace = (): void => {
      suppressNotify = true
      try {
        selectorVersionSignal.set(selectorVersionSignal.get() + 1)
        const value = selectorComputed.get()
        if (pendingError === null) {
          adoptSafely(value)
        }
      } finally {
        suppressNotify = false
      }
    }

    const setSelector = (nextSelector: (state: S) => R): void => {
      currentSelector = nextSelector
      if (notifyReact !== null) log?.commitPending.add(checkCommit)

      if (built) {
        // Recompute in place: this runs during render, and getSnapshot
        // picks up the fresh value in the same pass. Scheduling a
        // re-render here would loop forever for selectors that return a
        // new reference on every run.
        // If the new closure threw, getSnapshot rethrows in this render.
        recomputeInPlace()
        return
      }

      // Still in the coarse tier: the registered footprint reflects the
      // OLD closure. Re-probe with the new one and swap the registration
      // — `s => flag ? s.a : s.b` left registered under {a} alone would
      // silently miss every change to b.
      const state = store.getState()
      if (isPlainObject(state)) {
        // A probe throw propagates into this render (stock parity for
        // selector swaps); the old registration stays until a working
        // closure lands.
        const prevUngateable = ungateable
        probe(state as S & object)
        if (ungateable !== prevUngateable || pathsChanged) {
          reregisterCoarse()
        }
        // Not subscribed yet: subscribe() handles registration (and the
        // eager build for ungateable footprints).
      } else {
        // Root became non-plain while never subscribed (a dispatch in
        // the render→subscribe gap) — can't probe it. Don't build during
        // render either (an uncommitted component would orphan the
        // build). Invalidate the snapshot cache so getSnapshot re-runs
        // the NEW closure in this render; subscribe() builds the deep
        // tier on commit.
        ungateable = true
        lastSnapshotState = null
      }
    }

    // Dev-mode selector checks (stability / identity function), matching
    // stock useSelector. They run inside the computed because that is the
    // only place the selector executes. `firstRun` is per hook instance:
    // 'once' means literally once, on the first evaluation — a later
    // render-phase selector swap does NOT re-arm it.
    let firstRun = true
    const runDevModeChecks = (selected: R, proxy: S, rawState: S): void => {
      const { stabilityCheck = 'once', identityFunctionCheck = 'once' } =
        context
      const finalChecks: DevModeChecks = {
        stabilityCheck,
        identityFunctionCheck,
        ...checks,
      }

      if (
        finalChecks.stabilityCheck === 'always' ||
        (finalChecks.stabilityCheck === 'once' && firstRun)
      ) {
        // Re-running the selector against the same proxy registers the
        // same dependencies (idempotent) and returns proxy-consistent
        // values, so === / shallowEqual comparisons behave correctly.
        const isRoot = (selected as unknown) === proxy
        const second = currentSelector(proxy)
        // The user's equality function only ever sees raw state. Stripping
        // a container here still lets the caller depend on what it held.
        const first = untrackResult(selected)
        const toCompare = untrackResult(second)
        if (!(isRoot && second === selected) && !equal(first, toCompare)) {
          let stack: string | undefined = undefined
          try {
            throw new Error()
          } catch (e) {
            stack = (e as Error).stack
          }
          console.warn(
            'Selector ' +
              (currentSelector.name || 'unknown') +
              ' returned a different result when called with the same parameters. This can lead to unnecessary rerenders.' +
              '\nSelectors that return a new reference (such as an object or an array) should be memoized: https://redux.js.org/usage/deriving-data-selectors#optimizing-selectors-with-memoization',
            // `state` is the RAW store state, not the proxy the selector
            // ran against — the warning is user-facing and a tracking
            // proxy in the console would register phantom dependencies
            // for anything the user expanded in devtools.
            {
              state: rawState,
              selected: first,
              selected2: toCompare,
              stack,
            },
          )
        }
      }

      if (
        finalChecks.identityFunctionCheck === 'always' ||
        (finalChecks.identityFunctionCheck === 'once' && firstRun)
      ) {
        if ((selected as unknown) === proxy) {
          let stack: string | undefined = undefined
          try {
            throw new Error()
          } catch (e) {
            stack = (e as Error).stack
          }
          console.warn(
            'Selector ' +
              (currentSelector.name || 'unknown') +
              ' returned the root state when called. With useSignalSelector this component will NEVER re-render, because signal dependencies are only created for the specific paths a selector reads — and this selector read none.' +
              '\nSelect the smallest values your component needs instead of the entire state object.',
            { stack },
          )
        }
      }

      firstRun = false
    }

    // The computed runs the selector through a tracking proxy, which
    // establishes signal dependencies on the paths the selector reads.
    // Intermediate object traversals don't create signal dependencies
    // (avoiding "false sharing" where sibling changes cause re-runs);
    // primitive reads depend on their own paths, and object reads are
    // settled after the selector returns: objects used only for identity
    // (`a === b`) and state objects embedded in the result depend on
    // their own version signals.
    const evaluate = (): R => {
      selectorVersionSignal.get()
      // pendingError reflects the LAST evaluation: a successful re-run
      // clears an earlier error.
      pendingError = null
      // Restored rather than cleared so a nested evaluation hands the
      // tracker back to the one it interrupted.
      const outerTracker = registry.evaluation.tracker
      try {
        const state = store.getState() as S & object
        lastSnapshotState = state
        noteStateRead(state)
        if (counters !== null) counters.trackedEvals++

        const leafTracker = createLeafTracker()
        registry.evaluation.tracker = leafTracker
        const proxy = createTrackingProxy(state, '', registry)
        const result = currentSelector(proxy as S)

        if (process.env.NODE_ENV !== 'production') {
          runDevModeChecks(result, proxy as S, state as S)
        }

        // Deferred reads: collapse complete enumerations onto object
        // version signals, then track identity for leaf objects (read
        // but never traversed, e.g. used only for `===`).
        finalizeDependencies(leafTracker, registry)

        // Strip tracking proxies before the result crosses into React.
        // Everything downstream — equalityFn, getSnapshot, components,
        // dispatch payloads — sees only raw state. Every state object
        // that leaves the selector gets an identity dependency, even if
        // the selector also read fields through it: the component holds
        // the whole object. The root is skipped when nested inside a
        // derived result (only a root returned as the whole result reads
        // the root signal).
        return untrackResult(result, (p) => {
          const path = getProxyPath(p)
          if (path !== undefined && (path !== '' || p === result)) {
            registry.getOrCreate(path, p).get()
          }
        })
      } catch (e) {
        // The selector threw — typically a zombie child whose entity was
        // removed in the same dispatch that will unmount it. The error
        // CANNOT propagate from here: alien-signals evaluates dirty
        // computeds during its flush (checkDirty), so an uncaught throw
        // escapes store.dispatch and skips every remaining component's
        // effect. Record it and yield the sentinel; the effect notifies
        // React and getSnapshot re-evaluates — if a parent unmounts this
        // component first the error dissolves, otherwise it rethrows
        // into the render where an error boundary owns it (matching
        // stock useSelector under React's useSyncExternalStore).
        pendingError = e
        return SELECTOR_THREW as R
      } finally {
        registry.evaluation.tracker = outerTracker
      }
    }

    // Create the alien-signals effect that drives the deep tier: fires
    // when the computed value changes, applies the user's equalityFn,
    // and notifies React. Extracted from subscribe() because promotion
    // from the coarse tier (first coarse hit) also attaches it.
    const attachEffect = (): void => {
      let isFirst = true
      disposeEffect = effect(() => {
        const newValue = selectorComputed.get()

        if (pendingError !== null) {
          // The evaluation threw (newValue is the SELECTOR_THREW
          // sentinel — never adopt it). Notify React so getSnapshot
          // can retry and surface or dissolve the error.
          isFirst = false
          if (!suppressNotify) {
            notifyFromEffect()
          }
          return
        }

        if (isFirst) {
          // First effect run — just establish tracking, don't notify
          isFirst = false
          return
        }

        if (suppressNotify) {
          // Render-phase selector swap (setSelector): adopt the value
          // so the equality baseline is current, but let the ongoing
          // render pick it up via getSnapshot instead of scheduling
          // another render. Equality still applies: this effect runs
          // synchronously inside recomputeInPlace, so skipping the check
          // here would adopt the new reference before recomputeInPlace
          // ever gets to reject it.
          adoptSafely(newValue)
          return
        }

        if (adoptSafely(newValue)) {
          notifyFromEffect()
        }
      })
    }

    // A legacy root renders synchronously here, and hooks that subscribe
    // during that render must not become children of the running effect: it
    // would dispose them on its next run.
    const notifyFromEffect = (): void => {
      if (notifyReact !== null) untracked(notifyReact)
    }

    // Run the selector once through the probe proxy: seeds currentResult
    // and records the coarse footprint (the state paths it read) without
    // building tracking proxies or path signals. Throws propagate to the
    // caller (mount render or selector swap), as in stock useSelector.
    // Returns whether the selected value changed.
    const probe = (state: S & object): boolean => {
      if (counters !== null) counters.probeEvals++
      noteStateRead(state)
      const { value, record } = runProbe(
        state,
        (proxy, record) => {
          const selected = currentSelector(proxy as S)
          if (process.env.NODE_ENV !== 'production') {
            runDevModeChecks(selected, proxy as S, state as S)
          }
          return { value: untrackResult(selected, markEscaped), record }
        },
        probeRecord,
      )
      // A re-probe after a render-phase selector swap keeps the previous
      // reference for equal-but-new results.
      const changed = adoptSafely(value)
      probeRecord = record
      pathsChanged = record.changed
      probePaths = record.root
      ungateable =
        record.root.children === null ||
        record.root.whole ||
        record.enumerated ||
        record.escaped
      probedState = state
      lastSnapshotState = state
      return changed
    }

    // Swap the segment-index registration for the current probe
    // footprint. An ungateable footprint (returns root / enumerates
    // keys) registers a wildcard, hit on every root change.
    const reregisterCoarse = (): void => {
      if (coarseSub === null) return
      registry.segmentIndex.unregister(coarseSub)
      coarseSub = {
        paths: ungateable ? null : probePaths,
        onCoarseHit,
      }
      registry.segmentIndex.register(coarseSub)
    }

    // Coarse wake without promotion: re-run the selector through a fresh
    // probe against current state, adopt the result, and notify React
    // only if it changed. This is the work stock useSelector does per
    // dispatch, plus refreshing the footprint — a selector's top-level
    // reads can depend on state (`s => s.flag ? s.a : s.b`). A throw
    // can't escape here (it would skip the remaining subscribers), so
    // invalidate the snapshot cache and notify: getSnapshot re-runs the
    // selector during render and surfaces or dissolves the error.
    // The caller checks that the root is a plain object (probeable).
    const rerunCoarse = (
      state: S & object,
    ): 'changed' | 'unchanged' | 'threw' => {
      const prevUngateable = ungateable
      let changed: boolean
      try {
        changed = probe(state)
      } catch {
        lastSnapshotState = null
        // The failed run read paths that weren't recorded, so wake on every
        // root change until a run succeeds.
        ungateable = true
        reregisterCoarse()
        notifyReact?.()
        return 'threw'
      }
      if (ungateable !== prevUngateable || pathsChanged) {
        reregisterCoarse()
      }
      if (changed) {
        notifyReact?.()
        return 'changed'
      }
      return 'unchanged'
    }

    // A dispatch changed one of this hook's root segments. Runs
    // synchronously inside the Provider's onStateChange, before
    // notifyNestedSubs.
    //
    // The hook re-runs its selector through a probe (the work stock
    // useSelector does per dispatch) and builds the deep tier only after
    // `promoteAfter` earlier hits left the result unchanged — the case
    // where fine-grained tracking would have skipped the selector run. A
    // hook hit once and then unmounted (a screen switch) never pays for
    // tracking proxies and path signals. The count is checked before this
    // hit's re-run, so promotion always follows at least `promoteAfter`
    // re-runs.
    //
    // Before promoting, the selector runs once against read-only
    // inspectors. If it enumerates a keyed collection (an entity map, a
    // lookup by id), the hook stays coarse for the rest of its mount: it
    // depends on the whole collection, so it re-runs on every change to it
    // in either tier, and a tracked re-run through a proxy per entry costs
    // several times a probe re-run.
    const onCoarseHit = (): void => {
      if (built || notifyReact === null) return
      if (counters !== null) counters.coarseHits++
      const state = store.getState()
      if (!isPlainObject(state)) {
        // A non-plain root can't be probed; build the deep tier, as
        // subscribe() does for one.
        promote(false)
        return
      }
      const ready = !stayCoarse && totalUnchangedHits >= promotion.promoteAfter
      if (counters !== null) counters.coarseReruns++
      const outcome = rerunCoarse(state as S & object)
      if (outcome === 'threw') return
      if (
        ready &&
        promotion.promoteAfter > 0 &&
        selectorEnumeratesCollection(state as S & object, currentSelector)
      ) {
        stayCoarse = true
        if (counters !== null) counters.keptCoarse++
        return
      }
      if (ready) {
        promote(true)
      } else if (outcome === 'unchanged') {
        totalUnchangedHits++
      }
    }

    // Promotion: build the deep tier — evaluate the computed (creating
    // tracking proxies and path signals), attach the driving effect, and
    // notify React if the value actually changed. `afterProbe` means a
    // probe re-run just computed currentResult against this same state
    // and already notified React if it changed.
    const promote = (afterProbe: boolean): void => {
      if (coarseSub !== null) {
        registry.segmentIndex.unregister(coarseSub)
        coarseSub = null
      }
      build()
      if (counters !== null) counters.promotions++
      attachEffect()
      // The effect's first run evaluated the computed (isFirst skip);
      // this read returns the cached value.
      const newValue = selectorComputed.get()
      // On an error (the dispatch that woke us also removed the entity) the
      // effect's first run has already notified React, and getSnapshot
      // retries and surfaces or dissolves it. After a probe the current
      // result is up to date; the tracked result may be a new reference for
      // the same selection, because a memoized selector sees tracking
      // proxies as new inputs.
      if (afterProbe || pendingError !== null) return
      if (adoptSafely(newValue)) {
        notifyReact?.()
      }
    }

    // Runs the selector outside both tiers: nothing it reads is
    // registered. A plain-object root still goes through a probe proxy,
    // so the selector sees the same values and identities as in the
    // tiers (a scan callback gets the shared element proxy, not the raw
    // element).
    const runUnregistered = (state: unknown, select = currentSelector): R =>
      isPlainObject(state)
        ? runProbe(state, (proxy) => untrackResult(select(proxy as S)))
        : untrackResult(select(state as S))

    // --- Mount seeding ---
    // Probe the selector's coarse footprint and seed the initial value.
    // A selector that throws on mount surfaces here, during render —
    // same as stock useSelector.
    //
    // The deep tier is NEVER built during render, even for ungateable
    // footprints. React only calls subscribe for components that commit,
    // so a render-phase build has no owner until then: a component that
    // suspends, a transition render that gets abandoned, or the extra
    // bridge from StrictMode's useMemo double-invoke would orphan the
    // computed and permanently anchor path signals in the registry.
    // Until subscribe builds the deep tier, getSnapshot serves values by
    // running the selector unregistered (see the unbuilt branch below).
    const initialState = store.getState()
    if (isPlainObject(initialState)) {
      probe(initialState as S & object)
    } else {
      // Non-plain root: can't probe it (methods called through a proxy
      // over a Map, Set or class instance would run with the proxy as
      // `this` and lose internal-slot access). getSnapshot's unbuilt path runs
      // the selector on raw state during render (throw-on-mount parity);
      // subscribe() builds the deep tier on commit.
      ungateable = true
    }

    const getSnapshot = (): R => {
      if (built && pendingError !== null) {
        // A previous evaluation threw. Retry against current state:
        // the situation may have resolved (entity restored, or this is
        // a fresh render pass after the parent re-rendered). Clear
        // first — the effect's catch re-sets it if the selector still
        // throws. On rethrow, LEAVE pendingError set so the next
        // getSnapshot (React retries during render after a
        // subscription-phase throw) re-evaluates instead of returning
        // a stale value.
        pendingError = null
        recomputeInPlace()
        if (pendingError !== null) {
          throw pendingError
        }
      }

      // The store moved but nothing has refreshed currentResult yet: an
      // unbuilt hook has no effect watching (render→subscribe gap, or a
      // coarse-tier hook waiting for its Provider notification), and a
      // built hook's listeners may not have been notified (deferred
      // notification, e.g. RTK's autoBatchEnhancer). A render landing in
      // that gap must still see current state, the same way stock
      // useSelector reads store.getState() directly. Recompute with
      // runUnregistered, cached per state ref. When
      // the notification arrives the effect re-evaluates, finds the
      // value equal, and stays quiet. A throw propagates into render —
      // stock parity.
      //
      // The result is untracked even for a non-plain root: a selector can
      // close over values captured during an earlier tracked evaluation
      // (RTK Query's `lastValue` ref holds the previous default result,
      // whose `data` is a tracking proxy when `selectFromResult` is
      // used) and return them. Untrack here as on the tracked path.
      const state = store.getState()
      if (state !== lastSnapshotState || adoptFailed) {
        if (counters !== null) counters.rawEvals++
        noteStateRead(state)
        adopt(runUnregistered(state))
        // Set only on success, so that React's retry after a throw runs the
        // selector again instead of returning the previous value.
        lastSnapshotState = state
      }
      return currentResult
    }

    // One getter per selector. React keeps the one it committed, so a store
    // change reads the selector on screen even if another was rendered since.
    // That selector runs untracked, as in stock useSelector.
    const snapshotGetterFor = (select: (state: S) => R) => {
      let value: R
      let valueState: unknown = null
      return (): R => {
        // Cleared first: a legacy root can render inside this notification.
        const confirming = checkingCommit
        checkingCommit = false
        if (select === currentSelector) {
          if (confirming) {
            log?.commitPending.delete(checkCommit)
            // Tracking covers this selector and has handled the change.
            return currentResult
          }
          value = getSnapshot()
          valueState = lastSnapshotState
          return value
        }
        const state = store.getState()
        if (state !== valueState) {
          if (counters !== null) counters.rawEvals++
          const next = runUnregistered(state, select)
          if (!equal(value, next)) value = next
          valueState = state
        }
        return value
      }
    }

    return {
      subscribe(onStoreChange: () => void): () => void {
        notifyReact = onStoreChange
        if (counters !== null) counters.hooksMounted++
        // React can unsubscribe and re-subscribe without rendering
        // (StrictMode, <Activity>). Checked before the effect is attached,
        // because evaluating the selector updates lastSnapshotState.
        const missedDispatch = built && store.getState() !== lastSnapshotState
        noteStateRead(store.getState())
        let missedChange = false

        if (!built) {
          // A dispatch may have landed between render (probe) and
          // subscribe. Re-probe so the registered footprint and seeded
          // value reflect the state we're subscribing against.
          const state = store.getState()
          if (state !== probedState) {
            if (isPlainObject(state)) {
              try {
                missedChange = probe(state as S & object)
              } catch {
                // The selector threw against the newer state (zombie
                // window). The deep tier's pendingError handling surfaces
                // it (effect notify → getSnapshot rethrow into render).
                ungateable = true
              }
            } else {
              ungateable = true
            }
          }

          if (ungateable) {
            // Can't gate this footprint — build eagerly. On error the
            // computed set pendingError; the effect's first run
            // notifies and getSnapshot rethrows into render.
            // Equality applies before adopting: the probe already
            // seeded currentResult, and a selector that returns a
            // new-but-equal reference must not change the identity
            // React saw during render (that would force an immediate
            // extra re-render at subscribe time).
            build()
            const value = selectorComputed.get()
            if (pendingError === null) {
              adoptSafely(value)
            }
          } else {
            coarseSub = { paths: probePaths, onCoarseHit }
            registry.segmentIndex.register(coarseSub)
            if (
              process.env.NODE_ENV !== 'production' &&
              isPlainObject(probedState)
            ) {
              releasePatternCheck = noteCommittedHook(
                registry,
                probedState as S & object,
                probePaths,
                currentSelector as (state: S & object) => R,
              )
            }
          }
        }

        if (built && disposeEffect === null) {
          attachEffect()
          if (missedDispatch && pendingError === null) {
            // The effect's first run only sets up tracking.
            missedChange = adoptSafely(selectorComputed.get())
          }
        }
        if (missedChange) onStoreChange()

        return () => {
          notifyReact = null
          log?.commitPending.delete(checkCommit)
          log?.earlyReaders.delete(recheck)
          if (counters !== null) counters.hooksUnmounted++
          if (
            process.env.NODE_ENV !== 'production' &&
            releasePatternCheck !== null
          ) {
            releasePatternCheck()
            releasePatternCheck = null
          }
          if (coarseSub !== null) {
            registry.segmentIndex.unregister(coarseSub)
            coarseSub = null
          }
          if (disposeEffect !== null) {
            disposeEffect()
            disposeEffect = null
          }
        }
      },

      getSnapshot: snapshotGetterFor(selector),

      // Hydration snapshot. `<SignalProvider serverState>` records the
      // state the server rendered against; the client store may already
      // have moved on, and returning its current value would produce a
      // hydration mismatch. Runs the selector against the server state
      // with runUnregistered — no signals, nothing to register — and
      // caches per server-state reference so repeated calls in one
      // hydration pass return an identical result.
      getServerSnapshot(): R {
        const { getServerState } = context
        if (getServerState === undefined) {
          return getSnapshot()
        }
        const state = getServerState()
        if (state !== lastServerState) {
          lastServerState = state
          serverResult = runUnregistered(state)
        }
        return serverResult as R
      },

      update(
        next: (state: S) => R,
        nextEqual: EqualityFn<R>,
        nextChecks: Partial<DevModeChecks>,
        nextContext: SignalContextValue<S>,
      ) {
        const equalChanged = equal !== nextEqual
        equal = nextEqual
        checks = nextChecks
        context = nextContext
        if (currentSelector !== next) {
          // React rechecks after commit when the snapshot getter changes,
          // including a store update in a layout effect before subscription.
          this.getSnapshot = snapshotGetterFor(next)
          setSelector(next)
        } else if (equalChanged) {
          // The previous function may have hidden a change that this one
          // reports, so getSnapshot has to select and compare again.
          lastSnapshotState = null
        }
      },
    }
  }, [store, registry])

  bridge.update(selector, equalityFn, devModeChecks, reduxContext)

  const selectedState = React.useSyncExternalStore(
    bridge.subscribe,
    bridge.getSnapshot,
    bridge.getServerSnapshot,
  )

  React.useDebugValue(selectedState)

  return selectedState
}

/**
 * The signal-based `useSignalSelector` hook, including the `withTypes`
 * helper for creating a pre-typed version:
 *
 * ```ts
 * import { unstable_useSignalSelector as useSignalSelector } from 'react-redux'
 *
 * export const useAppSignalSelector = useSignalSelector.withTypes<RootState>()
 * ```
 */
export interface UseSignalSelector<StateType = unknown> {
  <TState extends StateType = StateType, Selected = unknown>(
    selector: (state: TState) => Selected,
    equalityFnOrOptions?:
      | EqualityFn<NoInfer<Selected>>
      | UseSelectorOptions<NoInfer<Selected>>,
  ): Selected

  withTypes: <
    OverrideStateType extends StateType,
  >() => UseSignalSelector<OverrideStateType>
}

/**
 * Hook factory, which creates a `useSignalSelector` hook bound to a given
 * context. Mirrors stock `createSelectorHook`.
 *
 * The context must be provided by a `<SignalProvider context={...}>` —
 * the returned hook validates that the context value carries the signal
 * registry.
 *
 * @param context - Context passed to your `<SignalProvider>`.
 * @returns A `useSignalSelector` hook bound to the given context.
 */
export function createSignalSelectorHook(
  context: Context<ReactReduxContextValue<any, any> | null> = ReactReduxContext,
): UseSignalSelector {
  const useBoundSignalContext =
    context === ReactReduxContext
      ? useSignalContext
      : createSignalContextHook(context)

  const useSignalSelectorBound = <S, R>(
    selector: (state: S) => R,
    equalityFnOrOptions: EqualityFn<R> | UseSelectorOptions<R> = {},
  ): R =>
    useSignalSelectorImpl(selector, equalityFnOrOptions, useBoundSignalContext)

  const boundHook = Object.assign(useSignalSelectorBound, {
    withTypes: () => boundHook,
  }) as UseSignalSelector

  return boundHook
}

export const useSignalSelector = /* @__PURE__ */ createSignalSelectorHook()
