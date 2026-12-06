/**
 * useModalDialog
 *
 * Keyboard behaviour of a modal dialog, while it is open:
 *  - Escape closes it (unless a save is in flight);
 *  - Tab and Shift+Tab wrap around inside it instead of reaching the page behind;
 *  - when it closes, focus goes back to whatever opened it.
 *
 * The listener is on `document` in the CAPTURE phase and marks the key as handled
 * (preventDefault), so other document-level Escape listeners that skip used keys (the detail
 * panel's) do not also react. Today that is only a safeguard: opening the dialog already
 * deselects the panel (a click outside it), so the two are never open together.
 * The decisions themselves are in utils/focusTrap.ts, where they are unit-tested.
 */

import { useEffect, useRef, type RefObject } from 'react'
import { FOCUSABLE_SELECTOR, modalKeyAction, tabAction } from '../utils/focusTrap'

interface ModalDialogOptions {
  isOpen: boolean
  /** The dialog box: Tab is kept inside it */
  containerRef: RefObject<HTMLElement | null>
  onClose: () => void
  /** A save is in flight: Escape must not close the dialog */
  saving: boolean
}

/** The dialog's focusable elements in tab order, leaving out the ones that are not displayed. */
function focusableIn(box: HTMLElement): HTMLElement[] {
  return Array.from(box.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => el.getClientRects().length > 0
  )
}

export function useModalDialog({ isOpen, containerRef, onClose, saving }: ModalDialogOptions): void {
  // Latest values, so the listener below is not torn down and re-added on every keystroke
  const onCloseRef = useRef(onClose)
  const savingRef = useRef(saving)
  onCloseRef.current = onClose
  savingRef.current = saving

  // What had focus just before the dialog opened: read in the very render that opens it, which
  // runs before React commits anything. By the time an effect runs, React has already applied the
  // dialog's autoFocus, so activeElement would be the dialog's own first field, which is gone
  // once it closes.
  const openerRef = useRef<HTMLElement | null>(null)
  const wasOpenRef = useRef(false)
  if (isOpen && !wasOpenRef.current) {
    openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
  }
  wasOpenRef.current = isOpen

  useEffect(() => {
    if (!isOpen) return

    const opener = openerRef.current

    const onKeyDown = (event: KeyboardEvent): void => {
      const action = modalKeyAction(event.key, savingRef.current)
      if (action === 'ignore') return

      if (action === 'close' || action === 'block') {
        event.preventDefault()
        if (action === 'close') onCloseRef.current()
        return
      }

      const box = containerRef.current
      if (!box) return
      const items = focusableIn(box)
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null
      const result = tabAction({
        count: items.length,
        activeIndex: active ? items.indexOf(active) : -1,
        shift: event.shiftKey
      })
      if (result.kind === 'native') return
      event.preventDefault()
      if (result.kind === 'hold') box.focus()
      else items[result.index].focus()
    }

    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('keydown', onKeyDown, true)
      // Back to what opened the dialog (if it is still there and can take focus)
      if (opener?.isConnected) opener.focus()
    }
  }, [isOpen, containerRef])
}
