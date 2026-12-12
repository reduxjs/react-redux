import { describe, it, test, expect, vi } from 'vitest'
import { createSelector } from 'reselect'
import { alienEngine } from '../../../src/signals/engine'
import type { PathSignalRegistry } from '../../../src/signals/pathSignalRegistry'
import {
  createLeafTracker,
  createTrackingProxy,
  finalizeDependencies,
} from '../../../src/signals/trackingProxy'
import { getProxyPath, unwrap } from '../../../src/signals/proxyIdentity'
import { reconcileState } from '../../../src/signals/diff'
import { createRegistry, trackState } from '../helpers/registry'
import { deepFreeze } from '../helpers/state'

describe('Array method overrides on tracking proxy', () => {
  // Test data factory — mimics Immer test structure
  const createTestData = () =>
    deepFreeze({
      items: [
        { id: 1, value: 10, nested: { count: 1 } },
        { id: 2, value: 20, nested: { count: 2 } },
        { id: 3, value: 30, nested: { count: 3 } },
        { id: 4, value: 40, nested: { count: 4 } },
        { id: 5, value: 50, nested: { count: 5 } },
      ],
      other: { data: 'test' },
    })
  type ItemData = ReturnType<typeof createTestData>['items'][number]

  describe('find()', () => {
    test('returns the raw found item with an identity dependency', () => {
      const state = createTestData()
      const { proxy, registry } = trackState(state)
      const found = proxy.items.find((item) => item.id === 3)
      expect(found).toBe(state.items[2])
      expect(getProxyPath(found)).toBeUndefined()
      expect(registry.has('items.{id:3}')).toBe(true)
      expect(registry.has('items.{id:2}')).toBe(false)
    })

    test('callback receives scan recorder, unwrap resolves raw element', () => {
      const state = createTestData()
      const { proxy } = trackState(state)
      const unwrapped: unknown[] = []
      let callCount = 0
      proxy.items.find((item) => {
        callCount++
        // Not a tracking proxy (no path registered)
        expect(getProxyPath(item)).toBeUndefined()
        // unwrap resolves to the raw frozen element
        unwrapped.push(unwrap(item))
        return false // never match, scan all
      })
      expect(callCount).toBe(5)
      for (let i = 0; i < 5; i++) {
        expect(unwrapped[i]).toBe(state.items[i])
        expect(Object.isFrozen(unwrapped[i])).toBe(true)
      }
    })

    test('only registers signals for the found element, not all scanned elements', () => {
      const state = createTestData()
      const { proxy, registry } = trackState(state)

      // find item with id === 3 (index 2)
      const found = proxy.items.find((item) => item.id === 3)
      // Access a property to register a signal
      const _val = found!.value

      // Should have a signal for the found item's value, NOT for all items
      // With identity-based tracking, the path would be items.{id:3}.value
      expect(registry.size()).toBeGreaterThan(0)

      // The key assertion: we should NOT have signals for items that were
      // only scanned (not returned). Check that items 1, 2, 4, 5 don't
      // have signals registered.
      expect(registry.has('items.{id:1}.value')).toBe(false)
      expect(registry.has('items.{id:2}.value')).toBe(false)
      expect(registry.has('items.{id:4}.value')).toBe(false)
      expect(registry.has('items.{id:5}.value')).toBe(false)
    })

    test('callback receives correct index and array arguments', () => {
      const state = createTestData()
      const { proxy } = trackState(state)
      const indices: number[] = []
      let receivedArray: unknown

      proxy.items.find((item, index, arr) => {
        indices.push(index)
        receivedArray = arr
        return item.id === 2
      })

      expect(indices).toEqual([0, 1]) // stops after finding id:2
      // Array argument should be the raw frozen array
      expect(receivedArray).toBe(state.items)
    })

    test('found element properties are accessible through proxy', () => {
      const state = createTestData()
      const { proxy } = trackState(state)
      const found = proxy.items.find((item) => item.id === 2)!
      expect(found.id).toBe(2)
      expect(found.value).toBe(20)
      expect(found.nested.count).toBe(2)
    })
  })

  describe('findLast()', () => {
    test('returns the raw last matching item with an identity dependency', () => {
      const state = deepFreeze({
        items: [
          { id: 1, type: 'A' },
          { id: 2, type: 'B' },
          { id: 3, type: 'A' },
        ],
      })
      const { proxy, registry } = trackState(state)
      const found = proxy.items.findLast((item) => item.type === 'A')
      expect(found).toBe(state.items[2])
      expect(registry.has('items.{id:3}')).toBe(true)
      expect(registry.has('items.{id:1}')).toBe(false)
    })

    test('searches from end', () => {
      const state = createTestData()
      const { proxy } = trackState(state)
      const indices: number[] = []
      proxy.items.findLast((item, index) => {
        indices.push(index)
        return item.id === 3
      })
      // Should search backwards: 4, 3, 2 — stops at index 2
      expect(indices).toEqual([4, 3, 2])
    })
  })

  describe('findIndex()', () => {
    test('does not register any element signals', () => {
      const state = createTestData()
      const { proxy, registry } = trackState(state)
      proxy.items.findIndex((item) => item.id === 3)
      // findIndex returns a primitive — no element signals should be created
      expect(registry.has('items.{id:1}.value')).toBe(false)
      expect(registry.has('items.{id:3}.value')).toBe(false)
    })

    test('callback receives scan recorder, unwrap resolves raw element', () => {
      const state = createTestData()
      const { proxy } = trackState(state)
      let i = 0
      proxy.items.findIndex((item) => {
        expect(getProxyPath(item)).toBeUndefined()
        expect(unwrap(item)).toBe(state.items[i])
        i++
        return false
      })
      expect(i).toBe(5)
    })
  })

  describe('findLastIndex()', () => {
    test('returns last matching index', () => {
      const state = deepFreeze({
        items: [
          { id: 1, type: 'A' },
          { id: 2, type: 'B' },
          { id: 3, type: 'A' },
        ],
      })
      const { proxy } = trackState(state)
      const index = proxy.items.findLastIndex((item) => item.type === 'A')
      expect(index).toBe(2)
    })
  })

  describe('filter()', () => {
    test('returns the raw matching items', () => {
      const state = createTestData()
      const { proxy } = trackState(state)
      const filtered = proxy.items.filter((item) => item.value > 25)
      expect(filtered).toEqual([state.items[2], state.items[3], state.items[4]])
      expect(filtered[0]).toBe(state.items[2])
      expect(getProxyPath(filtered[0])).toBeUndefined()
    })

    test('callback receives scan recorder, not tracking proxies', () => {
      const state = createTestData()
      const { proxy } = trackState(state)
      const unwrapped: unknown[] = []
      proxy.items.filter((item) => {
        expect(getProxyPath(item)).toBeUndefined()
        unwrapped.push(unwrap(item))
        return false
      })
      expect(unwrapped).toEqual([...state.items])
    })

    test('registers identity signals for matching elements only', () => {
      const state = createTestData()
      const { proxy, registry } = trackState(state)
      const filtered = proxy.items.filter((item) => item.id === 3)
      // Reads on the raw result are not tracked; the element identity is
      expect(filtered[0].value).toBe(30)
      expect(registry.has('items.{id:3}')).toBe(true)
      expect(registry.has('items.{id:3}.value')).toBe(false)
      expect(registry.has('items.{id:1}')).toBe(false)
      expect(registry.has('items.{id:2}')).toBe(false)
    })

    test('filtered items give access to nested properties', () => {
      const state = createTestData()
      const { proxy } = trackState(state)
      const filtered = proxy.items.filter((item) => item.id > 3)
      expect(filtered[0].nested.count).toBe(4)
      expect(filtered[1].nested.count).toBe(5)
    })

    test('callback receives correct index and array arguments', () => {
      const state = createTestData()
      const { proxy } = trackState(state)
      const seen: number[] = []
      proxy.items.filter((_item, index, arr) => {
        seen.push(index)
        expect(arr).toBe(state.items)
        return false
      })
      expect(seen).toEqual([0, 1, 2, 3, 4])
    })
  })

  describe('slice()', () => {
    test('returns the raw sliced items', () => {
      const state = createTestData()
      const { proxy } = trackState(state)
      const sliced = proxy.items.slice(1, 3)
      expect(sliced).toEqual([state.items[1], state.items[2]])
      expect(sliced[0]).toBe(state.items[1])
      expect(getProxyPath(sliced[0])).toBeUndefined()
    })

    test('slice with no arguments returns a raw copy of all items', () => {
      const state = createTestData()
      const { proxy } = trackState(state)
      const sliced = proxy.items.slice()
      expect(sliced).toEqual([...state.items])
      expect(sliced).not.toBe(state.items)
    })

    test('depends on the whole array, not on each sliced element', () => {
      const state = createTestData()
      const { proxy, registry } = trackState(state)
      proxy.items.slice(2, 3)

      expect(registry.has('items')).toBe(true)
      expect(registry.has('items.{id:3}')).toBe(false)
    })

    test.each([
      [[Number.NaN]],
      [[0, null]],
      [[1, undefined]],
      [['1', '3']],
      [[1.5, 3.7]],
      [[-Infinity, Infinity]],
    ])('matches native slice for arguments %j', (args) => {
      const state = createTestData()
      const { proxy } = trackState(state)
      const slice = proxy.items.slice as (...a: unknown[]) => unknown[]
      const nativeSlice = state.items.slice as (...a: unknown[]) => unknown[]
      expect(slice.apply(proxy.items, args)).toEqual(
        nativeSlice.apply(state.items, args),
      )
    })
  })

  describe('thisArg', () => {
    const methods = [
      'find',
      'findLast',
      'findIndex',
      'findLastIndex',
      'filter',
      'map',
      'some',
      'every',
    ] as const

    test.each(methods)('%s() calls the callback with thisArg', (method) => {
      const state = createTestData()
      const { proxy } = trackState(state)
      const thisArg = { marker: true }
      const seen: unknown[] = []
      const callback = function (this: unknown) {
        seen.push(this)
        return false
      }
      const fn = proxy.items[method] as (
        cb: (...a: unknown[]) => unknown,
        thisArg: unknown,
      ) => unknown
      fn.call(proxy.items, callback, thisArg)
      expect(seen.length).toBeGreaterThan(0)
      for (const value of seen) expect(value).toBe(thisArg)
    })
  })

  describe('results match the native method', () => {
    test.each<[string, (items: readonly ItemData[]) => unknown, unknown]>([
      ['some() true', (items) => items.some((item) => item.value > 40), true],
      [
        'some() false',
        (items) => items.some((item) => item.value > 100),
        false,
      ],
      ['every() true', (items) => items.every((item) => item.value > 0), true],
      [
        'every() false',
        (items) => items.every((item) => item.value > 25),
        false,
      ],
      [
        'find() missing',
        (items) => items.find((item) => item.id === 999),
        undefined,
      ],
      [
        'findLast() missing',
        (items) => items.findLast((item) => item.id === 999),
        undefined,
      ],
      [
        'findIndex() found',
        (items) => items.findIndex((item) => item.id === 3),
        2,
      ],
      [
        'findIndex() missing',
        (items) => items.findIndex((item) => item.id === 999),
        -1,
      ],
      [
        'findLastIndex() missing',
        (items) => items.findLastIndex((item) => item.id === 999),
        -1,
      ],
      [
        'filter() above a value',
        (items) => items.filter((item) => item.value > 30).length,
        2,
      ],
      [
        'filter() below a value',
        (items) => items.filter((item) => item.value < 30).length,
        2,
      ],
      [
        'filter() no matches',
        (items) => items.filter((item) => item.id > 100),
        [],
      ],
      [
        'slice() negative start',
        (items) => items.slice(-2).map((item) => item.id),
        [4, 5],
      ],
      [
        'slice() negative start and end',
        (items) => items.slice(-3, -1).map((item) => item.id),
        [3, 4],
      ],
      [
        'slice() out-of-bounds indices',
        (items) => items.slice(-100, 100).length,
        5,
      ],
    ])('%s on objects', (_name, run, expected) => {
      const { proxy } = trackState(createTestData())
      expect(run(proxy.items)).toEqual(expected)
    })

    test.each<
      [string, unknown[], (items: readonly unknown[]) => unknown, unknown]
    >([
      [
        'find() on primitives',
        [10, 20, 30, 40, 50],
        (a) => a.find((n) => (n as number) > 25),
        30,
      ],
      ['includes() found', [10, 20, 30, 40, 50], (a) => a.includes(30), true],
      [
        'includes() missing',
        [10, 20, 30, 40, 50],
        (a) => a.includes(99),
        false,
      ],
      [
        'includes() fromIndex past an earlier match',
        [10, 20, 30, 20, 50],
        (a) => a.includes(20, 2),
        true,
      ],
      [
        'includes() fromIndex after the only match',
        [10, 20, 30, 20, 50],
        (a) => a.includes(10, 1),
        false,
      ],
      ['indexOf() found', [10, 20, 30, 40, 50], (a) => a.indexOf(30), 2],
      ['indexOf() missing', [10, 20, 30], (a) => a.indexOf(99), -1],
      [
        'indexOf() first of duplicates',
        [1, 2, 3, 2, 5],
        (a) => a.indexOf(2),
        1,
      ],
      ['indexOf() fromIndex', [1, 2, 3, 2, 5], (a) => a.indexOf(2, 2), 3],
      [
        'lastIndexOf() found',
        [10, 20, 30, 20, 50],
        (a) => a.lastIndexOf(20),
        3,
      ],
      ['lastIndexOf() missing', [10, 20, 30], (a) => a.lastIndexOf(99), -1],
      ['join() separator', [1, 2, 3, 4, 5], (a) => a.join(','), '1,2,3,4,5'],
      [
        'join() custom separator',
        ['a', 'b', 'c'],
        (a) => a.join(' - '),
        'a - b - c',
      ],
      ['join() default separator', [1, 2, 3], (a) => a.join(), '1,2,3'],
      ['toString()', [1, 2, 3], (a) => a.toString(), '1,2,3'],
      [
        'toLocaleString()',
        [1, 2, 3],
        (a) => typeof a.toLocaleString(),
        'string',
      ],
      [
        'concat() one array',
        [1, 2, 3],
        (a) => a.concat([4, 5]),
        [1, 2, 3, 4, 5],
      ],
      [
        'concat() several arrays',
        [1, 2],
        (a) => a.concat([3, 4], [5, 6]),
        [1, 2, 3, 4, 5, 6],
      ],
      ['flat()', [[1, 2], [3, 4], [5]], (a) => a.flat(), [1, 2, 3, 4, 5]],
      [
        'flat(1)',
        [[[1, 2]], [[3, 4]]],
        (a) => a.flat(1),
        [
          [1, 2],
          [3, 4],
        ],
      ],
      ['flat(2)', [[[1, 2]], [[3, 4]]], (a) => a.flat(2), [1, 2, 3, 4]],
    ])('%s', (_name, values, run, expected) => {
      const { proxy } = trackState(deepFreeze({ values }))
      expect(run(proxy.values)).toEqual(expected)
    })
  })

  describe('some()', () => {
    test('short-circuits on first match', () => {
      const state = createTestData()
      const { proxy } = trackState(state)
      let callCount = 0
      proxy.items.some((item) => {
        callCount++
        return item.id === 2
      })
      expect(callCount).toBe(2) // stops after finding id:2 at index 1
    })

    test('callback receives raw values', () => {
      const state = createTestData()
      const { proxy } = trackState(state)
      proxy.items.some((item) => {
        expect(getProxyPath(item)).toBeUndefined()
        return false
      })
    })

    test('does not register element signals', () => {
      const state = createTestData()
      const { proxy, registry } = trackState(state)
      proxy.items.some((item) => item.id === 3)
      expect(registry.has('items.{id:1}.value')).toBe(false)
      expect(registry.has('items.{id:3}.value')).toBe(false)
    })
  })

  describe('every()', () => {
    test('short-circuits on first failure', () => {
      const state = createTestData()
      const { proxy } = trackState(state)
      let callCount = 0
      proxy.items.every((item) => {
        callCount++
        return item.value < 25
      })
      // items: 10, 20, 30 — fails at index 2 (value 30)
      expect(callCount).toBe(3)
    })
  })

  describe('concat()', () => {
    test('concat with no arguments creates a shallow copy of raw values', () => {
      const state = createTestData()
      const { proxy } = trackState(state)
      const copy = proxy.items.concat()
      expect(copy).toHaveLength(5)
      expect(copy[0].id).toBe(1)
      expect(getProxyPath(copy[0])).toBeUndefined()
    })
  })

  describe('map()', () => {
    test('primitive results register a column signal, not element signals', () => {
      const state = createTestData()
      const { proxy, registry } = trackState(state)
      const mapped = proxy.items.map((item) => item.value * 2)
      expect(mapped).toEqual([20, 40, 60, 80, 100])
      expect(registry.has('items.{*}.value')).toBe(true)
      expect(registry.has('items.{id:1}.value')).toBe(false)
      expect(registry.has('items.{id:1}')).toBe(false)
    })

    test('identity mapping returns raw elements with identity dependencies', () => {
      const state = createTestData()
      const { proxy, registry } = trackState(state)
      const mapped = proxy.items.map((item) => item)
      expect(mapped).toEqual([...state.items])
      expect(mapped[0]).toBe(state.items[0])
      for (let id = 1; id <= 5; id++) {
        expect(registry.has(`items.{id:${id}}`)).toBe(true)
      }
    })

    test('tracking proxies returned from elsewhere come back raw with a dependency on their container', () => {
      const state = deepFreeze({
        ids: [2, 1],
        entities: {
          1: { id: 1, name: 'one' },
          2: { id: 2, name: 'two' },
        } as Record<number, { id: number; name: string }>,
      })
      const { proxy, registry } = trackState(state)
      const all = proxy.ids.map((id) => proxy.entities[id])
      expect(all).toEqual([state.entities[2], state.entities[1]])
      expect(all[0]).toBe(state.entities[2])
      expect(getProxyPath(all[0])).toBeUndefined()
      // Mapping the collection depends on the container as a whole, not on
      // each element: the container is replaced whenever any element is.
      expect(registry.has('entities')).toBe(true)
      expect(registry.has('entities.2')).toBe(false)
      expect(registry.has('entities.1')).toBe(false)
      // Primitive ids fall back to the coarse array signal
      expect(registry.has('ids')).toBe(true)
    })

    test('fresh objects that embed the element get the raw element, not the recorder', () => {
      const state = createTestData()
      const { proxy, registry } = trackState(state)
      const calls: number[] = []
      const mapped = proxy.items.map((item, i) => {
        calls.push(i)
        return { item, doubled: item.value * 2 }
      })
      expect(mapped.map((m) => m.item)).toEqual([...state.items])
      expect(mapped[0].item).toBe(state.items[0])
      expect(mapped[4].item).toBe(state.items[4])
      expect(mapped.map((m) => m.doubled)).toEqual([20, 40, 60, 80, 100])
      // The first element is scanned twice (recorder, then raw); the rest once
      expect(calls).toEqual([0, 0, 1, 2, 3, 4])
      // Embedded elements force the coarse array dependency
      expect(registry.has('items')).toBe(true)
    })

    test('nested object reads fall back to the coarse array signal', () => {
      const state = createTestData()
      const { proxy, registry } = trackState(state)
      const counts = proxy.items.map((item) => item.nested.count)
      expect(counts).toEqual([1, 2, 3, 4, 5])
      expect(registry.has('items')).toBe(true)
      expect(registry.has('items.{*}.nested')).toBe(false)
    })

    test('callback receives correct index and array arguments', () => {
      const state = createTestData()
      const { proxy } = trackState(state)
      const seen: number[] = []
      proxy.items.map((_item, index, arr) => {
        seen.push(index)
        expect(arr).toBe(state.items)
        return index
      })
      expect(seen).toEqual([0, 1, 2, 3, 4])
    })
  })

  describe('Non-overridden methods (pass-through)', () => {
    test.each<[string, (items: readonly ItemData[]) => unknown, unknown]>([
      [
        'forEach()',
        (items) => {
          const values: number[] = []
          items.forEach((item) => values.push(item.value))
          return values
        },
        [10, 20, 30, 40, 50],
      ],
      [
        'reduce()',
        (items) => items.reduce((acc, item) => acc + item.value, 0),
        150,
      ],
      [
        'reduceRight()',
        (items) =>
          items.reduceRight((acc: number[], item) => {
            acc.push(item.id)
            return acc
          }, []),
        [5, 4, 3, 2, 1],
      ],
    ])('%s callbacks read values through the proxy', (_name, run, expected) => {
      const { proxy } = trackState(createTestData())
      expect(run(proxy.items)).toEqual(expected)
    })
  })

  describe('Signal tracking precision', () => {
    test('find() registers the column read by the callback plus the result identity', () => {
      const state = createTestData()
      const { proxy, registry } = trackState(state)

      // Simulate what a selector does: find + read properties
      const item = proxy.items.find((i) => i.id === 3)!
      expect(item.value).toBe(30)
      expect(item.nested.count).toBe(3)

      expect(registry.debugPaths().sort()).toEqual(
        ['items.{*}.id', 'items.{id:3}', 'items.@@insertOrReorder'].sort(),
      )
    })

    test('filter() registers the column read by the callback plus matching identities', () => {
      const state = createTestData()
      const { proxy, registry } = trackState(state)

      const highValue = proxy.items.filter((i) => i.value > 30)
      expect(highValue.map((i) => i.value)).toEqual([40, 50])

      expect(registry.debugPaths().sort()).toEqual(
        [
          'items.{*}.value',
          'items.{id:4}',
          'items.{id:5}',
          'items.@@append',
          'items.@@insertOrReorder',
          'items.@@remove',
        ].sort(),
      )
    })

    test('primitive-returning methods register no element signals', () => {
      const state = createTestData()
      const { proxy, registry } = trackState(state)

      // Call several primitive-returning methods
      proxy.items.some((i) => i.id === 3)
      proxy.items.every((i) => i.value > 0)
      proxy.items.findIndex((i) => i.id === 4)

      // No element-level signals should exist
      for (let id = 1; id <= 5; id++) {
        expect(registry.has(`items.{id:${id}}.value`)).toBe(false)
        expect(registry.has(`items.{id:${id}}.id`)).toBe(false)
      }
    })

    test('selectById pattern: find + read is efficient', () => {
      // This is the exact entity-list-array benchmark pattern
      const items = Array.from({ length: 100 }, (_, i) =>
        deepFreeze({
          id: i,
          value: i * 10,
          label: `Item ${i}`,
          category: 'A',
          updatedAt: Date.now(),
        }),
      )
      const state = deepFreeze(items)
      const registry = createRegistry()
      const proxy = createTrackingProxy(state, 'items', registry)

      // selectById pattern
      const found = proxy.find((i) => i.id === 42)!
      expect(found.value).toBe(420)
      expect(found.label).toBe('Item 42')

      // One column signal for the scan, one identity signal for the match,
      // and nothing for the other 99 entities
      expect(registry.has('items.{*}.id')).toBe(true)
      expect(registry.has('items.{id:42}')).toBe(true)
      expect(registry.has('items.{id:42}.value')).toBe(false)
      expect(registry.has('items.{id:41}')).toBe(false)
      expect(registry.has('items.{id:43}')).toBe(false)
      expect(registry.size()).toBe(3)
    })
  })

  describe('Edge cases', () => {
    test('empty array', () => {
      const state = deepFreeze({ items: [] as { id: number }[] })
      const { proxy } = trackState(state)
      expect(proxy.items.find(() => true)).toBeUndefined()
      expect(proxy.items.filter(() => true)).toEqual([])
      expect(proxy.items.some(() => true)).toBe(false)
      expect(proxy.items.every(() => true)).toBe(true)
      expect(proxy.items.indexOf({ id: 1 })).toBe(-1)
      expect(proxy.items.join(',')).toBe('')
    })

    test('single-element array', () => {
      const state = deepFreeze({ items: [{ id: 1, value: 10 }] })
      const { proxy } = trackState(state)
      const found = proxy.items.find((i) => i.id === 1)
      expect(found).toBeDefined()
      expect(found!.value).toBe(10)
    })

    test('array of primitives (no identity detection)', () => {
      const state = deepFreeze({ nums: [5, 10, 15, 20, 25] })
      const { proxy } = trackState(state)
      expect(proxy.nums.find((n) => n > 12)).toBe(15)
      expect(proxy.nums.filter((n) => n > 12)).toEqual([15, 20, 25])
      expect(proxy.nums.some((n) => n > 20)).toBe(true)
      expect(proxy.nums.indexOf(15)).toBe(2)
    })

    test('nested array access', () => {
      const state = deepFreeze({
        groups: [
          {
            id: 1,
            items: [
              { id: 10, name: 'a' },
              { id: 11, name: 'b' },
            ],
          },
          { id: 2, items: [{ id: 20, name: 'c' }] },
        ],
      })
      const { proxy } = trackState(state)
      const group = proxy.groups.find((g) => g.id === 1)!
      const item = group.items.find((i) => i.id === 11)!
      expect(item.name).toBe('b')
    })

    test('chained array methods', () => {
      const state = createTestData()
      const { proxy } = trackState(state)
      // filter then find — both should work with overrides
      const highValue = proxy.items.filter((i) => i.value > 20)
      // highValue is a plain array of raw items (not a tracking proxy itself)
      // so .find on it will use normal Array.prototype.find
      const found = highValue.find((i) => i.id === 4)
      expect(found).toBeDefined()
      expect(found!.value).toBe(40)
    })

    test.each<[string, (items: readonly ItemData[]) => unknown, unknown]>([
      ['length', (items) => items.length, 5],
      [
        'for...of',
        (items) => {
          const ids: number[] = []
          for (const item of items) ids.push(item.id)
          return ids
        },
        [1, 2, 3, 4, 5],
      ],
      ['spread', (items) => [...items].map((item) => item.id), [1, 2, 3, 4, 5]],
      ['Array.isArray', (items) => Array.isArray(items), true],
      [
        'destructuring',
        (items) => {
          const [first, second] = items
          return [first.id, second.id]
        },
        [1, 2],
      ],
    ])('%s works on the proxied array', (_name, run, expected) => {
      const { proxy } = trackState(createTestData())
      expect(run(proxy.items)).toEqual(expected)
    })
  })
})

