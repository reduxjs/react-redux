import { createSelector } from '@reduxjs/toolkit'
import { describe, it, expect } from 'vitest'
import type { CoarseSub } from '../../../src/signals/segmentIndex'
import { createSegmentIndex } from '../../../src/signals/segmentIndex'
import type { ProbeRecord, RecNode } from '../../../src/signals/probeProxy'
import { markEscaped, runProbe } from '../../../src/signals/probeProxy'
import { alienEngine } from '../../../src/signals/engine'
import { reconcileState } from '../../../src/signals/diff'
import { unwrap } from '../../../src/signals/proxyIdentity'
import { untrackResult } from '../../../src/signals/untrack'
import { createRegistry } from '../helpers/registry'

// Builds a path tree from dotted specs: 'a.b' is a leaf read of a.b,
// 'a.b*' marks a.b as read whole.
function paths(...specs: string[]): RecNode {
  const root: RecNode = { children: null, whole: false }
  for (const spec of specs) {
    const whole = spec.endsWith('*')
    let node = root
    for (const key of (whole ? spec.slice(0, -1) : spec).split('.')) {
      node.children ??= new Map()
      let child = node.children.get(key)
      if (child === undefined) {
        child = { children: null, whole: false }
        node.children.set(key, child)
      }
      node = child
    }
    if (whole) node.whole = true
  }
  return root
}

// The registered paths of a record, in the same notation as paths().
function footprint(rec: RecNode, prefix = ''): string[] {
  const out: string[] = []
  for (const [key, child] of rec.children ?? []) {
    const path = prefix + key
    if (child.whole) out.push(`${path}*`)
    else if (child.children === null) out.push(path)
    else out.push(...footprint(child, `${path}.`))
  }
  return out.sort()
}

function probeRun<S extends object, R>(
  state: S,
  selector: (proxy: S) => R,
): { value: R; record: ProbeRecord } {
  return runProbe(state, (proxy, record) => ({
    value: untrackResult(selector(proxy), markEscaped),
    record,
  }))
}

function makeSub(paths: RecNode | null): CoarseSub & { hits: number } {
  const sub: CoarseSub & { hits: number } = {
    paths,
    hits: 0,
    onCoarseHit() {
      sub.hits++
    },
  }
  return sub
}

