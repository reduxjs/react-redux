import { throwStateMutationError } from './mutationError'
import { isPlainObject } from './objects'
import {
  PROBE_TARGET,
  registerProxyTarget,
  shellDescriptor,
} from './proxyIdentity'

/**
 * One node of the tree of state paths a probe run read. A node with no
 * children, or with `whole` set, is a leaf: any change to the value at
 * that path may change the selector's result.
 */
export interface RecNode {
  /** Keys read below this path, or null if nothing below it was read. */
  children: Map<string, RecNode> | null
  /** The selector depended on the whole object at this path: it
   *  enumerated its keys or returned the object itself. */
  whole: boolean
}

/**
 * Mutable record filled in while a selector runs inside `runProbe`.
 */
export interface ProbeRecord {
  /** Paths read from the root state (get / has /
   *  getOwnPropertyDescriptor), as a tree. */
  root: RecNode
  /** The selector enumerated the root's keys (Object.keys, spread,
   *  for...in). Key-set changes can't be gated by the paths alone, so an
   *  enumerating selector must build the deep tier eagerly. */
  enumerated: boolean
  /** The root proxy itself appeared in the selector's result. */
  escaped: boolean
  /** The path tree differs from the one in the record passed as `prev`
   *  to `runProbe`. Always true when there was none. */
  changed: boolean
}

// A RecNode with the ids of the last probe runs that read it, recorded
// it whole, and read a path below it. A run that reuses an earlier
// record's tree stamps the nodes it reads instead of building a new
// tree, so an unchanged footprint costs no allocation and no comparison.
interface Rec extends RecNode {
  children: Map<string, Rec> | null
  seen: number
  wholeSeen: number
  kidsSeen: number
}

// The root also keeps the node and whole counts of the run that last
// finished recording into it. A run that creates no node, turns no node
// whole, and stamps the same counts read exactly the same paths.
interface RootRec extends Rec {
  nodes: number
  wholes: number
}

interface RunRecord extends ProbeRecord {
  root: RootRec
  nodes: number
  wholes: number
}

function newRec(run: number): Rec {
  return { children: null, whole: false, seen: run, wholeSeen: 0, kidsSeen: 0 }
}

function isGuardable(value: unknown): value is object {
  return (
    typeof value === 'object' &&
    value !== null &&
    (Array.isArray(value) || isPlainObject(value))
  )
}

// An array is recorded whole, so a proxy over it only matters for the
// identity of the objects inside it and, in development, for the write
// guard. Production returns arrays of primitives raw, which saves a trap
// per element read. The verdict is cached per array, since state arrays
// are immutable.
const primitiveArrays = new WeakMap<object, boolean>()

function isRawArray(value: object): boolean {
  if (process.env.NODE_ENV !== 'production' || !Array.isArray(value)) {
    return false
  }
  let raw = primitiveArrays.get(value)
  if (raw === undefined) {
    raw = true
    for (let i = 0; i < value.length; i++) {
      const item: unknown = value[i]
      if (
        typeof item === 'object' ? item !== null : typeof item === 'function'
      ) {
        raw = false
        break
      }
    }
    primitiveArrays.set(value, raw)
  }
  return raw
}

const PROBE_NODE: unique symbol = Symbol('probe node')

// The record of the probe run in progress, and an id for that run. Nodes
// stamp the run id next to their RecNode so a read within the same run
// skips the walk from the root. Outside a run, reads record nothing.
let currentRecord: RunRecord | null = null
let currentRun = 0
let runCounter = 0
let currentRoot: object | null = null
let runDepth = 0

// Objects below an object whose keys a selector enumerated. A scan reads
// every entry, and a proxy per entry would trap on each of those reads.
// An enumerated object is recorded whole, so nothing below it needs
// recording, and later runs get these objects raw. State is immutable, so
// the mark holds for the object's lifetime.
//
// Every object has one form for its lifetime as seen by later runs: a
// proxy (it has a node) or raw. A memoized selector may hold a proxy
// from an earlier run, and a fresh read of the same object must `===`
// it. So an object is marked raw only if it has no node and nothing
// below it has one: nothing can hold a proxy of it.
//
// An enumerated keyed collection (every value an object) always has a
// node, since it was enumerated through its proxy. It is marked raw with
// everything below it, so later scans run without traps, when every
// holder of a proxy below it must have reached that proxy through the
// collection's ancestors: no node involved was ever reached at a second
// path. The nodes of the collection, of the objects below it and of its
// ancestors are then dropped at the end of the outermost run, so memos
// keyed on those proxies miss once. Until then, a raw object that still
// has a node is handed out as its proxy.
//
// Any other enumerated object keeps its proxy: result functions often
// spread an entity (`{ ...post }`), and if that marked the entity raw,
// the next run would hand reselect a raw object where it cached the
// proxy, costing an extra recompute and render for every changed entity.
const rawObjects = new WeakSet<object>()

