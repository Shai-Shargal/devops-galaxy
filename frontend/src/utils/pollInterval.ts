/**
 * How often the browser polls the backend
 *
 * The backend says how often it refreshes its own data (`refreshIntervalMs`), so the browser
 * follows that: polling faster only re-reads the same cache, polling much slower shows changes late.
 * Pure and import-free, so it is unit-tested directly with Node.
 */

/** Floor: even a backend that refreshes every second is not worth hammering. */
export const MIN_POLL_MS = 5_000

/** Ceiling: a backend that refreshes daily must not leave the browser blind for a day. */
export const MAX_POLL_MS = 5 * 60_000

/**
 * While the backend is warming up (its first refresh has not finished) nothing on screen has a status
 * yet, and the answer is seconds away. Waiting a whole refresh interval (5 minutes without a token)
 * would leave "loading" on screen long after the data exists. This is below MIN_POLL_MS on purpose:
 * it applies only until that first refresh, and each poll is a read of the backend's cache.
 */
export const WARMING_POLL_MS = 2_000

function clamp(ms: number): number {
  return Math.min(MAX_POLL_MS, Math.max(MIN_POLL_MS, ms))
}

/**
 * Poll interval to use, in ms.
 *
 * @param advertisedMs  the backend's `refreshIntervalMs`; null/undefined/garbage when unknown
 * @param fallbackMs    used until the backend has said (the first request) or when it never does
 * @param warmingUp     the backend has not finished its first refresh: ask again soon
 */
export function pickPollInterval(
  advertisedMs: number | null | undefined,
  fallbackMs: number,
  warmingUp = false
): number {
  if (warmingUp) return WARMING_POLL_MS
  const usable = typeof advertisedMs === 'number' && Number.isFinite(advertisedMs) && advertisedMs > 0
  return clamp(usable ? advertisedMs : fallbackMs)
}
