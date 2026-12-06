/**
 * When may we ask GitHub again after a rate-limit response? Pure, so every header shape is
 * unit-tested with plain strings.
 *
 * GitHub says so in two ways: `Retry-After` (a number of seconds; RFC 9110 also allows an HTTP date)
 * and `x-ratelimit-reset` (epoch seconds). Neither is trusted blindly: this runs inside the error
 * path of every refresh, so an unusable value must never turn into an Invalid Date (which throws on
 * `toISOString()`), a pause of zero (hammering a limited API) or a pause of years (a dashboard that
 * quietly never refreshes again).
 */

/** Used when GitHub gives no usable time. */
export const FALLBACK_PAUSE_MS = 60_000
/** The longest we will believe: GitHub's primary limit resets within the hour. */
export const MAX_PAUSE_MS = 2 * 60 * 60_000

/** Whole seconds as a number, or null for anything else (blank, signs, decimals, text, zero). */
function positiveSeconds(raw) {
  if (typeof raw !== 'string' || !/^\d+$/.test(raw.trim())) return null
  const seconds = Number(raw)
  return seconds > 0 && Number.isSafeInteger(seconds) ? seconds : null
}

/** Epoch milliseconds from a `Retry-After`, in either of its two forms, or null. */
function retryAfterMs(raw, nowMs) {
  const seconds = positiveSeconds(raw)
  if (seconds !== null) return nowMs + seconds * 1000
  // Only a real HTTP date ("Fri, 04 Sep 2026 10:05:00 GMT"): Date.parse alone accepts odd strings
  if (typeof raw === 'string' && /^[A-Za-z]{3,9},\s/.test(raw.trim())) {
    const parsed = Date.parse(raw)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

/**
 * @param retryAfter  the Retry-After header value, or null
 * @param reset       the x-ratelimit-reset header value, or null
 * @param now         a Date
 * @returns a valid Date in the future, at most MAX_PAUSE_MS away
 */
export function rateLimitResetAt({ retryAfter = null, reset = null, now }) {
  const nowMs = now.getTime()
  const resetSeconds = positiveSeconds(reset)
  const candidates = [retryAfterMs(retryAfter, nowMs), resetSeconds === null ? null : resetSeconds * 1000]
  const usable = candidates.find((ms) => ms !== null && ms > nowMs)
  return new Date(Math.min(usable ?? nowMs + FALLBACK_PAUSE_MS, nowMs + MAX_PAUSE_MS))
}
