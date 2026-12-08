/**
 * UI Configuration
 *
 * Constants for drawing the galaxy.
 */

export const UI_CONFIG = {
  DEPENDENCY_LINES: {
    // Distance (px) kept free between a planet's centre and each end of its
    // dependency line. Planets are 12px wide (radius 6); the end gap also
    // leaves room for the arrowhead so it is not hidden under the planet.
    START_GAP_PX: 8,
    END_GAP_PX: 10
  }
} as const
