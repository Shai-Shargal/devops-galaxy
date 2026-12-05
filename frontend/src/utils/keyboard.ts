/**
 * Keyboard behaviour for custom buttons
 *
 * A <div role="button"> gets none of a real button's keyboard behaviour for
 * free. This is the decision table for it, copying a native <button>. Pure and
 * import-free, so it is unit-tested directly with Node.
 */

export type KeyAction =
  /** Do what a click does */
  | 'activate'
  /** Do nothing, but stop the browser's default (Space would scroll the page) */
  | 'suppress-default'
  /** Not ours: leave the key alone so Tab, arrows and shortcuts keep working */
  | 'ignore'

/**
 * What a role="button" element should do for a key event.
 *
 *  - Enter activates on key DOWN.
 *  - Space activates on key UP; its key-down only blocks the page-scroll default.
 */
export function buttonKeyAction(type: 'keydown' | 'keyup', key: string): KeyAction {
  if (type === 'keydown' && key === 'Enter') return 'activate'
  if (type === 'keydown' && key === ' ') return 'suppress-default'
  if (type === 'keyup' && key === ' ') return 'activate'
  return 'ignore'
}
