import { mkdirSync, writeFileSync } from 'node:fs'
import {
  createElement as h,
  memo,
  type ComponentType,
  type ReactNode,
} from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { legacy_createStore, type Reducer, type Store } from 'redux'
import { createSelector } from 'reselect'
import { describe, it } from 'vitest'
import {
  Provider as StockProvider,
  shallowEqual,
  useSelector as stockUseSelector,
} from '../../../src/index'
import { counters } from '../../../src/signals/counters'
import { SignalProvider, useSignalSelector } from '../../../src/signals/index'

type UseSel = <S, R>(
  selector: (state: S) => R,
  equalityFn?: (a: R, b: R) => boolean,
) => R

interface Arm {
  name: string
  signals: boolean
  globals: Record<string, unknown>
}

const GLOBAL_KEYS = [
  '__REACT_REDUX_SIGNALS_PROMOTE_AFTER__',
  '__REACT_REDUX_SIGNALS_PROMOTE_CAP__',
  '__REACT_REDUX_SIGNALS_COARSE_ONLY__',
]

const ALL_ARMS: Arm[] = [
  { name: 'stock', signals: false, globals: {} },
  { name: 'signals', signals: true, globals: {} },
  {
    name: 'cap10',
    signals: true,
    globals: { __REACT_REDUX_SIGNALS_PROMOTE_CAP__: 10 },
  },
  {
    name: 'coarse',
    signals: true,
    globals: { __REACT_REDUX_SIGNALS_COARSE_ONLY__: true },
  },
]
const ARMS = process.env.PERF_ARMS
  ? ALL_ARMS.filter((a) => process.env.PERF_ARMS!.split(',').includes(a.name))
  : ALL_ARMS
const ROUNDS = Number(process.env.PERF_ROUNDS ?? 2)
const OUT_DIR = process.env.PERF_OUT ?? 'D:/tmp/chatbench/micro'

const applyArm = (arm: Arm) => {
  const g = globalThis as Record<string, unknown>
  for (const key of GLOBAL_KEYS) delete g[key]
  Object.assign(g, arm.globals)
}

const resetCounters = () => {
  if (counters === null) return
  for (const key of Object.keys(counters) as (keyof typeof counters)[])
    counters[key] = 0
}

const seeded = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0
  return seed / 2 ** 32
}

interface Sample {
  [label: string]: number[]
}

interface Harness<S> {
  store: Store<S>
  timed(label: string, action: { type: string; [k: string]: unknown }): void
}

function runShape<S>(
  shapeName: string,
  reducer: Reducer<S>,
  makeApp: (useSel: UseSel) => ComponentType,
  drive: (harness: Harness<S>, random: () => number) => void,
) {
  const results: Record<string, { samples: Sample[]; counters: object[] }> = {}
  for (let round = 0; round < ROUNDS; round++) {
    const order = round % 2 === 0 ? ARMS : [...ARMS].reverse()
    for (const arm of order) {
      applyArm(arm)
      resetCounters()
      const store = legacy_createStore(reducer)
      const useSel = (
        arm.signals ? useSignalSelector : stockUseSelector
      ) as UseSel
      const App = makeApp(useSel)
      const Provider = (
        arm.signals ? SignalProvider : StockProvider
      ) as ComponentType<{
        store: Store<S>
        children: ReactNode
      }>
      const container = document.createElement('div')
      document.body.appendChild(container)
      const errors: unknown[] = []
      // React 18's types lack the error callbacks React 19 added, so the
      // options go through a variable to skip the excess property check.
      const pushError = (error: unknown) => {
        errors.push(error)
      }
      const rootOptions = {
        onUncaughtError: pushError,
        onCaughtError: pushError,
        onRecoverableError: pushError,
      }
      const root = createRoot(container, rootOptions)
      const failOnError = () => {
        if (errors.length > 0) throw errors[0]
      }
      const sample: Sample = {}
      const record = (label: string, ms: number) =>
        (sample[label] ??= []).push(ms)
      let t = performance.now()
      flushSync(() => root.render(h(Provider, { store, children: h(App) })))
      record('mount', performance.now() - t)
      failOnError()
      drive(
        {
          store,
          timed(label, action) {
            t = performance.now()
            flushSync(() => store.dispatch(action))
            record(label, performance.now() - t)
            failOnError()
          },
        },
        seeded(42),
      )
      root.unmount()
      container.remove()
      const entry = (results[arm.name] ??= { samples: [], counters: [] })
      entry.samples.push(sample)
      entry.counters.push(counters === null ? {} : { ...counters })
    }
  }

  const labels = [
    ...new Set(
      Object.values(results).flatMap((r) => r.samples.flatMap(Object.keys)),
    ),
  ]
  const mean = (xs: number[]) =>
    xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length)
  const table: Record<string, Record<string, string>> = {}
  const summary: Record<string, Record<string, number>> = {}
  for (const [arm, r] of Object.entries(results)) {
    const row: Record<string, number> = {}
    let total = 0
    let dispatches = 0
    for (const label of labels) {
      const all = r.samples.flatMap((s) => s[label] ?? [])
      row[label] = mean(all)
      if (label !== 'mount') {
        total += all.reduce((a, b) => a + b, 0)
        dispatches += all.length
      }
    }
    row['total/run'] = total / r.samples.length
    row['ms/dispatch'] = total / Math.max(1, dispatches)
    const c = r.counters[0] as Record<string, number>
    const perRun = (k: string) => c[k] ?? 0
    row.trackedEvals = perRun('trackedEvals')
    row.probeEvals = perRun('probeEvals')
    row.promotions = perRun('promotions')
    row.keptCoarse = perRun('keptCoarse')
    summary[arm] = row
    table[arm] = Object.fromEntries(
      Object.entries(row).map(([k, v]) => [
        k,
        Number.isInteger(v) ? String(v) : v.toFixed(2),
      ]),
    )
  }
  console.log(
    `\n=== ${shapeName} (${ROUNDS} rounds, NODE_ENV=${process.env.NODE_ENV}) ===`,
  )
  console.table(table)
  mkdirSync(OUT_DIR, { recursive: true })
  writeFileSync(
    `${OUT_DIR}/${shapeName}.json`,
    JSON.stringify({ summary, results }, null, 1),
  )
}