// ─── Array method dependency tracking ───
// These tests verify which signals are registered when using array methods
// through the tracking proxy, and whether state changes trigger re-evaluation.
// The pattern simulates what useSignalSelector does: computed → proxy → selector → diff → re-eval.

describe('array method dependency tracking', () => {
  type TodoItem = { id: number; text: string; done: boolean }
  type TodoState = { items: TodoItem[] }

  /**
   * Create a frozen state. For structural sharing, pass existing items unchanged.
   * @param items - Array of todo items
   * @returns Deeply frozen TodoState
   */
  function makeFrozenState(items: TodoItem[]): TodoState {
    return Object.freeze({
      items: Object.freeze(items.map((i) => Object.freeze(i))),
    }) as TodoState
  }

  /**
   * Simulate Immer-style structural sharing: only replace the item that changed.
   * @param state - Current state
   * @param id - ID of item to update
   * @param patch - Partial fields to merge
   * @returns New frozen state with structural sharing
   */
  function updateItem(
    state: TodoState,
    id: number,
    patch: Partial<TodoItem>,
  ): TodoState {
    return Object.freeze({
      items: Object.freeze(
        state.items.map((item) =>
          item.id === id ? Object.freeze({ ...item, ...patch }) : item,
        ),
      ),
    }) as TodoState
  }

  /**
   * Simulate what useSignalSelector does: run selector in a computed with leaf tracking.
   * @param getState - Returns current state
   * @param selector - Selector function to run through tracking proxy
   * @param registry - Signal registry for dependency tracking
   * @returns Object with computed, call count getter, and stop function
   */
  function createSelectorComputed<S extends object, R>(
    getState: () => S,
    selector: (state: S) => R,
    registry: PathSignalRegistry,
  ) {
    let callCount = 0
    const scope = alienEngine.createScope()

    const computed = scope.run(() =>
      alienEngine.computed(() => {
        callCount++
        const state = getState()

        const leafTracker = createLeafTracker()
        registry.evaluation.tracker = leafTracker

        const proxy = createTrackingProxy(state, '', registry)
        const result = selector(proxy as S)

        // Terminal object dependency (same as useSignalSelector)
        const proxyPath = getProxyPath(result)
        if (proxyPath !== undefined) {
          registry.getOrCreate(proxyPath, result).get()
        }

        // Deferred enumeration + leaf object tracking (same as useSignalSelector)
        finalizeDependencies(leafTracker, registry)
        registry.evaluation.tracker = null

        return result
      }),
    )

    return {
      computed,
      getCallCount: () => callCount,
      stop: () => scope.stop(),
    }
  }

  /**
   * Append an item with structural sharing (existing item refs reused).
   * @param state - Current state
   * @param item - New item to append
   * @returns New frozen state
   */
  function appendItem(state: TodoState, item: TodoItem): TodoState {
    return Object.freeze({
      items: Object.freeze([...state.items, Object.freeze(item)]),
    }) as TodoState
  }

  /**
   * Remove an item by id with structural sharing.
   * @param state - Current state
   * @param id - ID of item to remove
   * @returns New frozen state
   */
  function removeItem(state: TodoState, id: number): TodoState {
    return Object.freeze({
      items: Object.freeze(state.items.filter((i) => i.id !== id)),
    }) as TodoState
  }

  /**
   * Insert an item at an index with structural sharing.
   * @param state - Current state
   * @param index - Position to insert at
   * @param item - New item
   * @returns New frozen state
   */
  function insertItem(
    state: TodoState,
    index: number,
    item: TodoItem,
  ): TodoState {
    const items = [...state.items]
    items.splice(index, 0, Object.freeze(item) as TodoItem)
    return Object.freeze({ items: Object.freeze(items) }) as TodoState
  }

  const todo = (id: number, text: string, done: boolean): TodoItem => ({
    id,
    text,
    done,
  })

  const find = (s: TodoState) => s.items.find((x) => x.done)?.text
  const findOrNone = (s: TodoState) =>
    s.items.find((x) => x.done)?.text ?? 'none'
  const findIndex = (s: TodoState) => s.items.findIndex((x) => x.done)
  const filter = (s: TodoState) =>
    s.items
      .filter((x) => x.done)
      .map((x) => x.text)
      .join(',')
  const some = (s: TodoState) => s.items.some((x) => x.done)
  const every = (s: TodoState) => s.items.every((x) => x.done)
  const mapText = (s: TodoState) => s.items.map((x) => x.text).join(',')

  interface DependencyCase {
    name: string
    items: TodoItem[]
    selector: (state: TodoState, initial: TodoState) => unknown
    change: (state: TodoState) => TodoState
    before: unknown
    after: unknown
    reruns: boolean
  }

  /**
   * Run the selector once, apply `change`, reconcile, and check the new
   * result and whether the selector ran again.
   * @param testCase - The case to run
   */
  function runDependencyCase({
    items,
    selector,
    change,
    before,
    after,
    reruns,
  }: DependencyCase) {
    const initial = makeFrozenState(items)
    let state = initial
    const registry = createRegistry()
    const {
      computed: c,
      getCallCount,
      stop,
    } = createSelectorComputed(
      () => state,
      (s: TodoState) => selector(s, initial),
      registry,
    )

    expect(c.get()).toBe(before)
    expect(getCallCount()).toBe(1)

    const prevState = state
    state = change(state)
    reconcileState(prevState, state, registry, alienEngine)
    expect(c.get()).toBe(after)
    expect(getCallCount()).toBe(reruns ? 2 : 1)

    stop()
  }

  // Element and property changes. `updateItem` keeps the other item refs.
  it.each<DependencyCase>([
    {
      name: 'find re-runs when the matched element changes',
      items: [todo(1, 'a', false), todo(2, 'b', true), todo(3, 'c', false)],
      selector: find,
      change: (s) => updateItem(s, 2, { text: 'b-updated' }),
      before: 'b',
      after: 'b-updated',
      reruns: true,
    },
    {
      name: 'find re-runs when a non-matching element becomes done',
      items: [todo(1, 'a', false), todo(2, 'b', true), todo(3, 'c', false)],
      selector: find,
      change: (s) => updateItem(s, 1, { done: true }),
      before: 'b',
      after: 'a',
      reruns: true,
    },
    {
      name: 'find re-runs when a new element is added (no structural sharing)',
      items: [todo(1, 'a', false)],
      selector: findOrNone,
      change: () => makeFrozenState([todo(1, 'a', false), todo(2, 'b', true)]),
      before: 'none',
      after: 'b',
      reruns: true,
    },
    {
      name: 'filter re-runs when a matched element changes',
      items: [todo(1, 'a', true), todo(2, 'b', false), todo(3, 'c', true)],
      selector: filter,
      change: (s) => updateItem(s, 1, { text: 'a-updated' }),
      before: 'a,c',
      after: 'a-updated,c',
      reruns: true,
    },
    {
      name: 'filter re-runs when a non-matching element becomes done',
      items: [todo(1, 'a', true), todo(2, 'b', false), todo(3, 'c', true)],
      selector: filter,
      change: (s) => updateItem(s, 2, { done: true }),
      before: 'a,c',
      after: 'a,b,c',
      reruns: true,
    },
    {
      name: 'some re-runs when the result changes from true to false',
      items: [todo(1, 'a', false), todo(2, 'b', true)],
      selector: some,
      change: (s) => updateItem(s, 2, { done: false }),
      before: true,
      after: false,
      reruns: true,
    },
    {
      name: 'every re-runs when one element becomes not done',
      items: [todo(1, 'a', true), todo(2, 'b', true)],
      selector: every,
      change: (s) => updateItem(s, 1, { done: false }),
      before: true,
      after: false,
      reruns: true,
    },
    {
      name: 'map tracks all elements and re-runs when any element text changes',
      items: [todo(1, 'a', false), todo(2, 'b', false), todo(3, 'c', false)],
      selector: mapText,
      change: (s) => updateItem(s, 3, { text: 'c-updated' }),
      before: 'a,b,c',
      after: 'a,b,c-updated',
      reruns: true,
    },
    {
      // Only `text` was read, through the column signal, so `done` is not a dependency.
      name: 'map does not re-run when an unread property (done) changes',
      items: [todo(1, 'a', false), todo(2, 'b', false)],
      selector: mapText,
      change: (s) => updateItem(s, 1, { done: true }),
      before: 'a,b',
      after: 'a,b',
      reruns: false,
    },
    {
      name: 'includes re-runs when the array structure changes',
      items: [todo(1, 'a', false), todo(2, 'b', false)],
      selector: (s, initial) => s.items.includes(initial.items[0]),
      change: () => makeFrozenState([todo(2, 'b', false)]),
      before: true,
      after: false,
      reruns: true,
    },
    {
      name: 'slice(0, 2) re-runs when the array gains elements',
      items: [todo(1, 'a', false)],
      selector: (s) =>
        s.items
          .slice(0, 2)
          .map((x) => x.text)
          .join(','),
      change: () => makeFrozenState([todo(1, 'a', false), todo(2, 'b', false)]),
      before: 'a',
      after: 'a,b',
      reruns: true,
    },
    {
      name: 'slice(1, 2) re-runs when a sliced element changes',
      items: [todo(1, 'a', false), todo(2, 'b', false)],
      selector: (s) => s.items.slice(1, 2)[0].text,
      change: (s) => makeFrozenState([s.items[0], todo(2, 'B', false)]),
      before: 'b',
      after: 'B',
      reruns: true,
    },
    {
      name: 'findIndex re-runs when an earlier element becomes done',
      items: [todo(1, 'a', false), todo(2, 'b', true)],
      selector: findIndex,
      change: (s) => updateItem(s, 1, { done: true }),
      before: 1,
      after: 0,
      reruns: true,
    },
  ])('$name', runDependencyCase)

  // Structural signal matrix (append / insertOrReorder / remove).
  // Each scan method subscribes to a specific subset of structural signals
  // depending on whether it matched. These cases cover both the "should
  // re-run" and "should NOT re-run" cells of the matrix.
  it.each<DependencyCase>([
    {
      name: 'find (matched) does not re-run on append',
      items: [todo(1, 'a', false), todo(2, 'b', true)],
      selector: find,
      change: (s) => appendItem(s, todo(3, 'c', true)),
      before: 'b',
      after: 'b',
      reruns: false,
    },
    {
      name: 'find (matched) does not re-run when a later element is removed',
      items: [todo(1, 'a', false), todo(2, 'b', true), todo(3, 'c', false)],
      selector: find,
      change: (s) => removeItem(s, 3),
      before: 'b',
      after: 'b',
      reruns: false,
    },
    {
      name: 'find (matched) re-runs when a matching element is inserted before the match',
      items: [todo(1, 'a', false), todo(3, 'c', true)],
      selector: find,
      change: (s) => insertItem(s, 1, todo(2, 'b', true)),
      before: 'c',
      after: 'b',
      reruns: true,
    },
    {
      name: 'find (matched) does not re-run when an untracked prop of a non-matched element changes',
      items: [todo(1, 'a', false), todo(2, 'b', true)],
      selector: find,
      change: (s) => updateItem(s, 1, { text: 'a-changed' }),
      before: 'b',
      after: 'b',
      reruns: false,
    },
    {
      name: 'findIndex (matched) re-runs when an earlier element is removed (index shifts)',
      items: [todo(1, 'a', false), todo(2, 'b', true), todo(3, 'c', false)],
      selector: findIndex,
      change: (s) => removeItem(s, 1),
      before: 1,
      after: 0,
      reruns: true,
    },
    {
      name: 'some (true) re-runs when the witness element is removed',
      items: [todo(1, 'a', false), todo(2, 'b', true)],
      selector: some,
      change: (s) => removeItem(s, 2),
      before: true,
      after: false,
      reruns: true,
    },
    {
      name: 'some (true) does not re-run on append',
      items: [todo(1, 'a', true)],
      selector: some,
      change: (s) => appendItem(s, todo(2, 'b', false)),
      before: true,
      after: true,
      reruns: false,
    },
    {
      name: 'every (true) re-runs on append (new element might fail predicate)',
      items: [todo(1, 'a', true)],
      selector: every,
      change: (s) => appendItem(s, todo(2, 'b', false)),
      before: true,
      after: false,
      reruns: true,
    },
    {
      name: 'every (true) does not re-run when an element is removed',
      items: [todo(1, 'a', true), todo(2, 'b', true)],
      selector: every,
      change: (s) => removeItem(s, 2),
      before: true,
      after: true,
      reruns: false,
    },
    {
      name: 'every (false) re-runs when the counterexample is removed',
      items: [todo(1, 'a', true), todo(2, 'b', false)],
      selector: every,
      change: (s) => removeItem(s, 2),
      before: false,
      after: true,
      reruns: true,
    },
    {
      name: 'filter re-runs when a matching element is removed',
      items: [todo(1, 'a', true), todo(2, 'b', false), todo(3, 'c', true)],
      selector: filter,
      change: (s) => removeItem(s, 3),
      before: 'a,c',
      after: 'a',
      reruns: true,
    },
    {
      name: 'filter re-runs on append',
      items: [todo(1, 'a', true)],
      selector: filter,
      change: (s) => appendItem(s, todo(2, 'b', true)),
      before: 'a',
      after: 'a,b',
      reruns: true,
    },
    {
      name: 'find (missed) re-runs on append',
      items: [todo(1, 'a', false)],
      selector: findOrNone,
      change: (s) => appendItem(s, todo(2, 'b', true)),
      before: 'none',
      after: 'b',
      reruns: true,
    },
  ])('structural signal matrix: $name', runDependencyCase)

  it('primitive elements fall back to coarse array signal (any change re-runs)', () => {
    type NumState = { nums: number[] }
    let state = Object.freeze({
      nums: Object.freeze([1, 2, 3]),
    }) as NumState
    const registry = createRegistry()

    const {
      computed: c,
      getCallCount,
      stop,
    } = createSelectorComputed(
      () => state,
      (s: NumState) => s.nums.find((x) => x > 2),
      registry,
    )

    expect(c.get()).toBe(3)
    expect(getCallCount()).toBe(1)

    const prevState = state
    state = Object.freeze({ nums: Object.freeze([1, 2, 3, 4]) }) as NumState
    reconcileState(prevState, state, registry, alienEngine)
    expect(c.get()).toBe(3)
    expect(getCallCount()).toBe(2)

    stop()
  })
})

