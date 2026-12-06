/**
 * useReducedMotion
 *
 * Has the user asked their system for less motion? Follows the setting live, so flipping it
 * while the page is open takes effect without a reload. The rules themselves are in
 * utils/motion.ts; this is only the browser plumbing.
 */

import { useEffect, useState } from 'react'
import { REDUCED_MOTION_QUERY, prefersReducedMotion, subscribeReducedMotion, type MediaQueryLike } from '../utils/motion'

/** The browser's reduced-motion media query, or null where matchMedia does not exist. */
export function getReducedMotionQuery(): MediaQueryLike | null {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(REDUCED_MOTION_QUERY)
    : null
}

export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState<boolean>(() => prefersReducedMotion(getReducedMotionQuery()))

  useEffect(() => {
    const query = getReducedMotionQuery()
    setReduced(prefersReducedMotion(query)) // it may have changed between the first render and now
    return subscribeReducedMotion(query, setReduced)
  }, [])

  return reduced
}