describe('SegmentIndex', () => {
  const prev = { a: { v: 1, w: 1 }, b: { v: 1 }, c: { v: 1 } }

  it('collects subs whose paths changed', () => {
    const index = createSegmentIndex()
    const subA = makeSub(paths('a.v'))
    const subB = makeSub(paths('b.v'))
    const subAB = makeSub(paths('a.v', 'b.v'))
    index.register(subA)
    index.register(subB)
    index.register(subAB)

    const next = { ...prev, a: { v: 2, w: 1 } }
    const hits = index.collect(prev, next)
    expect(hits).toEqual(expect.arrayContaining([subA, subAB]))
    expect(hits).toHaveLength(2)
    expect(index.collect(prev, { ...prev, c: { v: 2 } })).toHaveLength(0)
  })

  it('skips subs whose path is unchanged inside a changed parent', () => {
    const index = createSegmentIndex()
    const subV = makeSub(paths('a.v'))
    const subW = makeSub(paths('a.w'))
    index.register(subV)
    index.register(subW)

    const hits = index.collect(prev, { ...prev, a: { v: 1, w: 2 } })
    expect(hits).toEqual([subW])
  })

  it('walks into deeply nested paths', () => {
    const index = createSegmentIndex()
    const sub = makeSub(paths('x.y.z'))
    index.register(sub)
    const p = { x: { y: { z: 1, other: 1 } } }

    expect(index.collect(p, { x: { y: { z: 1, other: 2 } } })).toHaveLength(0)
    expect(index.collect(p, { x: { y: { z: 2, other: 1 } } })).toEqual([sub])
  })

  it('dedupes a sub matched by multiple changed paths', () => {
    const index = createSegmentIndex()
    const subAB = makeSub(paths('a.v', 'b.v'))
    index.register(subAB)

    expect(
      index.collect(prev, { ...prev, a: { v: 2, w: 1 }, b: { v: 2 } }),
    ).toHaveLength(1)
  })

  it('collects a path added with an undefined value', () => {
    const index = createSegmentIndex()
    const sub = makeSub(paths('a.missing'))
    index.register(sub)

    expect(
      index.collect(prev, { ...prev, a: { v: 1, w: 1, missing: undefined } }),
    ).toEqual([sub])
  })

  it('collects a deleted path', () => {
    const index = createSegmentIndex()
    const sub = makeSub(paths('a.w'))
    index.register(sub)

    expect(index.collect(prev, { ...prev, a: { v: 1 } })).toEqual([sub])
  })

  it('collects every path below a parent replaced by a non-object', () => {
    const index = createSegmentIndex()
    const deep = makeSub(paths('x.y.z'))
    const other = makeSub(paths('x.q'))
    index.register(deep)
    index.register(other)
    const p = { x: { y: { z: 1 }, q: 1 } }

    expect(index.collect(p, { x: 5 })).toEqual(
      expect.arrayContaining([deep, other]),
    )
    expect(index.collect(p, { x: { y: [1], q: 1 } })).toEqual([deep])
    expect(index.collect(p, { x: null })).toHaveLength(2)
  })

  it('skips a path whose value is unchanged under a replaced parent', () => {
    const index = createSegmentIndex()
    const sub = makeSub(paths('x.y.z'))
    index.register(sub)

    expect(
      index.collect({ x: { y: { z: 1 } } }, { x: { y: { z: 1 } } }),
    ).toHaveLength(0)
  })

  it('collects a whole-read path for any change below it', () => {
    const index = createSegmentIndex()
    const whole = makeSub(paths('a*'))
    const leaf = makeSub(paths('a.v'))
    index.register(whole)
    index.register(leaf)

    expect(index.collect(prev, { ...prev, a: { v: 1, w: 2 } })).toEqual([
      whole,
    ])
  })

  it('treats an array as a leaf: any new array reference is a change', () => {
    const index = createSegmentIndex()
    const sub = makeSub(paths('list'))
    index.register(sub)
    const p = { list: [1, 2] }

    expect(index.collect(p, { list: [1, 2] })).toEqual([sub])
    expect(index.collect(p, { list: p.list })).toHaveLength(0)
  })

  it('returns every registered sub for a non-plain root', () => {
    const index = createSegmentIndex()
    index.register(makeSub(paths('a.v')))
    index.register(makeSub(null))

    expect(index.collect(new Map(), new Map())).toHaveLength(2)
  })

  it('collects wildcard subs for any change', () => {
    const index = createSegmentIndex()
    const sub = makeSub(paths('a.v'))
    const wildcard = makeSub(null)
    index.register(sub)
    index.register(wildcard)

    expect(index.collect(prev, { ...prev, c: { v: 2 } })).toEqual([wildcard])
  })

  it('registers a sub with no reads as a wildcard', () => {
    const index = createSegmentIndex()
    const sub = makeSub(paths())
    index.register(sub)

    expect(index.collect(prev, { ...prev })).toEqual([sub])
  })

  it('unregister removes a sub and is idempotent', () => {
    const index = createSegmentIndex()
    const subA = makeSub(paths('a.v', 'b.v'))
    index.register(subA)
    expect(index.size()).toBe(1)

    index.unregister(subA)
    expect(index.size()).toBe(0)
    expect(
      index.collect(prev, { ...prev, a: { v: 2 }, b: { v: 2 } }),
    ).toHaveLength(0)

    // Second unregister is a no-op, not an error.
    index.unregister(subA)
    expect(index.size()).toBe(0)
  })

  it('a sub can unregister itself during onCoarseHit without breaking iteration', () => {
    const index = createSegmentIndex()
    const order: string[] = []
    for (const name of ['one', 'two', 'three']) {
      const sub: CoarseSub = {
        paths: paths('a.v'),
        onCoarseHit() {
          order.push(name)
          index.unregister(sub)
        },
      }
      index.register(sub)
    }

    for (const hit of index.collect(prev, { ...prev, a: { v: 2 } })) {
      hit.onCoarseHit()
    }

    expect(order).toEqual(['one', 'two', 'three'])
    expect(index.size()).toBe(0)
  })

  it('re-registering a sub with different paths replaces the old registration', () => {
    const index = createSegmentIndex()
    const sub = makeSub(paths('a.v'))
    index.register(sub)
    index.unregister(sub)
    sub.paths = paths('b.v')
    index.register(sub)

    expect(index.collect(prev, { ...prev, a: { v: 2 } })).toHaveLength(0)
    expect(index.collect(prev, { ...prev, b: { v: 2 } })).toEqual([sub])
    expect(index.size()).toBe(1)
  })

  it('unregisters the paths that were registered even if the tree changed since', () => {
    const index = createSegmentIndex()
    const tree = paths('a.v', 'b.v')
    const sub = makeSub(tree)
    const other = makeSub(paths('a.w'))
    index.register(sub)
    index.register(other)
    tree.children!.delete('a')
    tree.children!.set('c', { children: null, whole: false })

    index.unregister(sub)

    expect(index.collect(prev, { ...prev, b: { v: 2 } })).toHaveLength(0)
    expect(
      index.collect(prev, { ...prev, a: { v: 2, w: 2 }, c: { v: 2 } }),
    ).toEqual([other])
    index.unregister(other)
    expect(index.collect(prev, { ...prev, a: { v: 2, w: 2 } })).toHaveLength(0)
  })
})

