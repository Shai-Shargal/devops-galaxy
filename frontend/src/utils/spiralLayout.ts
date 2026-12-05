/**
 * Spiral layout
 *
 * Where planets sit on the spiral, and how many fit. Pure and import-free, so
 * it is unit-tested directly with Node (including the guarantee that no two
 * planets crowd each other, up to the service cap).
 *
 * Planets sit in numbered SLOTS along the spiral, one fixed angle apart
 * (`thetaStep`). Slot n is at `initialTheta + n * thetaStep`. The spiral is
 * long enough for `MAX_SERVICES` slots (see config/spiral.config.ts), so a slot
 * never wraps past the end and lands on top of another planet.
 */

export interface SlotLayout {
  /** Angle (radians) of slot 0 */
  initialTheta: number
  /** Angle between neighbouring slots (radians) */
  thetaStep: number
}

export interface SpiralGeometry {
  baseRadius: number
  maxRadialDistance: number
  /** The angle at which the spiral reaches its outer edge */
  maxTheta: number
}

/** The angle of a slot. */
export function thetaForSlot(slot: number, layout: SlotLayout): number {
  return layout.initialTheta + slot * layout.thetaStep
}

/** Distance from the galaxy's centre at a given angle (Archimedean spiral: r grows linearly with theta). */
export function spiralRadius(theta: number, geometry: SpiralGeometry): number {
  return geometry.baseRadius + (theta / geometry.maxTheta) * geometry.maxRadialDistance
}

/**
 * The angle of the lowest-numbered slot nobody is using, or null if all
 * `maxSlots` are taken. A planet blocks the slot nearest to it (within half a
 * step), so hand-placed planets that sit close to, but not exactly on, a slot
 * still keep new planets away. Reusing the lowest free slot means removing and
 * re-adding services never pushes a planet past the end of the spiral.
 */
export function nextFreeTheta(existing: number[], layout: SlotLayout, maxSlots: number): number | null {
  const halfStep = layout.thetaStep / 2
  for (let slot = 0; slot < maxSlots; slot++) {
    const theta = thetaForSlot(slot, layout)
    if (!existing.some((taken) => Math.abs(taken - theta) < halfStep)) return theta
  }
  return null
}

export interface FitOptions {
  /** Distance from the centre to the outermost planet at full size (pixels) */
  outerRadius: number
  /** Free space kept between the outermost planet and the window edge: room for the planet, its glow and its label */
  margin: number
  /** The smallest scale to use, however small the window */
  minScale: number
}

/**
 * How much to shrink the galaxy so its outer ring fits inside a `width` x `height`
 * area. The galaxy is circular, so the smaller side decides. Never above 1 (a
 * big window is not zoomed in), never below `minScale` (a degenerate window
 * must not collapse every planet into one point). Only distances from the
 * centre scale: planets keep their size, so on a small window they sit closer
 * together, and the margin stays a fixed number of pixels.
 */
export function fitScale(width: number, height: number, fit: FitOptions): number {
  const half = Math.min(width, height) / 2
  if (!(half > 0)) return fit.minScale // zero, negative or NaN
  // The margin is room for the planet itself (size, glow, label), which does not
  // shrink with the galaxy, so it comes off the window first and is not scaled.
  return Math.min(1, Math.max(fit.minScale, (half - fit.margin) / fit.outerRadius))
}

/** Keep the first `max` items; report how many were left out. Never modifies `items`. */
export function capServices<T>(items: T[], max: number): { shown: T[]; hidden: number } {
  if (items.length <= max) return { shown: items, hidden: 0 }
  return { shown: items.slice(0, max), hidden: items.length - max }
}
