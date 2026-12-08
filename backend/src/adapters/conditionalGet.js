/**
 * One conditional GET (ETag / If-None-Match) with a timeout and request counters: what every
 * adapter's HTTP layer needs. What an error status MEANS differs per system, so that is the
 * caller's `errorFor`.
 */

import { AdapterError } from '../errors.js'

/**
 * @param system            what messages call it ("GitHub")
 * @param apiUrl            base URL, without a trailing slash
 * @param headers           sent on every request. An ETag is only valid for the exact request that
 *                          produced it (same URL AND headers), so they are fixed here
 * @param rateHeaderPrefix  "x-ratelimit" (GitHub) or "ratelimit" (GitLab)
 * @param errorFor          (response) => the error to throw for a status that is neither ok nor 304
 */
export function createConditionalGet({ system, apiUrl, headers, rateHeaderPrefix, errorFor, fetchImpl, timeoutMs }) {
  // cacheKey -> { url, etag, body }: the last 200 response for that request.
  // One entry per key, replaced on every 200, so it holds at most two entries
  // per service and cannot grow. Bodies are shared between refreshes: read-only.
  const etagCache = new Map()
  const counters = { requests: 0, notModified: 0 }
  let rateLimit = null

  function recordRateLimit(responseHeaders) {
    const header = (name) => responseHeaders.get(`${rateHeaderPrefix}-${name}`)
    const limit = Number(header('limit'))
    const remaining = Number(header('remaining'))
    const reset = Number(header('reset'))
    if (!header('remaining') || !Number.isFinite(limit) || !Number.isFinite(remaining)) return
    rateLimit = {
      limit,
      remaining,
      resetAt: Number.isFinite(reset) && reset > 0 ? new Date(reset * 1000).toISOString() : null
    }
  }

  /**
   * GET a path. With a `cacheKey`, the request is conditional when a previous 200 for the same
   * URL is cached, and a 304 returns that cached body.
   */
  async function get(path, params = {}, cacheKey = null) {
    // The timeout covers the whole exchange, so it can fire before the answer or while its body arrives
    const timedOut = (err) => new AdapterError(`${system} request failed: timed out after ${timeoutMs}ms`, { cause: err })

    const url = new URL(`${apiUrl}${path}`)
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value))

    const requestHeaders = { ...headers }
    const cached = cacheKey ? etagCache.get(cacheKey) : undefined
    const usable = cached && cached.url === url.href ? cached : undefined
    if (usable) requestHeaders['If-None-Match'] = usable.etag

    let response
    try {
      response = await fetchImpl(url, { headers: requestHeaders, signal: AbortSignal.timeout(timeoutMs) })
    } catch (err) {
      if (err.name === 'TimeoutError') throw timedOut(err)
      throw new AdapterError(`${system} request failed: ${err.message}`, { cause: err })
    }

    counters.requests += 1
    recordRateLimit(response.headers)

    // response.ok is false for a 304, so it must be handled before the error paths.
    // We only get a 304 for a request we made conditional, so `usable` is set.
    if (response.status === 304 && usable) {
      counters.notModified += 1
      return usable.body
    }

    if (response.ok) {
      let body
      try {
        body = await response.json()
      } catch (err) {
        if (err.name === 'TimeoutError') throw timedOut(err)
        // fetch says "TypeError: terminated", with the network's own error as the cause, when a body breaks off.
        // The message leaves the cause's code out: it varies, and the log repeats only a changed message
        if (err instanceof TypeError && err.cause) {
          throw new AdapterError(`${system} request failed: the answer could not be read to the end (connection dropped?)`, { cause: err })
        }
        // A body that is not JSON is deliberately not an AdapterError: the aggregator logs it with a stack
        throw err
      }
      const etag = response.headers.get('etag')
      if (cacheKey && etag) etagCache.set(cacheKey, { url: url.href, etag, body })
      return body
    }

    throw errorFor(response)
  }

  return {
    get,
    /** Request counters and the latest rate-limit snapshot, for /api/health. */
    stats: () => ({ ...counters, rateLimit: rateLimit && { ...rateLimit } })
  }
}
