/**
 * GitHub Actions adapter.
 *
 * Fetches the latest meaningful workflow run for a service's repository
 * (and its jobs) and normalizes it via githubMapping.
 *
 * API budget: GitHub allows 60 requests/hour unauthenticated, 5000 with a
 * token, so this keeps calls to a minimum:
 *  - one request for the run list, one more for the jobs of the run;
 *  - the jobs request is skipped when the run is the same completed run we
 *    fetched jobs for last time (a completed run never changes);
 *  - requests are conditional (ETag / If-None-Match): when nothing changed
 *    GitHub answers 304 with no body. Measured against the real API, a 304
 *    costs nothing against the rate limit WITH a token, but still counts
 *    WITHOUT one (there it only saves bandwidth), so a token is what makes
 *    idle polling free;
 *  - a rate-limit response becomes a RateLimitError carrying the reset time
 *    so the caller can stop polling until then.
 */

import { AdapterError, AuthError, RateLimitError } from '../errors.js'
import { normalizePipeline, pickRun } from './githubMapping.js'
import { rateLimitResetAt } from './githubRateLimit.js'

// Headroom: PR and cancelled runs are skipped, and busy repos can have many in a row
const RUNS_PER_PAGE = 20
const DEFAULT_TIMEOUT_MS = 10_000

export function createGithubAdapter({
  token = null,
  apiUrl = 'https://api.github.com',
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  now = () => new Date()
} = {}) {
  // serviceId -> { attemptKey, jobs } for the last *completed* run fetched
  const completedJobsCache = new Map()

  // cacheKey -> { url, etag, body }: the last 200 response for that request.
  // One entry per key, replaced on every 200, so it holds at most two entries
  // per service (its run list and the jobs of its current run) and cannot grow.
  // Bodies are shared between refreshes, so treat them as read-only.
  const etagCache = new Map()

  const stats = { requests: 0, notModified: 0 }
  let rateLimit = null

  function recordRateLimit(headers) {
    const limit = Number(headers.get('x-ratelimit-limit'))
    const remaining = Number(headers.get('x-ratelimit-remaining'))
    const reset = Number(headers.get('x-ratelimit-reset'))
    if (!headers.get('x-ratelimit-remaining') || !Number.isFinite(limit) || !Number.isFinite(remaining)) return
    rateLimit = {
      limit,
      remaining,
      resetAt: Number.isFinite(reset) && reset > 0 ? new Date(reset * 1000).toISOString() : null
    }
  }

  /**
   * GET a GitHub API path. With a `cacheKey`, the request is conditional when a
   * previous 200 for the same URL is cached, and a 304 returns that cached body.
   */
  async function get(path, params = {}, cacheKey = null) {
    const url = new URL(`${apiUrl}${path}`)
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value))

    const headers = {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'devops-galaxy'
    }
    if (token) headers.Authorization = `Bearer ${token}`

    // An ETag is only valid for the exact request that produced it: the same URL
    // AND the same headers (GitHub varies it by Accept, among others). Every
    // request here is built with the headers above, so they cannot differ.
    const cached = cacheKey ? etagCache.get(cacheKey) : undefined
    const usable = cached && cached.url === url.href ? cached : undefined
    if (usable) headers['If-None-Match'] = usable.etag

    let response
    try {
      response = await fetchImpl(url, { headers, signal: AbortSignal.timeout(timeoutMs) })
    } catch (err) {
      const reason = err.name === 'TimeoutError' ? `timed out after ${timeoutMs}ms` : err.message
      throw new AdapterError(`GitHub request failed: ${reason}`, { cause: err })
    }

    stats.requests += 1
    recordRateLimit(response.headers)

    // response.ok is false for a 304, so it must be handled before the error paths.
    // We only get a 304 for a request we made conditional, so `usable` is set.
    if (response.status === 304 && usable) {
      stats.notModified += 1
      return usable.body
    }

    if (response.ok) {
      const body = await response.json()
      const etag = response.headers.get('etag')
      if (cacheKey && etag) etagCache.set(cacheKey, { url: url.href, etag, body })
      return body
    }

    const remaining = response.headers.get('x-ratelimit-remaining')
    const reset = response.headers.get('x-ratelimit-reset')
    const retryAfter = response.headers.get('retry-after')
    const rateLimited =
      response.status === 429 || (response.status === 403 && (remaining === '0' || retryAfter))

    if (rateLimited) {
      throw new RateLimitError('GitHub API rate limit reached', rateLimitResetAt({ retryAfter, reset, now: now() }))
    }
    if (response.status === 401) {
      throw new AuthError('GitHub rejected the token (401). Check GITHUB_TOKEN: it may have expired or been revoked.')
    }
    if (response.status === 404) {
      throw new AdapterError(
        'Repository or workflow not found (404). It may not exist, or it is private and no token with access is configured.'
      )
    }
    throw new AdapterError(`GitHub API responded with ${response.status}`)
  }

  return {
    id: 'github',
    /** What messages call this system */
    label: 'GitHub',

    /**
     * @param service registry entry (needs dataSourceId, branch, optional workflow)
     * @returns the normalized pipeline, or null when the repo has no usable runs
     */
    async fetchPipeline(service) {
      const repoPath = `/repos/${service.dataSourceId}`
      const runsPath = service.workflow
        ? `${repoPath}/actions/workflows/${encodeURIComponent(service.workflow)}/runs`
        : `${repoPath}/actions/runs`

      const { workflow_runs: runs = [] } = await get(
        runsPath,
        { branch: service.branch, per_page: RUNS_PER_PAGE, exclude_pull_requests: true },
        `${service.id}:runs`
      )

      const picked = pickRun(runs, service.dataSourceId)
      if (!picked) return null
      const { run, status } = picked

      // "Re-run all jobs" keeps the run's id and only raises run_attempt, so the id alone would serve the
      // first attempt's jobs under the re-run's conclusion (a green run with a failed Test stage)
      const attemptKey = `${run.id}:${run.run_attempt ?? 1}`
      const cached = completedJobsCache.get(service.id)
      let jobs
      if (cached && cached.attemptKey === attemptKey) {
        jobs = cached.jobs
      } else {
        const jobsResponse = await get(
          `${repoPath}/actions/runs/${run.id}/jobs`,
          { per_page: 100 },
          `${service.id}:jobs`
        )
        jobs = jobsResponse.jobs ?? []
        if (run.status === 'completed') completedJobsCache.set(service.id, { attemptKey, jobs })
        else completedJobsCache.delete(service.id)
      }

      return normalizePipeline({ service, run, status, jobs, fetchedAt: now().toISOString() })
    },

    /** Request counters and the latest rate-limit snapshot, for /api/health. */
    stats: () => ({ ...stats, rateLimit: rateLimit && { ...rateLimit } })
  }
}