// ---------------------------------------------------------------------------
// Ticker: many long-lived rows, each hit by every dispatch's coarse key, few
// of them actually change.

interface TickerState {
  prices: { byId: Record<string, { price: number }> }
  ticks: number
}
const TICKER_ROWS = 3000
const tickerInit = (): TickerState => {
  const byId: Record<string, { price: number }> = {}
  for (let i = 0; i < TICKER_ROWS; i++) byId[`s${i}`] = { price: i }
  return { prices: { byId }, ticks: 0 }
}
const tickerReducer: Reducer<TickerState> = (state = tickerInit(), action) => {
  if (action.type !== 'tick') return state
  const byId = { ...state.prices.byId }
  for (const id of (action as unknown as { ids: string[] }).ids)
    byId[id] = { price: byId[id].price + 1 }
  return { prices: { byId }, ticks: state.ticks + 1 }
}
const tickerApp = (useSel: UseSel) => {
  const Row = memo(({ id }: { id: string }) => {
    const price = useSel((s: TickerState) => s.prices.byId[id].price)
    return h('li', null, price)
  })
  const ids = Array.from({ length: TICKER_ROWS }, (_, i) => `s${i}`)
  return () =>
    h(
      'ul',
      null,
      ids.map((id) => h(Row, { key: id, id })),
    )
}

// ---------------------------------------------------------------------------
// Sidebar: persistent rows whose selector enumerates the mentions map and
// reads members' presence; hit by mention, presence and message dispatches;
// the whole sidebar remounts every fourth cycle.

