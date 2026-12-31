import { describe, expect, it } from 'vitest'
import type { CoarseSub } from '../../../src/signals/segmentIndex'
import { createSegmentIndex } from '../../../src/signals/segmentIndex'

const leaf = () => ({ children: null, whole: false })

const makeSub = (key: string | null): CoarseSub => ({
  paths:
    key === null ? null : { children: new Map([[key, leaf()]]), whole: false },
  onCoarseHit() {},
})

const keysRead = (index: ReturnType<typeof createSegmentIndex>): string[] => {
  const read = new Set<string>()
  const prev = new Proxy<Record<string, unknown>>(
    {},
    {
      get(_target, key) {
        if (typeof key === 'string') read.add(key)
        return undefined
      },
    },
  )
  index.collect(prev, {})
  return [...read]
}

describe('unregistering from the path index', () => {
  it('stops collecting a sub that reads the whole state', () => {
    const index = createSegmentIndex()
    const sub = makeSub(null)
    index.register(sub)
    index.register(makeSub('a'))
    index.unregister(sub)

    expect(index.collect({ b: 1 }, { b: 2 })).toHaveLength(0)
  })

  it('drops the paths of removed subs once they outnumber the live ones', () => {
    const index = createSegmentIndex()
    const live = makeSub('live')
    index.register(live)
    const removed = ['a', 'b', 'c'].map(makeSub)
    removed.forEach(index.register)
    expect(keysRead(index).sort()).toEqual(['a', 'b', 'c', 'live'])

    removed.forEach(index.unregister)

    expect(keysRead(index)).toEqual(['live'])
    expect(index.collect({ live: 1 }, { live: 2 })).toEqual([live])
  })
})
