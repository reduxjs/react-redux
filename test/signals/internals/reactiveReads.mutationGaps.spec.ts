import {
  computed,
  effect,
  endBatch,
  signal,
  startBatch,
} from '../../../src/signals/reactiveSystem'

describe('reads inside a batch', () => {
  it('still runs an effect after its signal is read', () => {
    const source = signal(1)
    const seen: number[] = []
    effect(() => {
      seen.push(source.get())
    })
    startBatch()
    source.set(2)
    source.get()
    endBatch()
    expect(seen).toEqual([1, 2])
  })

  it('still runs an effect after its computed is read', () => {
    const source = signal(1)
    const doubled = computed(() => source.get() * 2)
    const seen: number[] = []
    effect(() => {
      seen.push(doubled.get())
    })
    startBatch()
    source.set(2)
    doubled.get()
    endBatch()
    expect(seen).toEqual([2, 4])
  })
})

describe('a throwing effect', () => {
  it('leaves the other queued effects able to run after another effect throws', () => {
    const source = signal(0)
    effect(() => {
      if (source.get() === 1) throw new Error('boom')
    })
    const seen: number[] = []
    effect(() => {
      seen.push(source.get())
    })
    expect(() => source.set(1)).toThrow('boom')
    source.set(2)
    expect(seen).toEqual([0, 2])
  })
})
