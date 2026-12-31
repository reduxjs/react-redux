import { renderPromotedWithReplace } from '../helpers/react'
import { promoteOnFirstHit } from '../helpers/env'

describe('tracked reads', () => {
  promoteOnFirstHit()

  it('follows elements without a key field after they swap places', () => {
    type State = { items: { v: number; w: number }[] }
    const a = { v: 1, w: 1 }
    const b = { v: 2, w: 2 }
    const { replace, seen } = renderPromotedWithReplace<State>(
      { items: [a, b] },
      (s) => `${s.items[0].v}-${s.items[1].w}`,
    )
    replace({ items: [a, b] })
    replace({ items: [b, a] })
    expect(seen.current).toBe('2-1')
    replace({ items: [{ v: 5, w: 2 }, a] })
    expect(seen.current).toBe('5-1')
  })

  it('updates a key check when a key is added with an undefined value', () => {
    type State = { form: { name: string; error?: undefined } }
    const { replace, seen } = renderPromotedWithReplace<State>(
      { form: { name: 'a' } },
      (s) => `${s.form.name}:${'error' in s.form}`,
    )
    replace({ form: { name: 'b' } })
    expect(seen.current).toBe('b:false')
    replace({ form: { name: 'b', error: undefined } })
    expect(seen.current).toBe('b:true')
  })

  it('tracks an object next to a spread sibling whose name is a prefix of its own', () => {
    type State = { item: { v: number }; items: { sub?: { v: number } } }
    const { replace, seen } = renderPromotedWithReplace<State>(
      { item: { v: 1 }, items: { sub: { v: 1 } } },
      (s) => {
        void { ...s.item }
        return s.items.sub !== undefined
      },
    )
    const item = { v: 1 }
    replace({ item, items: { sub: { v: 1 } } })
    replace({ item, items: {} })
    expect(seen.current).toBe(false)
  })

  it('reads the tenth element of a keyed array through its key', () => {
    type State = { items: { id: number; v: number }[] }
    const items = Array.from({ length: 10 }, (_, id) => ({ id, v: 0 }))
    const { replace, seen } = renderPromotedWithReplace<State>(
      { items },
      (s) => s.items[9].v,
    )
    replace({ items: items.map((it) => (it.id === 9 ? { id: 9, v: 4 } : it)) })
    expect(seen.current).toBe(4)
  })
})