describe('runProbe', () => {
  const state = Object.freeze({
    a: Object.freeze({ value: 1 }),
    b: Object.freeze({ value: 2, nested: Object.freeze({ deep: 3 }) }),
    list: Object.freeze([1, 2, 3]),
  })

  it('records full read paths and reads through to raw values', () => {
    const { value, record } = probeRun(state, (s) => s.b.nested.deep)

    expect(value).toBe(3)
    expect(footprint(record.root)).toEqual(['b.nested.deep'])
    expect(record.enumerated).toBe(false)
    expect(record.escaped).toBe(false)
  })

  it('records only the paths actually read, with arrays as whole subtrees', () => {
    const { record } = probeRun(state, (s) => [s.a.value, s.list.length])

    expect(footprint(record.root)).toEqual(['a.value', 'list*'])
  })

  it('in production, returns arrays of primitives raw and keeps object elements proxied', () => {
    const items = Object.freeze([Object.freeze({ id: 1 })])
    const mixed = Object.freeze({ list: state.list, items, pick: items[0] })
    const env = process.env.NODE_ENV
    process.env.NODE_ENV = 'production'
    try {
      const { value, record } = probeRun(mixed, (s) => [
        s.list === mixed.list,
        s.items === mixed.items,
        s.items[0] === s.pick,
      ])

      expect(value).toEqual([true, false, true])
      expect(footprint(record.root)).toEqual(['items*', 'list*', 'pick'])
    } finally {
      process.env.NODE_ENV = env
    }
  })

  it('records a read that stops at an object as a leaf', () => {
    const { record } = probeRun(state, (s) => s.b !== undefined)

    expect(footprint(record.root)).toEqual(['b'])
  })

  it("records paths for 'in' checks, including missing keys", () => {
    const { value, record } = probeRun(state, (s) => [
      'value' in s.a,
      'missing' in s.b,
      'gone' in s,
    ])

    expect(value).toEqual([true, false, false])
    expect(footprint(record.root)).toEqual(['a.value', 'b.missing', 'gone'])
  })

  it('records paths for hasOwnProperty checks', () => {
    const { record } = probeRun(state, (s) =>
      Object.prototype.hasOwnProperty.call(s.b, 'value'),
    )

    expect(footprint(record.root)).toEqual(['b.value'])
  })

  it('flags root enumeration (Object.keys, spread)', () => {
    expect(probeRun(state, (s) => Object.keys(s)).record.enumerated).toBe(true)
    const spread = probeRun(state, (s) => ({ ...s }))
    expect(spread.record.enumerated).toBe(true)
    expect(spread.value.a).toBe(state.a)
  })

  // Enumeration marks objects raw module-wide, so each scan test builds
  // its own state instead of sharing `state` with the other tests.
  describe('nested enumeration', () => {
    const makeState = () =>
      Object.freeze({
        a: Object.freeze({ value: 1 }),
        b: Object.freeze({ value: 2, nested: Object.freeze({ deep: 3 }) }),
      })

    it('records the enumerated object as a whole read and returns its children raw afterwards', () => {
      const scanned = makeState()
      let firstB: unknown
      const first = probeRun(scanned, (s) => {
        firstB = s.b
        return [s.a.value, Object.values(s.b)]
      })

      expect(first.value).toEqual([1, [2, scanned.b.nested]])
      expect(first.record.enumerated).toBe(false)
      expect(footprint(first.record.root)).toEqual(['a.value', 'b*'])

      // The enumerated object keeps its proxy, so reselect inputs that
      // cached it still match.
      const second = probeRun(scanned, (s) => [
        s.b === firstB,
        s.b.nested === scanned.b.nested,
        s.b.nested.deep,
      ])
      expect(second.value).toEqual([true, true, 3])
      expect(footprint(second.record.root)).toEqual(['b.nested*'])
    })

    it('returns an enumerated keyed collection raw afterwards', () => {
      const scanned = Object.freeze({
        byId: Object.freeze({
          m1: Object.freeze({ x: 1 }),
          m2: Object.freeze({ x: 2 }),
        }),
      })
      probeRun(scanned, (s) => Object.values(s.byId).length)

      const { value, record } = probeRun(scanned, (s) => [
        s.byId === scanned.byId,
        s.byId.m1 === scanned.byId.m1,
      ])
      expect(value).toEqual([true, true])
      expect(footprint(record.root)).toEqual(['byId*'])
    })

    it('returns descendants of an enumerated object raw from any path', () => {
      const shared = Object.freeze({ v: 1 })
      const scanned = Object.freeze({
        a: Object.freeze({ k: shared }),
        b: Object.freeze({ k: shared }),
      })
      probeRun(scanned, (s) => Object.keys(s.a).length)

      const { value, record } = probeRun(scanned, (s) => s.b.k === shared)
      expect(value).toBe(true)
      expect(footprint(record.root)).toEqual(['b.k*'])
    })

    it('keeps the proxy of an object read before the enumeration in the same run', () => {
      const scanned = Object.freeze({
        a: Object.freeze({
          m1: Object.freeze({ x: 1 }),
          m2: Object.freeze({ x: 2 }),
        }),
      })
      const { value, record } = probeRun(scanned, (s) => {
        const m1 = s.a.m1
        return Object.values(s.a).includes(m1)
      })

      expect(value).toBe(true)
      expect(footprint(record.root)).toEqual(['a*'])
    })

    describe('memoized selectors across the enumeration', () => {
      const makeMemoState = () =>
        Object.freeze({
          msgs: Object.freeze({ unread: Object.freeze({ a: 1, b: 2 }) }),
          other: 1,
        })
      type M = ReturnType<typeof makeMemoState>
      const twice = <R>(selector: (s: M) => R) => {
        const memoState = makeMemoState()
        return [
          probeRun(memoState, selector).value,
          probeRun(memoState, selector).value,
        ]
      }

      it('keeps a result memoized on the enumerated object correct', () => {
        const selectTotal = createSelector([(s: M) => s.msgs.unread], (u) =>
          Object.values(u).reduce((x, y) => x + y, 0),
        )
        expect(twice(selectTotal)).toEqual([3, 3])
      })

      it('keeps a result memoized on an ancestor of the enumerated object correct', () => {
        const selectTotal = createSelector([(s: M) => s.msgs], (m) =>
          Object.values(m.unread).reduce((x, y) => x + y, 0),
        )
        expect(twice(selectTotal)).toEqual([3, 3])
      })

      it('keeps a result that depends on the key count correct', () => {
        const selectCount = createSelector([(s: M) => s.msgs.unread], (u) =>
          Object.keys(u).length,
        )
        expect(twice(selectCount)).toEqual([2, 2])
      })
    })

    // A memo can hold a proxy from an earlier run. Once a scan has run,
    // a fresh read of the same object must still `===` that held proxy.
    describe('objects proxied before a later scan', () => {
      const makeChat = () => {
        const m1 = Object.freeze({ x: 1 })
        const m2 = Object.freeze({ x: 2 })
        return {
          m1,
          state: Object.freeze({
            chat: Object.freeze({ mentions: Object.freeze({ m1, m2 }) }),
            users: Object.freeze({ u1: Object.freeze({ last: m1 }) }),
            inbox: Object.freeze({ other: 1 }),
          }),
        }
      }
      type C = ReturnType<typeof makeChat>['state']
      const scanMentions = (s: C) => Object.values(s.chat.mentions).length

      it('keeps a memo keyed on an ancestor of the scanned collection equal to fresh reads', () => {
        const { state: chat } = makeChat()
        const selectM1 = createSelector([(s: C) => s.chat], (c) => ({
          m: c.mentions.m1,
        }))
        const same = (s: C) => selectM1(s).m === s.chat.mentions.m1

        expect(probeRun(chat, same).value).toBe(true)
        probeRun(chat, scanMentions)
        expect(probeRun(chat, same).value).toBe(true)
      })

      it('keeps a memo hit after a scan in the same run equal to fresh reads', () => {
        const { state: chat } = makeChat()
        const selectM1 = createSelector([(s: C) => s.chat], (c) => ({
          m: c.mentions.m1,
        }))
        expect(probeRun(chat, (s) => selectM1(s).m.x).value).toBe(1)

        const { value } = probeRun(chat, (s) => {
          scanMentions(s)
          return selectM1(s).m === s.chat.mentions.m1
        })
        expect(value).toBe(true)
      })

      it('keeps a memo that reached an entry through another path equal to fresh reads', () => {
        const { state: chat } = makeChat()
        const selectLast = createSelector([(s: C) => s.users], (u) => ({
          m: u.u1.last,
        }))
        const same = (s: C) => selectLast(s).m === s.chat.mentions.m1

        expect(probeRun(chat, same).value).toBe(true)
        probeRun(chat, scanMentions)
        expect(probeRun(chat, same).value).toBe(true)
        expect(probeRun(chat, (s) => s.users.u1.last === s.chat.mentions.m1).value).toBe(true)
      })

      it('keeps a memo holding a collection reached through another path equal to fresh reads', () => {
        const { state: base } = makeChat()
        const chat = Object.freeze({
          ...base,
          inbox: Object.freeze({ mentions: base.chat.mentions }),
        })
        type A = typeof chat
        const selectInbox = createSelector([(s: A) => s.inbox], (i) => ({
          mentions: i.mentions,
        }))
        const same = (s: A) => selectInbox(s).mentions === s.chat.mentions

        expect(probeRun(chat, same).value).toBe(true)
        probeRun(chat, (s) => Object.values(s.chat.mentions).length)
        expect(probeRun(chat, same).value).toBe(true)
      })

      it('keeps a memo keyed on a spread entity equal to fresh reads of its children', () => {
        const author = Object.freeze({ name: 'a' })
        const posts = Object.freeze({
          posts: Object.freeze({ p1: Object.freeze({ author, title: 't' }) }),
        })
        type P = typeof posts
        const selectAuthor = createSelector([(s: P) => s.posts.p1], (p) => ({
          a: p.author,
        }))
        const same = (s: P) => selectAuthor(s).a === s.posts.p1.author

        expect(probeRun(posts, same).value).toBe(true)
        probeRun(posts, (s) => ({ ...s.posts.p1 }))
        expect(probeRun(posts, same).value).toBe(true)
      })
    })
  })


  it('records a nested object returned in the result as a whole read', () => {
    const { value, record } = probeRun(state, (s) => ({
      b: s.b,
      v: s.a.value,
    }))

    expect(value.b).toBe(state.b)
    expect(record.escaped).toBe(false)
    expect(footprint(record.root)).toEqual(['a.value', 'b*'])
  })

  it('flags the root returned in the result as escaped', () => {
    const { value, record } = probeRun(state, (s) => ({ all: s, v: s.a.value }))

    expect(value.all).toBe(state)
    expect(record.escaped).toBe(true)
  })

  it('returns the same nested proxy for the same object across runs', () => {
    const first = runProbe(state, (s) => s.b.nested)
    const second = runProbe(state, (s) => s.b.nested)

    expect(first).toBe(second)
    expect(unwrap(first)).toBe(state.b.nested)
  })

  it('records the input reads of a memoized selector on a cache hit', () => {
    const selectValue = createSelector(
      [(s: typeof state) => s.b.nested],
      (nested) => nested.deep * 2,
    )

    const first = probeRun(state, selectValue)
    expect(first.value).toBe(6)
    expect(footprint(first.record.root)).toEqual(['b.nested.deep'])

    // The input result is the same cached proxy, so the result function
    // is skipped: the footprint widens to the input path.
    const second = probeRun(state, selectValue)
    expect(second.value).toBe(6)
    expect(selectValue.recomputations()).toBe(1)
    expect(footprint(second.record.root)).toEqual(['b.nested'])
  })

  it('records nothing for reads made after the run ends', () => {
    let held: typeof state.b | undefined
    const { record } = probeRun(state, (s) => {
      held = s.b
      return 0
    })

    expect(held!.nested.deep).toBe(3)
    expect(footprint(record.root)).toEqual(['b'])
  })

  it('does not record symbol reads', () => {
    const { record } = probeRun(
      state,
      (s) => (s as any)[Symbol.toStringTag],
    )

    expect(record.root.children).toBeNull()
  })

  it('captures the partial footprint when the selector throws', () => {
    let captured: ProbeRecord | undefined
    expect(() =>
      runProbe(state, (s, record) => {
        captured = record
        void s.a.value
        throw new Error('selector blew up')
      }),
    ).toThrow('selector blew up')

    // Anything read before the throw is in the footprint — this is what
    // makes gating on a partial footprint sound: the path whose value
    // controls the throwing path was read before the throw.
    expect(footprint(captured!.root)).toEqual(['a.value'])
  })

  it('unwrap() resolves probe proxies back to the raw state', () => {
    runProbe(state, (s) => {
      expect(unwrap(s)).toBe(state)
      expect(unwrap(s.a)).toBe(state.a)
    })
  })

  it('untrackResult() without markEscaped strips probe proxies without recording', () => {
    const { record } = runProbe(state, (s, record) => {
      expect(untrackResult(s)).toBe(state)
      const derived = untrackResult({ root: s, list: [s] })
      expect(derived.root).toBe(state)
      expect(derived.list[0]).toBe(state)
      return { record }
    })

    expect(record.root.children).toBeNull()
    expect(record.enumerated).toBe(false)
    expect(record.escaped).toBe(false)
  })

  it('rejects writes at every level', () => {
    runProbe(state, (s) => {
      const writable = s as any

      expect(() => {
        writable.a = { value: 9 }
      }).toThrow(/must not mutate state/)
      expect(() => {
        writable.a.value = 9
      }).toThrow(/assign to property 'value'/)
      expect(() => {
        delete writable.b.nested.deep
      }).toThrow(/delete property 'deep'/)
      expect(() => s.list.slice().sort()).not.toThrow()
      expect(() => (s.list as number[]).sort()).toThrow(
        /must not mutate state/,
      )
      expect(() => Object.defineProperty(s, 'z', { value: 1 })).toThrow(
        /define property 'z'/,
      )
      expect(() => Object.setPrototypeOf(s.a, null)).toThrow(
        /change the prototype of/,
      )
      expect(Object.getPrototypeOf(s.a)).toBe(Object.prototype)
      expect('z' in s).toBe(false)
    })
    // Frozen state was never touched.
    expect(state.a.value).toBe(1)
    expect(state.list).toEqual([1, 2, 3])
  })

  describe('recording into the previous record', () => {
    const rerun = <R>(
      prev: ProbeRecord | null,
      selector: (proxy: typeof state) => R,
    ): ProbeRecord =>
      runProbe(
        state,
        (proxy, record) => {
          untrackResult(selector(proxy), markEscaped)
          return record
        },
        prev,
      )

    it('reports a new record without a previous one as changed', () => {
      expect(rerun(null, (s) => s.a.value).changed).toBe(true)
    })

    it('reuses the tree and reports no change for the same reads', () => {
      const first = rerun(null, (s) => [s.a.value, s.b.nested.deep, s.list])
      const second = rerun(first, (s) => [s.list, s.b.nested.deep, s.a.value])

      expect(second.changed).toBe(false)
      expect(second.root).toBe(first.root)
      expect(footprint(second.root)).toEqual([
        'a.value',
        'b.nested.deep',
        'list*',
      ])
    })

    it('reports and prunes a removed path', () => {
      const first = rerun(null, (s) => [s.a.value, s.b.nested.deep])
      const second = rerun(first, (s) => s.a.value)

      expect(second.changed).toBe(true)
      expect(footprint(second.root)).toEqual(['a.value'])
    })

    it('reports an added path', () => {
      const first = rerun(null, (s) => s.a.value)
      const second = rerun(first, (s) => [s.a.value, s.b.value])

      expect(second.changed).toBe(true)
      expect(footprint(second.root)).toEqual(['a.value', 'b.value'])
    })

    it('reports a path swapped for another at the same count', () => {
      const first = rerun(null, (s) => s.a.value)
      const second = rerun(first, (s) => s.b.value)

      expect(second.changed).toBe(true)
      expect(footprint(second.root)).toEqual(['b.value'])
    })

    it('reports a read that turns whole and one that stops being whole', () => {
      const first = rerun(null, (s) => s.b.value)
      const whole = rerun(first, (s) => s.b)
      expect(whole.changed).toBe(true)
      expect(footprint(whole.root)).toEqual(['b*'])

      const partial = rerun(whole, (s) => s.b.value)
      expect(partial.changed).toBe(true)
      expect(footprint(partial.root)).toEqual(['b.value'])
    })

    it('reports a change on the run after a throw', () => {
      const first = rerun(null, (s) => [s.a.value, s.b.value])
      expect(() =>
        rerun(first, (s) => {
          void s.b.nested.deep
          throw new Error('selector blew up')
        }),
      ).toThrow('selector blew up')

      const next = rerun(first, (s) => [s.a.value, s.b.value])
      expect(next.changed).toBe(true)
      expect(footprint(next.root)).toEqual(['a.value', 'b.value'])
    })
  })
})

