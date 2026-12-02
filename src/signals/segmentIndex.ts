import { isPlainObject } from './objects'
import type { RecNode } from './probeProxy'

/**
 * A deferred (not-yet-built) useSignalSelector subscriber, registered in
 * the coarse tier. The hook stays in this tier — no tracking proxies, no
 * path signals, no alien-signals effect — until a dispatch changes one of
 * the state paths its selector read at probe time.
 */
export interface CoarseSub {
  /**
   * Tree of state paths the selector read when probed (raw, unencoded
   * keys). Leaves are the registered paths. `null` means wildcard: the
   * footprint can't be gated (e.g. the selector returned or enumerated
   * the root state), so the subscriber is hit on every dispatch that
   * changes the root reference.
   *
   * Read only by `register`; later changes to the tree don't affect the
   * registration.
   */
  paths: RecNode | null
  /** Re-run the selector against the new state. */
  onCoarseHit(): void
}

/**
 * Trie of state paths to the coarse subscribers that read them. Lets the
 * SignalProvider wake only the deferred subscribers whose read paths
 * changed in a dispatch, by comparing references along the registered
 * paths of the previous and next state.
 */
export interface SegmentIndex {
  register(sub: CoarseSub): void
  /** Idempotent: unregistering a sub that isn't registered is a no-op. */
  unregister(sub: CoarseSub): void
  /**
   * Collect subscribers with a registered path whose value or presence
   * differs between `prev` and `next`, plus every wildcard subscriber.
   * A non-plain-object root on either side makes every subscriber a
   * candidate. Returns a snapshot array: subscribers unregister
   * themselves during `onCoarseHit`, so the caller must not iterate live
   * index structures.
   */
  collect(prev: unknown, next: unknown): readonly CoarseSub[]
  /** Registered subscriber count. Attached only when
   *  `process.env.NODE_ENV !== 'production'`; for tests and debugging. */
  size(): number
}

// One registration of a sub. Trie leaves hold registrations, not subs:
// unregistering only flips `live`, and dead entries are dropped when the
// trie is compacted. `stamp` dedupes a sub reached through several leaves
// in one `collect`.
interface Reg {
  sub: CoarseSub
  live: boolean
  stamp: number
  entries: number
}

interface TrieNode {
  regs: Reg[] | null
  children: Map<string, TrieNode> | null
}

const EMPTY: readonly CoarseSub[] = []

function isLeaf(rec: RecNode): boolean {
  return rec.whole || rec.children === null
}

function newNode(): TrieNode {
  return { regs: null, children: null }
}

function add(node: TrieNode, rec: RecNode, reg: Reg): void {
  for (const [key, childRec] of rec.children!) {
    let children = node.children
    if (children === null) children = node.children = new Map()
    let child = children.get(key)
    if (child === undefined) children.set(key, (child = newNode()))
    if (isLeaf(childRec)) {
      if (child.regs === null) child.regs = [reg]
      else child.regs.push(reg)
      reg.entries++
    } else {
      add(child, childRec, reg)
    }
  }
}

// Drops dead registrations and empty nodes below `node`. Returns whether
// `node` itself is left empty.
function compact(node: TrieNode): boolean {
  const regs = node.regs
  if (regs !== null) {
    let n = 0
    for (let i = 0; i < regs.length; i++) {
      const reg = regs[i]
      if (reg.live) regs[n++] = reg
    }
    if (n === 0) node.regs = null
    else regs.length = n
  }
  const children = node.children
  if (children !== null) {
    for (const [key, child] of children) {
      if (compact(child)) children.delete(key)
    }
    if (children.size === 0) node.children = null
  }
  return node.regs === null && node.children === null
}

export function createSegmentIndex(): SegmentIndex {
  const all = new Map<CoarseSub, Reg>()
  const wildcards = new Set<CoarseSub>()
  const root = newNode()
  let liveEntries = 0
  let deadEntries = 0
  let stamp = 0

  const addRegs = (node: TrieNode, hits: CoarseSub[]): void => {
    const regs = node.regs
    if (regs === null) return
    for (let i = 0; i < regs.length; i++) {
      const reg = regs[i]
      if (reg.live && reg.stamp !== stamp) {
        reg.stamp = stamp
        hits.push(reg.sub)
      }
    }
  }

  const addSubtree = (node: TrieNode, hits: CoarseSub[]): void => {
    addRegs(node, hits)
    if (node.children !== null) {
      for (const child of node.children.values()) addSubtree(child, hits)
    }
  }

  // Walks the trie children of `node` against the matching keys of `prev`
  // and `next` (both plain objects). A key is unchanged only if both sides
  // hold the same value and agree on whether the key exists, so `in` reads
  // and added/removed undefined-valued keys are covered.
  const collectChanged = (
    node: TrieNode,
    prev: Record<string, unknown>,
    next: Record<string, unknown>,
    hits: CoarseSub[],
  ): void => {
    for (const [key, child] of node.children!) {
      const pv = prev[key]
      const nv = next[key]
      if (
        Object.is(pv, nv) &&
        (pv !== undefined || key in prev === key in next)
      )
        continue
      addRegs(child, hits)
      if (child.children === null) continue
      if (isPlainObject(pv) && isPlainObject(nv)) {
        collectChanged(child, pv, nv, hits)
      } else {
        for (const grandchild of child.children.values()) {
          addSubtree(grandchild, hits)
        }
      }
    }
  }

  const index: Omit<SegmentIndex, 'size'> = {
    register(sub: CoarseSub): void {
      if (all.has(sub)) return
      const reg: Reg = { sub, live: true, stamp: 0, entries: 0 }
      all.set(sub, reg)
      const paths = sub.paths
      if (paths === null || isLeaf(paths)) {
        wildcards.add(sub)
      } else {
        add(root, paths, reg)
        liveEntries += reg.entries
      }
    },

    unregister(sub: CoarseSub): void {
      const reg = all.get(sub)
      if (reg === undefined) return
      all.delete(sub)
      reg.live = false
      if (reg.entries === 0) {
        wildcards.delete(sub)
        return
      }
      liveEntries -= reg.entries
      deadEntries += reg.entries
      // Compacting once dead entries outnumber live ones keeps the trie
      // within twice its live size, at amortized O(1) per entry.
      if (deadEntries > liveEntries) {
        compact(root)
        deadEntries = 0
      }
    },

    collect(prev: unknown, next: unknown): readonly CoarseSub[] {
      if (all.size === 0) return EMPTY
      if (!isPlainObject(prev) || !isPlainObject(next))
        return Array.from(all.keys())
      const hits: CoarseSub[] = Array.from(wildcards)
      if (root.children !== null) {
        stamp++
        collectChanged(root, prev, next, hits)
      }
      return hits.length > 0 ? hits : EMPTY
    },
  }

  if (process.env.NODE_ENV !== 'production') {
    Object.assign(index, { size: () => all.size })
  }

  return index as SegmentIndex
}
