/**
 * Spiral Configuration
 *
 * Central location for spiral math constants and thresholds.
 * The Archimedean spiral: r = baseRadius + (theta/maxTheta) * maxRadialDistance
 */

// Planets sit in slots along the spiral, one LIST_THETA_STEP apart, starting at
// INITIAL_THETA (see utils/spiralLayout.ts).
const INITIAL_THETA = 0.5 // angle of the first slot (radians)
const LIST_THETA_STEP = 1.4 // angle between neighbouring slots (radians)

// How many services the dashboard supports. The layout is verified for exactly
// this many (see utils/spiralLayout.test.ts). The backend enforces the same
// number: keep it equal to MAX_SERVICES in backend/src/services/serviceRegistry.js
// (a backend test fails if they differ).
const MAX_SERVICES = 50

export const SPIRAL_CONFIG = {
  // Base radius of the spiral (pixels)
  // Innermost services start at this distance from center
  BASE_RADIUS: 70,

  // Maximum radial distance (pixels)
  // Services spread out to this distance from base
  MAX_RADIAL_DISTANCE: 150,

  // The angle at which the spiral reaches its outer edge (radians).
  // DERIVED, not a free number: exactly long enough for MAX_SERVICES slots, so
  // the last slot is still on the spiral and no slot ever wraps back onto the
  // first. (Before this, the spiral was 20π long, so service 46 landed on top
  // of service 1.) Making it longer would squeeze the arms closer together and
  // crowd the planets; the layout test checks the spacing.
  MAX_THETA: INITIAL_THETA + LIST_THETA_STEP * MAX_SERVICES,

  // Angle between neighbouring planets (radians)
  LIST_THETA_STEP,

  // Maximum number of services shown
  MAX_SERVICES,

  // Fitting the galaxy to its window (see fitScale): space kept free around the
  // outer ring for a planet's size, glow and label (pixels)...
  FIT_MARGIN_PX: 24,

  // ...and the smallest the galaxy will shrink to on a tiny window
  MIN_SCALE: 0.35,

  // Angle of the first planet (radians)
  INITIAL_THETA
} as const
