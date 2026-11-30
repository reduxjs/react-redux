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

// Most leaves have a single subscriber (e.g. `entities[id]` read by one
// row), so it is stored in `sub` and a Set is made only for a second one.
interface TrieNode {
  sub: CoarseSub | null
  subs: Set<CoarseSub> | null
  children: Map<string, TrieNode> | null
  parent: TrieNode | null
  key: string
}

const EMPTY: readonly CoarseSub[] = []

function isLeaf(rec: RecNode): boolean {
  return rec.whole || rec.children === null
}

function addSubs(node: TrieNode, hits: Set<CoarseSub>): void {
  if (node.sub !== null) hits.add(node.sub)
  else if (node.subs !== null) for (const sub of node.subs) hits.add(sub)
}

function addSubtree(node: TrieNode, hits: Set<CoarseSub>): void {
  addSubs(node, hits)
  if (node.children !== null) {
    for (const child of node.children.values()) addSubtree(child, hits)
  }
}

// Walks the trie children of `node` against the matching keys of `prev`
// and `next` (both plain objects). A key is unchanged only if both sides
// hold the same value and agree on whether the key exists, so `in` reads
// and added/removed undefined-valued keys are covered.
function collectChanged(
  node: TrieNode,
  prev: Record<string, unknown>,
  next: Record<string, unknown>,
  hits: Set<CoarseSub>,
): void {
  for (const [key, child] of node.children!) {
    const pv = prev[key]
    const nv = next[key]
    if (Object.is(pv, nv) && (pv !== undefined || key in prev === key in next))
      continue
    addSubs(child, hits)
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

export function createSegmentIndex(): SegmentIndex {
  // Each sub maps to the trie nodes holding it, or null for a wildcard.
  const all = new Map<CoarseSub, TrieNode[] | null>()
  const wildcards = new Set<CoarseSub>()
  const root: TrieNode = {
    sub: null,
    subs: null,
    children: null,
    parent: null,
    key: '',
  }

  const add = (
    node: TrieNode,
    rec: RecNode,
    sub: CoarseSub,
    leaves: TrieNode[],
  ): void => {
    for (const [key, childRec] of rec.children!) {
      let children = node.children
      if (children === null) children = node.children = new Map()
      let child = children.get(key)
      if (child === undefined) {
        child = { sub, subs: null, children: null, parent: node, key }
        children.set(key, child)
        if (isLeaf(childRec)) {
          leaves.push(child)
          continue
        }
        child.sub = null
      }
      if (isLeaf(childRec)) {
        if (child.subs !== null) child.subs.add(sub)
        else if (child.sub === null) child.sub = sub
        else {
          child.subs = new Set([child.sub, sub])
          child.sub = null
        }
        leaves.push(child)
      } else {
        add(child, childRec, sub, leaves)
      }
    }
  }

  const removeFrom = (leaf: TrieNode, sub: CoarseSub): void => {
    if (leaf.sub === sub) {
      leaf.sub = null
    } else {
      const subs = leaf.subs
      if (subs === null || !subs.delete(sub) || subs.size > 0) return
      leaf.subs = null
    }
    let node = leaf
    while (
      node.sub === null &&
      node.subs === null &&
      node.children === null
    ) {
      const parent = node.parent
      if (parent === null) return
      const siblings = parent.children!
      siblings.delete(node.key)
      if (siblings.size > 0) return
      parent.children = null
      node = parent
    }
  }

  const index: Omit<SegmentIndex, 'size'> = {
    register(sub: CoarseSub): void {
      if (all.has(sub)) return
      const paths = sub.paths
      if (paths === null || isLeaf(paths)) {
        all.set(sub, null)
        wildcards.add(sub)
      } else {
        const leaves: TrieNode[] = []
        add(root, paths, sub, leaves)
        all.set(sub, leaves)
      }
    },

    unregister(sub: CoarseSub): void {
      const leaves = all.get(sub)
      if (leaves === undefined) return
      all.delete(sub)
      if (leaves === null) wildcards.delete(sub)
      else for (const leaf of leaves) removeFrom(leaf, sub)
    },

    collect(prev: unknown, next: unknown): readonly CoarseSub[] {
      if (all.size === 0) return EMPTY
      if (!isPlainObject(prev) || !isPlainObject(next))
        return Array.from(all.keys())
      const hits = new Set<CoarseSub>(wildcards)
      if (root.children !== null) collectChanged(root, prev, next, hits)
      return hits.size > 0 ? Array.from(hits) : EMPTY
    },
  }

  if (process.env.NODE_ENV !== 'production') {
    Object.assign(index, { size: () => all.size })
  }

  return index as SegmentIndex
}
