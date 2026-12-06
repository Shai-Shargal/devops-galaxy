/**
 * API Configuration
 *
 * Where the DevOps Galaxy backend lives and how often to ask it for updates.
 */

export const API_CONFIG = {
  // Backend base URL. Override with VITE_API_URL (see .env.example).
  BASE_URL: ((import.meta.env.VITE_API_URL as string | undefined) ?? 'http://localhost:3000').replace(/\/+$/, ''),

  // How often to re-fetch live data (ms) until the backend has said how often it refreshes
  // (`refreshIntervalMs`, which the browser then follows: see utils/pollInterval.ts), and when
  // it never does. The backend refreshes from the CI/CD systems on its own schedule.
  POLL_INTERVAL_MS: 30_000
} as const
