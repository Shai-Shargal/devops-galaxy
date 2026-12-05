/**
 * Edge geometry
 *
 * Pure math for drawing the line between two planets. No imports, so it is
 * unit-testable directly with Node and cheap to call every animation frame.
 */

export interface Segment {
  x1: number
  y1: number
  x2: number
  y2: number
}

/**
 * Trim a segment from both ends: `startGap` px off the start, `endGap` px off
 * the end. This keeps the line from running underneath the planet circles and
 * leaves room for an arrowhead at the end.
 *
 * Returns null when nothing visible is left (the points coincide, or the gaps
 * use up the whole length), so the caller can hide the line instead of
 * drawing it backwards.
 */
export function shortenSegment(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  startGap: number,
  endGap: number
): Segment | null {
  const dx = x2 - x1
  const dy = y2 - y1
  const length = Math.hypot(dx, dy)

  if (length <= startGap + endGap) return null

  const ux = dx / length
  const uy = dy / length

  return {
    x1: x1 + ux * startGap,
    y1: y1 + uy * startGap,
    x2: x2 - ux * endGap,
    y2: y2 - uy * endGap
  }
}