describe('reconcileState changed-root-keys return value', () => {
  it('returns [] when prev === next', () => {
    const registry = createRegistry()
    const state = { a: 1 }

    expect(reconcileState(state, state, registry, alienEngine)).toEqual([])
  })

  it('returns the top-level keys whose references changed', () => {
    const registry = createRegistry()
    const prev = { a: { v: 1 }, b: { v: 2 }, c: { v: 3 } }
    const next = { a: { v: 9 }, b: prev.b, c: prev.c }

    expect(reconcileState(prev, next, registry, alienEngine)).toEqual(['a'])
  })

  it('includes added keys', () => {
    const registry = createRegistry()
    const prev: Record<string, unknown> = { a: 1 }
    const next = { a: 1, added: 2 }

    expect(reconcileState(prev, next, registry, alienEngine)).toEqual(['added'])
  })

  it('includes keys added with an undefined value', () => {
    const registry = createRegistry()
    const prev: Record<string, unknown> = { a: 1 }
    const next = { a: 1, added: undefined }

    expect(reconcileState(prev, next, registry, alienEngine)).toEqual(['added'])
  })

  it('includes removed keys', () => {
    const registry = createRegistry()
    const prev = { a: 1, removed: 2 }
    const next = { a: 1 }

    expect(reconcileState(prev, next, registry, alienEngine)).toEqual([
      'removed',
    ])
  })

  it('returns null when the root is not a plain object', () => {
    const registry = createRegistry()
    const prev = new Map([['v', 1]])
    const next = new Map([['v', 2]])

    expect(reconcileState(prev, next, registry, alienEngine)).toBeNull()
  })
})
