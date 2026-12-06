/**
 * Is the system healthy, failing, or serving old data? Pure, so every case is unit-tested with plain
 * objects. The aggregator feeds it the views it already keeps; /api/health reports the result.
 *
 * Each service is one of:
 *   fresh    current data (a repo with no runs counts: knowing there is nothing is an answer)
 *   stale    old data: the last refresh failed, or nobody has refreshed it for too long
 *   failing  no data, and the fetch fails
 *   pending  not fetched yet
 *
 * The whole system is then:
 *   starting  the first refresh has not finished
 *   ok        every service is fresh and nothing is paused
 *   degraded  something is wrong (a failing or stale service, a rate limit) but some data is current
 *   down      it cannot produce current data: the token is rejected, or no service is fresh
 */

/** Same rule as the UI (frontend/src/utils/freshness.ts): overdue is age > 2 x interval + 10 s. */
export const OVERDUE_GRACE_MS = 10_000
const OVERDUE_FACTOR = 2

export function serviceCondition(view, nowMs, refreshIntervalMs) {
  if (!view.fetched) return 'pending'
  if (view.error) return view.pipeline ? 'stale' : 'failing'
  if (view.fetchedAt === null) return 'pending'
  const ageMs = nowMs - Date.parse(view.fetchedAt)
  const overdue = refreshIntervalMs !== null && ageMs > OVERDUE_FACTOR * refreshIntervalMs + OVERDUE_GRACE_MS
  return overdue ? 'stale' : 'fresh'
}

/** "45s", "12m", "3h": how an operator reads an age. */
function formatAge(ms) {
  const seconds = Math.round(ms / 1000)
  if (seconds < 90) return `${seconds}s`
  const minutes = Math.round(seconds / 60)
  if (minutes < 90) return `${minutes}m`
  return `${Math.round(minutes / 60)}h`
}

/**
 * @param views              the aggregator's view of every service
 * @param nowMs              the server's clock
 * @param refreshIntervalMs  how often data is meant to be refreshed, or null when unknown
 * @param lastRefreshAt      when a full refresh last finished, or null if none has
 * @param rateLimitedUntil   ISO time refreshing is paused for a rate limit, or null
 * @param auth               { rejected: false } or { rejected: true, retryAt, message, ... }
 */
export function summarizeHealth({ views, nowMs, refreshIntervalMs = null, lastRefreshAt, rateLimitedUntil, auth }) {
  const counts = { total: views.length, fresh: 0, stale: 0, failing: 0, pending: 0 }
  let oldestDataAgeMs = null
  for (const view of views) {
    counts[serviceCondition(view, nowMs, refreshIntervalMs)] += 1
    if (view.fetchedAt) {
      const ageMs = Math.max(0, nowMs - Date.parse(view.fetchedAt))
      if (oldestDataAgeMs === null || ageMs > oldestDataAgeMs) oldestDataAgeMs = ageMs
    }
  }

  const reasons = []
  if (auth.rejected) {
    reasons.push(`${auth.message} Refreshing is paused; it is retried at ${auth.retryAt}.`)
  }
  if (rateLimitedUntil) reasons.push(`GitHub rate limit reached; refreshing resumes at ${rateLimitedUntil}.`)
  const of = `of ${counts.total} service${counts.total === 1 ? '' : 's'}`
  if (counts.failing) reasons.push(`${counts.failing} ${of} cannot be fetched.`)
  if (counts.stale) {
    reasons.push(`${counts.stale} ${of} show old data (oldest ${formatAge(oldestDataAgeMs ?? 0)}).`)
  }
  if (counts.pending) reasons.push(`${counts.pending} ${of} not fetched yet.`)

  let status
  if (lastRefreshAt === null) status = 'starting'
  else if (counts.total === 0) status = 'ok'
  else if (auth.rejected || counts.fresh === 0) status = 'down'
  else if (reasons.length > 0) status = 'degraded'
  else status = 'ok'

  return { status, reasons, counts, oldestDataAgeMs }
}