// Objects walked by `markScanned` that stayed proxied. State is
// immutable, so walking them again would find nothing new.
const walkedObjects = new WeakSet<object>()

// Objects whose nodes are dropped when the outermost run ends.
let pendingDrops: object[] = []

function childValues(obj: object): unknown[] {
  return Array.isArray(obj) ? obj : Object.values(obj)
}

// Marks every object below `obj` that nothing holds a proxy of raw.
// Objects that stay proxied are collected in `pinned`. Returns whether
// `obj` itself is raw.
function markFree(obj: object, pinned: object[]): boolean {
  if (rawObjects.has(obj)) return true
  if (walkedObjects.has(obj)) {
    pinned.push(obj)
    return false
  }
  let free = !nodeCache.has(obj)
  for (const value of childValues(obj)) {
    if (isGuardable(value) && !markFree(value, pinned)) free = false
  }
  if (free) {
    rawObjects.add(obj)
  } else {
    walkedObjects.add(obj)
    pinned.push(obj)
  }
  return free
}

function markScanned(node: ProbeNode): void {
  const parent = node.target
  if (rawObjects.has(parent) || walkedObjects.has(parent)) return
  const pinned: object[] = []
  for (const value of childValues(parent)) {
    if (isGuardable(value)) markFree(value, pinned)
  }
  if (!isKeyedCollection(parent)) return
  walkedObjects.add(parent)
  pinned.push(parent)
  const ancestors = unaliasedAncestors(node)
  if (ancestors === null) return
  for (const obj of pinned) {
    if (nodeCache.get(obj)?.aliased) return
  }
  for (const obj of pinned) rawObjects.add(obj)
  pendingDrops.push(...pinned, ...ancestors)
}

// The objects on the node's path from the current run's root state, or
// null if the path no longer leads to the node or any of them has a node
// reached at a second path.
function unaliasedAncestors(node: ProbeNode): object[] | null {
  const ancestors: object[] = []
  let obj = currentRoot
  for (const key of node.path) {
    if (obj === null || !isGuardable(obj)) return null
    if (obj !== currentRoot) {
      if (nodeCache.get(obj)?.aliased) return null
      ancestors.push(obj)
    }
    obj = (obj as Record<string, unknown>)[key] as object | null
  }
  return obj === node.target ? ancestors : null
}

const ROOT_PATH: readonly string[] = []

// Below a node recorded whole this run every read is already covered, so
// nothing finer is recorded.
function childRec(parent: Rec, key: string): Rec {
  const run = currentRun
  if (parent.wholeSeen === run) return parent
  parent.kidsSeen = run
  let children = parent.children
  if (children === null) children = parent.children = new Map()
  let child = children.get(key)
  if (child === undefined) {
    child = newRec(run)
    children.set(key, child)
    currentRecord!.nodes++
    currentRecord!.changed = true
  } else if (child.seen !== run) {
    child.seen = run
    currentRecord!.nodes++
  }
  return child
}

function setWhole(rec: Rec): void {
  const run = currentRun
  if (rec.wholeSeen === run) return
  rec.wholeSeen = run
  currentRecord!.wholes++
  if (!rec.whole) {
    rec.whole = true
    currentRecord!.changed = true
  }
}

// Drops what the run didn't read from a reused tree.
function prune(rec: Rec, run: number): void {
  rec.whole = rec.wholeSeen === run
  const children = rec.children
  if (children === null) return
  if (rec.kidsSeen !== run) {
    rec.children = null
    return
  }
  for (const [key, child] of children) {
    if (child.seen === run) prune(child, run)
    else children.delete(key)
  }
}

