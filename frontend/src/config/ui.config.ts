/**
 * UI Configuration
 *
 * Central location for UI-related constants and theming.
 */

export const UI_CONFIG = {
  PLANET: {
    SIZE_PX: 12,
    GLOW_SIZE_PX: 3,
    HOVER_SCALE: 1.5
  },
  DEPENDENCY_LINES: {
    // Distance (px) kept free between a planet's centre and each end of its
    // dependency line. Planets are 12px wide (radius 6); the end gap also
    // leaves room for the arrowhead so it is not hidden under the planet.
    START_GAP_PX: 8,
    END_GAP_PX: 10
  },
  DETAIL_PANEL: {
    WIDTH_PX: 400,
    ANIMATION_DURATION_MS: 300
  },
  COLORS: {
    STATUS: {
      GREEN: '#10b981',
      ORANGE: '#f59e0b',
      RED: '#ef4444'
    },
    TEXT: {
      PRIMARY: '#ffffff',
      SECONDARY: '#d1d5db'
    },
    BACKGROUND: {
      PRIMARY: '#1f2937',
      SECONDARY: '#111827'
    }
  },
  GALAXY: {
    SPEED: 0.15,
    STARS: 600,
    COUNT: 1000
  }
} as const
