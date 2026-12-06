/**
 * Data freshness
 *
 * How old the data on screen is, and whether it is overdue. Pure and
 * import-free, so it is unit-tested directly with Node.
 *
 * "Age" means the age of the data itself (when the backend last confirmed it
 * against GitHub), not how long ago the browser last asked the backend. The
 * backend can answer instantly with data that is minutes old, e.g. while
 * GitHub is failing, and that is exactly what this must not hide.
 */

export interface Freshness {
  /**
   * Age of the OLDEST service's data at the moment it was received, measured on the
   * server's clock (so differences between server and browser clocks cannot skew it).
   * null when no service has been fetched yet.
   */
  dataAgeMs: number | null
  /** How often the backend refreshes; null when it did not say */
  refreshIntervalMs: number | null
  /**
   * Each service's own data age (same server-clock measure as dataAgeMs), keyed by service id.
   * Services that were never fetched have no entry. Lets the UI single out the stale ones.
   */
  serviceAgesMs?: Record<string, number>
  /**
   * The backend has not finished its first refresh, so no service has data yet. Tells "still
   * loading" apart from "asked, and every request failed" (both have no age).
   */
  warmingUp?: boolean
}

const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** A refresh takes a few seconds, so allow a little slack on top of two full intervals. */
const OVERDUE_GRACE_MS = 10 * SECOND

/** "just now", "12s ago", "3m ago", "2h ago", "1d ago". Negative ages (clock jitter) read as "just now". */
export function formatAge(ms: number): string {
  if (ms < 5 * SECOND) return 'just now'
  if (ms < MINUTE) return `${Math.floor(ms / SECOND)}s ago`
  if (ms < HOUR) return `${Math.floor(ms / MINUTE)}m ago`
  if (ms < DAY) return `${Math.floor(ms / HOUR)}h ago`
  return `${Math.floor(ms / DAY)}d ago`
}

/**
 * Data is overdue when more than two refresh intervals (plus a little grace) have passed:
 * one missed cycle is normal, two means refreshing has actually stopped working. With no
 * known interval nothing is called overdue, because a guess would be wrong half the time
 * (the backend refreshes every 30 s with a token and every 5 minutes without).
 */
export function isOverdue(ageMs: number, refreshIntervalMs: number | null): boolean {
  if (refreshIntervalMs === null) return false
  return ageMs > 2 * refreshIntervalMs + OVERDUE_GRACE_MS
}

/** The data's age now: its age when received, plus the time that has passed since. */
export function currentAge(freshness: Freshness, msSinceReceived: number): number | null {
  if (freshness.dataAgeMs === null) return null
  return freshness.dataAgeMs + Math.max(0, msSinceReceived)
}

/**
 * Ids of the services whose own data is overdue now, sorted (so two results compare cheaply).
 * Per service rather than for the whole galaxy: one failing repository should not grey out
 * the planets that are being refreshed fine. Empty when freshness is unknown (mock data).
 */
export function overdueServiceIds(freshness: Freshness | null, msSinceReceived: number): string[] {
  if (freshness === null) return []
  const elapsed = Math.max(0, msSinceReceived)
  return Object.entries(freshness.serviceAgesMs ?? {})
    .filter(([, ageMs]) => isOverdue(ageMs + elapsed, freshness.refreshIntervalMs))
    .map(([id]) => id)
    .sort()
}

/** "30s", "5m": how often something happens, for the tooltip. */
export function formatInterval(ms: number): string {
  if (ms < MINUTE) return `${Math.max(1, Math.round(ms / SECOND))}s`
  return `${Math.round(ms / MINUTE)}m`
}

export interface FreshnessDisplay {
  text: string
  overdue: boolean
}

/** What to show, or null when the data source does not report freshness (e.g. mock data). */
export function describeFreshness(freshness: Freshness | null, msSinceReceived: number): FreshnessDisplay | null {
  if (freshness === null) return null
  const age = currentAge(freshness, msSinceReceived)
  if (age === null) {
    return { text: freshness.warmingUp ? 'Loading status…' : 'No status received yet', overdue: false }
  }
  return { text: `Updated ${formatAge(age)}`, overdue: isOverdue(age, freshness.refreshIntervalMs) }
}