function samePath(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

// Nested nodes are cached by target object, so a selector sees one proxy
// per state object across runs and dispatches. That keeps `===` between
// two reads of an aliased object true and keeps reselect input
// comparisons hitting.
const nodeCache = new WeakMap<object, ProbeNode>()

/**
 * Proxy handler for one plain object or array in the state tree. The
 * handler is the node itself, so traps are prototype methods rather than
 * per-proxy closures.
 *
 * Nested plain objects and arrays are returned as their own probe
 * proxies, so the record holds the full path of every read. An array is
 * recorded as a whole value: reads inside it record nothing finer, and
 * any change to its reference counts as a change. Non-plain objects
 * (Date, Map, class instances) are returned raw and recorded as leaves,
 * and so are objects marked raw by an enumeration (see `ownKeys`).
 *
 * An object reached at a second path in the same run keeps the proxy and
 * the path from its first read. The second path is still recorded as a
 * leaf, and state is immutable, so the object's contents can only change
 * if the reference at one of those paths changes.
 *
 * The proxy target is an unfrozen shell so the get trap can return nested
 * proxies without violating ES Proxy invariants on frozen state. The get
 * trap answers `PROBE_TARGET` with the raw object, so `untrackResult` and
 * `unwrap` strip probe proxies from selector results.
 */
class ProbeNode implements ProxyHandler<object> {
  readonly proxy: object
  run = 0
  rec: Rec | null = null
  // Reached at more than one path, so a proxy of it or of anything below
  // it may be held through a path other than its current one.
  aliased = false
  lastKey: string | null = null
  lastRun = 0
  lastResult: unknown = undefined

  constructor(
    readonly target: object,
    public path: readonly string[],
    // The parent's path array and this node's key, compared by reference
    // first when a later run reaches the node again.
    public parentPath: readonly string[] | null,
    public key: string,
  ) {
    const shell = Array.isArray(target)
      ? []
      : Object.create(Object.getPrototypeOf(target))
    this.proxy = new Proxy(shell, this)
  }

  // A node not reached through its parent this run is a proxy kept from an
  // earlier run, usually inside a memoized result. Its old path may not
  // have been read this run. The walk stops at the first node that no read
  // went through this run and marks it whole, so these reads never turn
  // an ancestor that was only read as a value into a traversed one.
  recFor(): Rec | null {
    const run = currentRun
    if (this.run === run) return this.rec
    const record = currentRecord
    if (record === null) return null
    let rec: Rec = record.root
    for (const key of this.path) {
      if (rec.wholeSeen === run) break
      const child = rec.kidsSeen === run ? rec.children!.get(key) : undefined
      if (child === undefined || child.seen !== run) {
        if (rec.kidsSeen === run) rec = childRec(rec, key)
        setWhole(rec)
        break
      }
      rec = child
    }
    if (rec.kidsSeen !== run || Array.isArray(this.target)) setWhole(rec)
    this.run = run
    this.rec = rec
    return rec
  }

  childNode(
    key: string,
    value: object,
    rec: Rec | null,
    cached: ProbeNode | undefined,
  ): ProbeNode {
    let child = cached
    if (child === undefined) {
      child = new ProbeNode(value, [...this.path, key], this.path, key)
      nodeCache.set(value, child)
    } else if (rec === null) {
      return child
    } else if (child.run === currentRun) {
      // An alias of an object already read this run: it keeps its first
      // path, and this path is recorded as a leaf.
      childRec(rec, key)
      if (child.parentPath !== this.path || child.key !== key) {
        child.aliased = true
      }
      return child
    } else if (child.parentPath !== this.path || child.key !== key) {
      if (child.key !== key || !samePath(child.parentPath!, this.path)) {
        child.path = [...this.path, key]
        child.key = key
        child.aliased = true
      }
      child.parentPath = this.path
    }
    if (rec !== null) {
      const childRecNode = childRec(rec, key)
      if (Array.isArray(value)) setWhole(childRecNode)
      child.run = currentRun
      child.rec = childRecNode
    }
    return child
  }

  get(_shell: object, prop: string | symbol): unknown {
    const target = this.target
    if (typeof prop === 'symbol') {
      if (prop === PROBE_TARGET) return target
      if (prop === PROBE_NODE) return this
      return Reflect.get(target, prop)
    }
    // Loops like `state.byId[id]` read the same key again and again; a
    // repeat read in the same run records nothing new.
    if (prop === this.lastKey && this.lastRun === currentRun) {
      return this.lastResult
    }
    const value = (target as Record<string, unknown>)[prop]
    const rec = this.recFor()
    let result: unknown = value
    if (typeof value !== 'object' || value === null) {
      if (rec !== null) childRec(rec, prop)
    } else {
      // An object with a node is always handed out as its proxy. That
      // includes one marked raw this run: its node lives until the run
      // ends, so `===` against proxies handed out earlier still holds.
      const node = nodeCache.get(value)
      if (node !== undefined) {
        result = this.childNode(prop, value, rec, node).proxy
      } else if (!isGuardable(value)) {
        if (rec !== null) childRec(rec, prop)
      } else if (!rawObjects.has(value) && !isRawArray(value)) {
        result = this.childNode(prop, value, rec, undefined).proxy
      } else if (rec !== null) {
        setWhole(childRec(rec, prop))
      }
    }
    if (rec !== null) {
      this.lastKey = prop
      this.lastRun = currentRun
      this.lastResult = result
    }
    return result
  }

  has(_shell: object, prop: string | symbol): boolean {
    if (typeof prop !== 'symbol') {
      const rec = this.recFor()
      if (rec !== null) childRec(rec, prop)
    }
    return Reflect.has(this.target, prop)
  }

  // Enumerating a nested object depends on its whole key set, so it is
  // recorded whole and everything below it is marked raw (see
  // `rawObjects`).
  ownKeys(_shell: object): ArrayLike<string | symbol> {
    const rec = this.recFor()
    if (this.path === ROOT_PATH) {
      if (rec !== null) currentRecord!.enumerated = true
    } else {
      if (rec !== null) setWhole(rec)
      markScanned(this)
    }
    return Reflect.ownKeys(this.target)
  }

  // Fires for Object.getOwnPropertyDescriptor and hasOwnProperty, and
  // per-key during enumeration (where ownKeys already marked the object).
  // A single descriptor read reveals one key's existence and value —
  // record it like get/has.
  getOwnPropertyDescriptor(
    _shell: object,
    prop: string | symbol,
  ): PropertyDescriptor | undefined {
    if (typeof prop !== 'symbol') {
      const rec = this.recFor()
      if (rec !== null) childRec(rec, prop)
    }
    return shellDescriptor(this.target, prop)
  }

  getPrototypeOf(_shell: object): object | null {
    return Object.getPrototypeOf(this.target)
  }

  set(_shell: object, prop: PropertyKey): boolean {
    throwStateMutationError('set', String(prop))
  }

  deleteProperty(_shell: object, prop: PropertyKey): boolean {
    throwStateMutationError('delete', String(prop))
  }

  defineProperty(_shell: object, prop: PropertyKey): boolean {
    throwStateMutationError('defineProperty', String(prop))
  }

  setPrototypeOf(): boolean {
    throwStateMutationError('setPrototypeOf', '')
  }
}

/**
 * Run `fn` with a fresh probe proxy over the root state, recording the
 * state paths it reads. Strip the result with
 * `untrackResult(result, markEscaped)` inside `fn` so probe proxies that
 * appear in the result are recorded as whole-object reads.
 *
 * The root proxy is new on every run: a shared root would let a memoized
 * selector's argument check hit and record no reads at all.
 *
 * Only plain-object roots may be probed: for class instances / Map /
 * Set roots, method calls through the proxy would run with the proxy as
 * `this` and break internal-slot access. Callers must check first.
 * Passing the previous record as `prev` records into its path tree in
 * place: `record.root` is the same object, and `record.changed` says
 * whether the paths differ. The tree is updated even if `fn` throws, so
 * a tree registered elsewhere must not be walked again after a run that
 * reuses it.
 * @param state - The root state object (plain object)
 * @param fn - Runs the selector against the probe proxy
 * @param prev - The record of this selector's previous run, if any
 * @returns What `fn` returns
 */
export function runProbe<T extends object, R>(
  state: T,
  fn: (proxy: T, record: ProbeRecord) => R,
  prev?: ProbeRecord | null,
): R {
  const run = ++runCounter
  const reused = prev != null
  const root: RootRec = reused
    ? (prev.root as RootRec)
    : { ...newRec(run), nodes: 0, wholes: 0 }
  const record: RunRecord = {
    root,
    enumerated: false,
    escaped: false,
    changed: !reused,
    nodes: 0,
    wholes: 0,
  }
  const prevRecord = currentRecord
  const prevRun = currentRun
  const prevRoot = currentRoot
  currentRecord = record
  currentRun = run
  currentRoot = state
  runDepth++
  let done = false
  try {
    const rootNode = new ProbeNode(state, ROOT_PATH, null, '')
    rootNode.run = run
    rootNode.rec = root
    const result = fn(rootNode.proxy as T, record)
    if (record.nodes !== root.nodes || record.wholes !== root.wholes) {
      record.changed = true
    }
    if (reused && record.changed) prune(root, run)
    root.nodes = record.nodes
    root.wholes = record.wholes
    done = true
    return result
  } finally {
    // A failed run leaves stamps and new nodes behind, so the next run
    // must count as changed and prune.
    if (!done && reused) root.nodes = -1
    currentRecord = prevRecord
    currentRun = prevRun
    currentRoot = prevRoot
    if (--runDepth === 0 && pendingDrops.length > 0) {
      for (const obj of pendingDrops) nodeCache.delete(obj)
      pendingDrops = []
    }
  }
}

/**
 * `untrackResult` callback for probe runs: a probe proxy found in the
 * result means the selector returned that object, so its whole value is
 * a dependency.
 * @param proxy - A proxy found in the selector's result
 */
export function markEscaped(proxy: object): void {
  const node = Reflect.get(proxy, PROBE_NODE)
  if (!(node instanceof ProbeNode)) return
  const rec = node.recFor()
  if (rec === null) return
  if (node.path === ROOT_PATH) currentRecord!.escaped = true
  else setWhole(rec)
}

const ENUMERATION_FOUND: unique symbol = Symbol('enumeration found')

// Per-check state shared by the inspector traps. Checks never nest: the
// selector runs synchronously and inspectors are only handed out inside
// selectorEnumeratesCollection.
let inspectionEnumerated = false

const inspectorCache = new WeakMap<object, object>()

// A keyed collection (an entity map, `mentions` by id) holds a record per
// key; a record (an RTK Query cache entry) mixes primitive fields. Copying
// a record with spread reads a fixed set of fields, so only enumerating a
// collection ties the selector to an open-ended set of entries. An empty
// object counts as a collection: its future entries are unknown. The
// verdict is cached per object, since state objects are immutable.
const keyedCollections = new WeakMap<object, boolean>()

function isKeyedCollection(target: object): boolean {
  if (Array.isArray(target)) return false
  let keyed = keyedCollections.get(target)
  if (keyed === undefined) {
    keyed = true
    for (const key in target) {
      const value = (target as Record<string, unknown>)[key]
      if (typeof value !== 'object' || value === null) {
        keyed = false
        break
      }
    }
    keyedCollections.set(target, keyed)
  }
  return keyed
}

function createInspector<T extends object>(target: T, nested: boolean): T {
  if (nested) {
    const cached = inspectorCache.get(target)
    if (cached) return cached as T
  }

  const shell = Array.isArray(target)
    ? []
    : Object.create(Object.getPrototypeOf(target))

  const proxy = new Proxy(shell as T, {
    get(_obj, prop) {
      if (typeof prop === 'symbol') {
        return prop === PROBE_TARGET && !nested
          ? target
          : Reflect.get(target, prop)
      }
      const value = (target as Record<string, unknown>)[prop]
      return isGuardable(value) ? createInspector(value, true) : value
    },

    has(_obj, prop) {
      return Reflect.has(target, prop)
    },

    ownKeys(_obj) {
      if (nested && isKeyedCollection(target)) {
        inspectionEnumerated = true
        throw ENUMERATION_FOUND
      }
      return Reflect.ownKeys(target)
    },

    getOwnPropertyDescriptor(_obj, prop) {
      return shellDescriptor(target, prop)
    },

    getPrototypeOf(_obj) {
      return Object.getPrototypeOf(target)
    },

    set(_obj, prop) {
      throwStateMutationError('set', String(prop))
    },

    deleteProperty(_obj, prop) {
      throwStateMutationError('delete', String(prop))
    },

    defineProperty(_obj, prop) {
      throwStateMutationError('defineProperty', String(prop))
    },

    setPrototypeOf() {
      throwStateMutationError('setPrototypeOf', '')
    },
  }) as T

  if (nested) {
    inspectorCache.set(target, proxy)
    registerProxyTarget(proxy as object, target)
  }
  return proxy
}

/**
 * Run `selector` against read-only inspectors over `state` and report
 * whether it enumerates the keys of a nested keyed collection, an object
 * whose values are all objects (`Object.values(s.mentions)`, `for...in`,
 * spread). The run stops at the first enumeration; its result is
 * discarded. Array iteration does not count: the deep tier tracks array
 * elements by key and length. Spreading a record with primitive fields
 * does not count either.
 *
 * Such a selector depends on the whole collection, so it re-runs on
 * every change to it in either tier, and a deep-tier re-run through
 * per-entry tracking proxies costs several times a probe re-run.
 *
 * A selector that throws for another reason reports false; promotion
 * surfaces that error through its own evaluation.
 * @param state - The root state object (plain object)
 * @param selector - The selector to inspect
 * @returns Whether the selector enumerated a nested plain object
 */
export function selectorEnumeratesCollection<T extends object>(
  state: T,
  selector: (state: T) => unknown,
): boolean {
  inspectionEnumerated = false
  try {
    selector(createInspector(state, false))
  } catch {
    // ENUMERATION_FOUND, or a selector error; the flag tells them apart
    // even when the selector catches the sentinel itself.
  }
  const found = inspectionEnumerated
  inspectionEnumerated = false
  return found
}