// Regression guard for dependency churn with memoized collection selectors.
//
// Several hooks share `selectAllComments` (RTK entity-adapter `selectAll`
// shape: `ids.map(id => entities[id])`). Whichever hook happens to run the
// map on a Reselect cache miss is the only one that reads the elements. If
// that read registered one signal per element, the next time that hook
// re-ran for an unrelated reason it would get a cache hit, read no elements,
// and alien-signals would drop every element dependency — releasing all of
// them from the registry — only for the next comments change to recreate
// them all. With 1000 comments and a dispatch every 25 ms that teardown and
// rebuild dominated the derived-selectors benchmark.
//
// A mapped collection is a read of the whole container, so the dependency
// belongs on the container (`comments.entities`), which every hook holds
// stably.

interface Comment {
  id: number
  postId: number
  text: string
}
interface Post {
  id: number
  score: number
}
interface State {
  posts: { ids: number[]; entities: Record<number, Post> }
  comments: { ids: number[]; entities: Record<number, Comment> }
}

const NUM_POSTS = 5
const NUM_COMMENTS = 50
const NUM_HOOKS = 6

function makeState(): State {
  const posts: State['posts'] = { ids: [], entities: {} }
  const comments: State['comments'] = { ids: [], entities: {} }
  for (let i = 1; i <= NUM_POSTS; i++) {
    posts.ids.push(i)
    posts.entities[i] = { id: i, score: 0 }
  }
  for (let i = 1; i <= NUM_COMMENTS; i++) {
    comments.ids.push(i)
    comments.entities[i] = { id: i, postId: (i % NUM_POSTS) + 1, text: 'c' + i }
  }
  return { posts, comments }
}

