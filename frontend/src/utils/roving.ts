/**
 * Arrow-key movement between planets (a "roving tab stop")
 *
 * With up to 50 planets, making each one a Tab stop means 50 presses of Tab to get past the
 * galaxy. Instead exactly ONE planet is a Tab stop (the one focused last) and the arrow keys
 * move between the planets, the way they do in a toolbar or a list.
 *
 * The order is the list order, which is the order along the spiral from its centre outwards.
 * That is deliberate: "the nearest planet to the right" can leave some planet that no arrow
 * press reaches, and with a single Tab stop an unreachable planet would be an accessibility
 * hole. Stepping through the list reaches every planet. Pure and import-free, so it is
 * unit-tested directly with Node.
 */

/** How far PageUp and PageDown jump: a handful of steps at once, for the 50-planet case. */
export const PAGE_STEP = 10

export interface KeyModifiers {
  shift: boolean
  ctrl: boolean
  alt: boolean
  meta: boolean
}

export type RovingAction =
  /** Not ours: leave the key alone */
  | { kind: 'ignore' }
  /** Focus the planet at this index (it may be the one already focused, at either end) */
  | { kind: 'move'; index: number }

/**
 * What a key does when a planet has focus.
 *
 * @param key      the KeyboardEvent key
 * @param current  index of the focused planet in the list
 * @param count    how many planets there are
 *
 * At the ends it stays put rather than wrapping, but it still claims the key, so an arrow
 * pressed on the last planet does not scroll the page. Keys with Ctrl, Alt, Meta or Shift are
 * the browser's and the system's (history, word jumps, extending a selection), not ours.
 */
export function rovingKeyAction(key: string, current: number, count: number, modifiers: KeyModifiers): RovingAction {
  if (modifiers.shift || modifiers.ctrl || modifiers.alt || modifiers.meta) return { kind: 'ignore' }
  if (!Number.isInteger(current) || current < 0 || current >= count) return { kind: 'ignore' }

  const last = count - 1
  const clamp = (index: number): RovingAction => ({ kind: 'move', index: Math.min(last, Math.max(0, index)) })

  switch (key) {
    case 'ArrowRight':
    case 'ArrowDown':
      return clamp(current + 1)
    case 'ArrowLeft':
    case 'ArrowUp':
      return clamp(current - 1)
    case 'PageDown':
      return clamp(current + PAGE_STEP)
    case 'PageUp':
      return clamp(current - PAGE_STEP)
    case 'Home':
      return clamp(0)
    case 'End':
      return clamp(last)
    default:
      return { kind: 'ignore' }
  }
}

/**
 * The one planet that is a Tab stop: the one focused last, or the first when none has been
 * focused yet or the last one is gone (removed, or the list changed). null when there are none.
 */
export function pickTabStop(ids: readonly string[], lastFocusedId: string | null): string | null {
  if (lastFocusedId !== null && ids.includes(lastFocusedId)) return lastFocusedId
  return ids[0] ?? null
}
