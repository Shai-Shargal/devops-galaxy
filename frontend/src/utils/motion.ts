/**
 * Reduced motion
 *
 * What the app does when the user has asked their system for less motion
 * (`prefers-reduced-motion: reduce`): the galaxy and its stars hold still. Everything else
 * (hover, selection, keyboard navigation, data updates) keeps working. Pure and import-free,
 * so it is unit-tested directly with Node; the hooks and components apply it to the page.
 */

/** The media query that says "the user wants less motion". */
export const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)'

/** The part of a MediaQueryList this module needs (lets tests substitute a fake). */
export interface MediaQueryLike {
  readonly matches: boolean
  addEventListener(type: 'change', listener: (event: { matches: boolean }) => void): void
  removeEventListener(type: 'change', listener: (event: { matches: boolean }) => void): void
}

/**
 * Does the user want less motion right now? A browser without media query support (null) is
 * treated as "no preference", so motion stays as it always was there.
 */
export function prefersReducedMotion(query: MediaQueryLike | null): boolean {
  return query?.matches ?? false
}

/**
 * Call `onChange` whenever the setting changes (the user flips it in their system settings while
 * the page is open). It does not call back for the current value: read that with
 * prefersReducedMotion. Returns the function that stops listening.
 */
export function subscribeReducedMotion(
  query: MediaQueryLike | null,
  onChange: (reduced: boolean) => void
): () => void {
  if (!query) return () => {}
  const listener = (event: { matches: boolean }): void => onChange(event.matches)
  query.addEventListener('change', listener)
  return () => query.removeEventListener('change', listener)
}

export interface RotationContext {
  /** The user asked for less motion */
  reducedMotion: boolean
  /** A service is selected (the detail panel is open) */
  selected: boolean
  /** A planet has keyboard focus */
  keyboardFocus: boolean
}

/**
 * How far the galaxy turns this frame (radians).
 *
 * It holds still while the detail panel is open and while a planet has keyboard focus, so a
 * focus ring is not a moving target. With reduced motion it never turns at all: planets stay in
 * their places, and everything else about them keeps working.
 */
export function rotationStep(speed: number, { reducedMotion, selected, keyboardFocus }: RotationContext): number {
  if (reducedMotion || selected || keyboardFocus) return 0
  return speed
}