function addComment(state: State, postId: number): State {
  const id = state.comments.ids.length + 1
  return {
    ...state,
    comments: {
      ids: [...state.comments.ids, id],
      entities: {
        ...state.comments.entities,
        [id]: { id, postId, text: 'c' + id },
      },
    },
  }
}

function updateScore(state: State, postId: number, score: number): State {
  return {
    ...state,
    posts: {
      ...state.posts,
      entities: {
        ...state.posts.entities,
        [postId]: { ...state.posts.entities[postId], score },
      },
    },
  }
}

function expectedCommentCount(state: State, postId: number): number {
  return Object.values(state.comments.entities).filter(
    (c) => c.postId === postId,
  ).length
}

const selectAllComments = createSelector(
  [(s: State) => s.comments.ids, (s: State) => s.comments.entities],
  (ids, entities) => ids.map((id) => entities[id]),
)
const selectPostById = (s: State, postId: number) => s.posts.entities[postId]

const selectPostWithComments = createSelector(
  [(s: State, postId: number) => selectPostById(s, postId), selectAllComments],
  (post, comments) => ({
    ...post,
    commentCount: comments.filter((c) => c.postId === post.id).length,
  }),
)

// Mirrors useSignalSelector's deep tier: a computed with leaf-object tracking
// plus an effect subscribed to it, so that dropping the last subscriber of a
// path signal releases it from the registry.
function mountHook<R>(
  getState: () => State,
  selector: (s: State) => R,
  registry: PathSignalRegistry,
) {
  let evals = 0
  let last: R | undefined
  const scope = alienEngine.createScope()
  scope.run(() => {
    const computed = alienEngine.computed(() => {
      evals++
      const leafTracker = createLeafTracker()
      registry.evaluation.tracker = leafTracker
      const proxy = createTrackingProxy(getState(), '', registry)
      const result = selector(proxy as State)
      const proxyPath = getProxyPath(result)
      if (proxyPath !== undefined) registry.getOrCreate(proxyPath, result).get()
      finalizeDependencies(leafTracker, registry)
      registry.evaluation.tracker = null
      return result
    })
    alienEngine.effect(() => {
      last = computed.get()
    })
  })
  return {
    getEvals: () => evals,
    getLast: () => last,
    stop: () => scope.stop(),
  }
}