interface SidebarState {
  channels: {
    byId: Record<string, { name: string; memberIds: string[]; lastAt: number }>
  }
  users: { byId: Record<string, { name: string }> }
  presence: Record<string, boolean>
  mentions: Record<string, { channelId: string }>
  unread: Record<string, number>
  messages: Record<string, number>
  ui: { current: string; sidebar: boolean }
}
const CHANNELS = 1500
const USERS = 2000
const sidebarInit = (): SidebarState => {
  const random = seeded(7)
  const byId: SidebarState['channels']['byId'] = {}
  for (let c = 0; c < CHANNELS; c++) {
    byId[`c${c}`] = {
      name: `channel ${c}`,
      memberIds: Array.from(
        { length: 5 },
        () => `u${Math.floor(random() * USERS)}`,
      ),
      lastAt: 0,
    }
  }
  const users: SidebarState['users']['byId'] = {}
  const presence: Record<string, boolean> = {}
  for (let u = 0; u < USERS; u++) {
    users[`u${u}`] = { name: `user ${u}` }
    presence[`u${u}`] = random() < 0.5
  }
  const mentions: SidebarState['mentions'] = {}
  for (let m = 0; m < 300; m++)
    mentions[`m${m}`] = { channelId: `c${Math.floor(random() * CHANNELS)}` }
  return {
    channels: { byId },
    users: { byId: users },
    presence,
    mentions,
    unread: {},
    messages: {},
    ui: { current: 'c0', sidebar: true },
  }
}
const touchChannel = (
  state: SidebarState,
  id: string,
): SidebarState['channels'] => ({
  byId: {
    ...state.channels.byId,
    [id]: {
      ...state.channels.byId[id],
      lastAt: state.channels.byId[id].lastAt + 1,
    },
  },
})
let mentionSeq = 1000
const sidebarReducer: Reducer<SidebarState> = (
  state = sidebarInit(),
  action,
) => {
  const a = action as unknown as { type: string; id: string; mention: boolean }
  switch (a.type) {
    case 'switch': {
      const mentions = { ...state.mentions }
      for (const [k, m] of Object.entries(mentions))
        if (m.channelId === a.id) delete mentions[k]
      return {
        ...state,
        mentions,
        unread: { ...state.unread, [a.id]: 0 },
        ui: { ...state.ui, current: a.id },
      }
    }
    case 'current':
      return {
        ...state,
        channels: touchChannel(state, state.ui.current),
        messages: {
          ...state.messages,
          [state.ui.current]: (state.messages[state.ui.current] ?? 0) + 1,
        },
      }
    case 'background':
      return {
        ...state,
        channels: touchChannel(state, a.id),
        unread: { ...state.unread, [a.id]: (state.unread[a.id] ?? 0) + 1 },
        mentions: a.mention
          ? { ...state.mentions, [`m${mentionSeq++}`]: { channelId: a.id } }
          : state.mentions,
      }
    case 'presence':
      return {
        ...state,
        presence: { ...state.presence, [a.id]: !state.presence[a.id] },
      }
    case 'sidebar':
      return { ...state, ui: { ...state.ui, sidebar: !state.ui.sidebar } }
    default:
      return state
  }
}
const selectRowView = (s: SidebarState, id: string) => {
  const ch = s.channels.byId[id]
  let online = 0
  for (const u of ch.memberIds) if (s.presence[u]) online++
  let mentions = 0
  for (const m of Object.values(s.mentions)) if (m.channelId === id) mentions++
  const names = ch.memberIds.slice(0, 3).map((u) => s.users.byId[u].name)
  return {
    name: ch.name,
    online,
    mentions,
    names: names.join(', '),
    unread: s.unread[id] ?? 0,
  }
}
const makeSelectMentionCounts = () =>
  createSelector([(s: SidebarState) => s.mentions], (mentions) => {
    const counts: Record<string, number> = {}
    for (const m of Object.values(mentions))
      counts[m.channelId] = (counts[m.channelId] ?? 0) + 1
    return counts
  })
const selectRowViewWithoutMentions = (s: SidebarState, id: string) => {
  const ch = s.channels.byId[id]
  let online = 0
  for (const u of ch.memberIds) if (s.presence[u]) online++
  const names = ch.memberIds.slice(0, 3).map((u) => s.users.byId[u].name)
  return {
    name: ch.name,
    online,
    names: names.join(', '),
    unread: s.unread[id] ?? 0,
  }
}
type SidebarVariant = 'enumerate' | 'memo' | 'split'
const sidebarApp = (variant: SidebarVariant) => (useSel: UseSel) => {
  const selectCounts = makeSelectMentionCounts()
  const useRowView = (id: string) => {
    if (variant === 'enumerate')
      return useSel((s: SidebarState) => selectRowView(s, id), shallowEqual)
    if (variant === 'memo') {
      return useSel(
        (s: SidebarState) => ({
          ...selectRowViewWithoutMentions(s, id),
          mentions: selectCounts(s)[id] ?? 0,
        }),
        shallowEqual,
      )
    }
    const view = useSel(
      (s: SidebarState) => selectRowViewWithoutMentions(s, id),
      shallowEqual,
    )
    const mentions = useSel((s: SidebarState) => selectCounts(s)[id] ?? 0)
    return { ...view, mentions }
  }
  const Row = memo(({ id }: { id: string }) => {
    const view = useRowView(id)
    const current = useSel((s: SidebarState) => s.ui.current === id)
    return h(
      'li',
      { className: current ? 'cur' : '' },
      view.name,
      view.online,
      view.mentions,
      view.unread,
    )
  })
  const ids = Array.from({ length: CHANNELS }, (_, i) => `c${i}`)
  const Sidebar = () =>
    h(
      'ul',
      null,
      ids.map((id) => h(Row, { key: id, id })),
    )
  return () => {
    const visible = useSel((s: SidebarState) => s.ui.sidebar)
    return visible ? h(Sidebar) : null
  }
}

