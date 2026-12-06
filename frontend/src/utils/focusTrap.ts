/**
 * Keyboard rules for a modal dialog
 *
 * While a dialog is open, Escape closes it and Tab must not leave it. Pure and import-free, so the
 * decisions are unit-tested directly with Node; the hook that applies them to the real DOM is
 * hooks/useModalDialog.ts.
 */

/** What can take keyboard focus. Disabled controls and tabindex="-1" are not in the tab order. */
export const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])'
].join(', ')

export type ModalKey =
  /** Close the dialog */
  | 'close'
  /** Do nothing, but consume the key so nothing behind the dialog reacts to it either */
  | 'block'
  /** Tab or Shift+Tab: see tabAction */
  | 'trap-tab'
  /** Not ours */
  | 'ignore'

/**
 * What the dialog does for a key. Escape does not close it while a save is in flight: closing then
 * would look like a cancel, but the service would still be created a moment later.
 */
export function modalKeyAction(key: string, saving: boolean): ModalKey {
  if (key === 'Escape') return saving ? 'block' : 'close'
  if (key === 'Tab') return 'trap-tab'
  return 'ignore'
}

export type TabAction =
  /** Let the browser move focus: it stays inside the dialog */
  | { kind: 'native' }
  /** Move focus to this element (index into the dialog's focusable elements) instead */
  | { kind: 'focus'; index: number }
  /** Nothing inside can take focus: keep it on the dialog box itself */
  | { kind: 'hold' }

/**
 * Where Tab goes, so that focus wraps around inside the dialog.
 *
 * @param count        how many focusable elements the dialog holds
 * @param activeIndex  which of them has focus; -1 when none does (focus is on the dialog box or outside it)
 * @param shift        true for Shift+Tab (backwards)
 */
export function tabAction({ count, activeIndex, shift }: { count: number; activeIndex: number; shift: boolean }): TabAction {
  if (count === 0) return { kind: 'hold' }
  const first = 0
  const last = count - 1
  if (activeIndex === -1) return { kind: 'focus', index: shift ? last : first }
  if (!shift && activeIndex === last) return { kind: 'focus', index: first }
  if (shift && activeIndex === first) return { kind: 'focus', index: last }
  return { kind: 'native' }
}