// Records which path signals the registry creates and releases.
function instrument(registry: PathSignalRegistry) {
  let created: string[] = []
  let released: string[] = []
  const origGetOrCreate = registry.getOrCreate
  const origRelease = registry.release
  registry.getOrCreate = (path, value) => {
    if (!registry.has(path)) created.push(path)
    return origGetOrCreate(path, value)
  }
  registry.release = (path, node) => {
    released.push(path)
    return origRelease(path, node)
  }
  return {
    drain() {
      const snapshot = { created, released }
      created = []
      released = []
      return snapshot
    },
  }
}

const isElementPath = (p: string) => /^comments\.entities\.\d+/.test(p)

describe('dependency churn with memoized collection selectors', () => {
  it('keeps element signals stable when a shared selectAll is memoized', () => {
    const registry = createRegistry()
    const recorder = instrument(registry)
    let state = makeState()
    const getState = () => state

    const hookPostIds = Array.from(
      { length: NUM_HOOKS },
      (_, i) => (i % NUM_POSTS) + 1,
    )
    const hooks = hookPostIds.map((postId) =>
      mountHook(
        getState,
        (s) => selectPostWithComments(s, postId).commentCount,
        registry,
      ),
    )

    const mount = recorder.drain()
    expect(mount.created.filter(isElementPath)).toEqual([])
    expect(registry.has('comments.entities')).toBe(true)
    expect(registry.has('comments.ids')).toBe(true)

    const dispatch = (next: State) => {
      const prev = state
      state = next
      const before = hooks.map((h) => h.getEvals())
      reconcileState(prev, next, registry, alienEngine)
      const evalDeltas = hooks.map((h, i) => h.getEvals() - before[i])
      const { created, released } = recorder.drain()
      hooks.forEach((h, i) => {
        expect(h.getLast()).toBe(expectedCommentCount(state, hookPostIds[i]))
      })
      return { evalDeltas, created, released }
    }

    const commentsChanged = () => hooks.map(() => 1)
    const onlyPost = (postId: number) =>
      hookPostIds.map((id) => (id === postId ? 1 : 0))

    const steps = [
      { next: () => addComment(state, 1), evals: commentsChanged() },
      { next: () => addComment(state, 2), evals: commentsChanged() },
      { next: () => updateScore(state, 3, 10), evals: onlyPost(3) },
      { next: () => addComment(state, 3), evals: commentsChanged() },
      { next: () => updateScore(state, 1, 20), evals: onlyPost(1) },
      { next: () => addComment(state, 4), evals: commentsChanged() },
      { next: () => addComment(state, 5), evals: commentsChanged() },
    ]

    for (const step of steps) {
      const { evalDeltas, created, released } = dispatch(step.next())
      expect(evalDeltas).toEqual(step.evals)
      expect(created.filter(isElementPath)).toEqual([])
      expect(released.filter(isElementPath)).toEqual([])
    }

    hooks.forEach((h) => h.stop())
  })
})