// ---------------------------------------------------------------------------
// Pane: a channel's message list remounts on every switch; every message
// (current or background) changes the top-level `messages` key that every
// row reads.

interface PaneState {
  messages: { byId: Record<string, { author: string; text: string }> }
  lists: Record<string, string[]>
  users: { byId: Record<string, { name: string }> }
  ui: { current: string }
}
const PANE_CHANNELS = 10
const PANE_SIZE = 600
const paneInit = (): PaneState => {
  const byId: PaneState['messages']['byId'] = {}
  const lists: Record<string, string[]> = {}
  const users: PaneState['users']['byId'] = {}
  for (let u = 0; u < 200; u++) users[`u${u}`] = { name: `user ${u}` }
  for (let c = 0; c < PANE_CHANNELS; c++) {
    lists[`c${c}`] = []
    for (let m = 0; m < PANE_SIZE; m++) {
      const id = `c${c}m${m}`
      byId[id] = { author: `u${(m * 7 + c) % 200}`, text: `message ${m}` }
      lists[`c${c}`].push(id)
    }
  }
  return {
    messages: { byId },
    lists,
    users: { byId: users },
    ui: { current: 'c0' },
  }
}
let paneSeq = 0
const paneReducer: Reducer<PaneState> = (state = paneInit(), action) => {
  const a = action as unknown as { type: string; id: string }
  switch (a.type) {
    case 'switch':
      return { ...state, ui: { current: a.id } }
    case 'message': {
      const id = `new${paneSeq++}`
      return {
        ...state,
        messages: {
          byId: { ...state.messages.byId, [id]: { author: 'u1', text: 'new' } },
        },
        lists: { ...state.lists, [a.id]: [...state.lists[a.id], id] },
      }
    }
    default:
      return state
  }
}
const paneApp = (useSel: UseSel) => {
  const Row = memo(({ id }: { id: string }) => {
    const text = useSel((s: PaneState) => {
      const m = s.messages.byId[id]
      return `${s.users.byId[m.author].name}: ${m.text}`
    })
    return h('li', null, text)
  })
  const Pane = ({ channel }: { channel: string }) => {
    const ids = useSel((s: PaneState) => s.lists[channel])
    return h(
      'ul',
      null,
      ids.map((id) => h(Row, { key: id, id })),
    )
  }
  return () => {
    const current = useSel((s: PaneState) => s.ui.current)
    return h(Pane, { key: current, channel: current })
  }
}

describe('promotion policy microbenchmarks', () => {
  it('ticker', () => {
    runShape('ticker', tickerReducer, tickerApp, ({ timed }, random) => {
      for (let d = 0; d < 200; d++) {
        const ids = Array.from(
          { length: 20 },
          () => `s${Math.floor(random() * TICKER_ROWS)}`,
        )
        timed(d < 5 ? `tick${d}` : 'tick', { type: 'tick', ids })
      }
    })
  })

  it.each<SidebarVariant>(['enumerate', 'memo', 'split'])(
    'sidebar %s',
    (variant) => {
      const shapeName =
        variant === 'enumerate' ? 'sidebar' : `sidebar-${variant}`
      runShape(
        shapeName,
        sidebarReducer,
        sidebarApp(variant),
        ({ timed }, random) => {
          const pick = () => `c${Math.floor(random() * CHANNELS)}`
          for (let cycle = 0; cycle < 16; cycle++) {
            timed('switch', { type: 'switch', id: pick() })
            for (let i = 0; i < 3; i++) timed('current', { type: 'current' })
            for (let i = 0; i < 4; i++) {
              const mention = random() < 0.3
              timed(mention ? 'mention' : 'background', {
                type: 'background',
                id: pick(),
                mention,
              })
            }
            timed('presence', {
              type: 'presence',
              id: `u${Math.floor(random() * USERS)}`,
            })
            if (cycle % 4 === 3) {
              timed('hide', { type: 'sidebar' })
              timed('show', { type: 'sidebar' })
            }
          }
        },
      )
    },
  )

  it('pane', () => {
    runShape('pane', paneReducer, paneApp, ({ timed }, random) => {
      for (let cycle = 0; cycle < 20; cycle++) {
        const channel = `c${(cycle + 1) % PANE_CHANNELS}`
        timed('switch', { type: 'switch', id: channel })
        for (let i = 0; i < 8; i++) {
          const background = random() < 0.25
          const label = background
            ? 'background'
            : i === 0
              ? 'msg1'
              : i === 1
                ? 'msg2'
                : 'later'
          timed(label, {
            type: 'message',
            id: background ? `c${(cycle + 5) % PANE_CHANNELS}` : channel,
          })
        }
      }
    })
  })
})
