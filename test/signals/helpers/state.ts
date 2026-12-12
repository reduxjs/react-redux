import type { Action } from 'redux'

/** Freezes a value and every object reachable from it, like Immer does. */
export function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const child of Object.values(value)) {
      deepFreeze(child)
    }
  }
  return value
}

/** Copies every object and array reachable from `value`. An object reachable
 *  at two paths stays one object in the copy. */
export function copyPreservingAliases<T>(
  value: T,
  copies = new Map<object, unknown>(),
): T {
  if (typeof value !== 'object' || value === null) return value
  const existing = copies.get(value)
  if (existing !== undefined) return existing as T
  const copy: Record<PropertyKey, unknown> = Array.isArray(value)
    ? []
    : Object.create(Object.getPrototypeOf(value))
  copies.set(value, copy)
  for (const key of Object.keys(value)) {
    copy[key] = copyPreservingAliases(
      (value as Record<string, unknown>)[key],
      copies,
    )
  }
  return copy as T
}

/** An action that gives every object in the state a new reference while
 *  keeping all values and aliasing. Every path a selector reads changes, so a
 *  mounted hook is hit without its result changing. */
export const TOUCH = { type: 'test/touch' } as const

/** Wraps a reducer so it answers `TOUCH`. */
export function withTouch<S, A extends Action>(
  reducer: (state: S | undefined, action: A) => S,
) {
  return (state: S | undefined, action: A | typeof TOUCH): S =>
    action.type === TOUCH.type && state !== undefined
      ? deepFreeze(copyPreservingAliases(state))
      : reducer(state, action as A)
}
