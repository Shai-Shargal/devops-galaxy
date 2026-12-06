/**
 * API Configuration
 *
 * Where the DevOps Galaxy backend lives and how often to ask it for updates.
 */

import { resolveApiBaseUrl } from '../utils/runtimeConfig'
import { RUNTIME_CONFIG } from './runtime.config'

export const API_CONFIG = {
  // Backend base URL, decided when the page loads: the server's runtime config first (so one built image
  // runs anywhere), then VITE_API_URL (see .env.example), then localhost:3000 in development and the page's
  // own origin in a production build. See utils/runtimeConfig.ts.
  BASE_URL: resolveApiBaseUrl({
    runtime: RUNTIME_CONFIG,
    build: import.meta.env.VITE_API_URL as unknown,
    dev: import.meta.env.DEV
  }),

  // How often to re-fetch live data (ms) until the backend has said how often it refreshes
  // (`refreshIntervalMs`, which the browser then follows: see utils/pollInterval.ts), and when
  // it never does. The backend refreshes from the CI/CD systems on its own schedule.
  POLL_INTERVAL_MS: 30_000
} as const
