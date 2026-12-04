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
 *  - a rate-limit response becomes a RateLimitError carrying the reset time
 *    so the caller can stop polling until then.
 */

import { AdapterError, RateLimitError } from '../errors.js'
import { normalizePipeline, pickRun } from './githubMapping.js'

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
  // serviceId -> { runId, jobs } for the last *completed* run fetched
  const completedJobsCache = new Map()

  async function get(path, params = {}) {
    const url = new URL(`${apiUrl}${path}`)
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value))

    const headers = {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'devops-galaxy'
    }
    if (token) headers.Authorization = `Bearer ${token}`

    let response
    try {
      response = await fetchImpl(url, { headers, signal: AbortSignal.timeout(timeoutMs) })
    } catch (err) {
      const reason = err.name === 'TimeoutError' ? `timed out after ${timeoutMs}ms` : err.message
      throw new AdapterError(`GitHub request failed: ${reason}`, { cause: err })
    }

    if (response.ok) return response.json()

    const remaining = response.headers.get('x-ratelimit-remaining')
    const reset = response.headers.get('x-ratelimit-reset')
    const retryAfter = response.headers.get('retry-after')
    const rateLimited =
      response.status === 429 || (response.status === 403 && (remaining === '0' || retryAfter))

    if (rateLimited) {
      const resetAt = retryAfter
        ? new Date(now().getTime() + Number(retryAfter) * 1000)
        : reset
          ? new Date(Number(reset) * 1000)
          : new Date(now().getTime() + 60_000)
      throw new RateLimitError('GitHub API rate limit reached', resetAt)
    }
    if (response.status === 401) {
      throw new AdapterError('GitHub rejected the token (401). Check GITHUB_TOKEN.')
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

    /**
     * @param service registry entry (needs dataSourceId, branch, optional workflow)
     * @returns the normalized pipeline, or null when the repo has no usable runs
     */
    async fetchPipeline(service) {
      const repoPath = `/repos/${service.dataSourceId}`
      const runsPath = service.workflow
        ? `${repoPath}/actions/workflows/${encodeURIComponent(service.workflow)}/runs`
        : `${repoPath}/actions/runs`

      const { workflow_runs: runs = [] } = await get(runsPath, {
        branch: service.branch,
        per_page: RUNS_PER_PAGE,
        exclude_pull_requests: true
      })

      const picked = pickRun(runs, service.dataSourceId)
      if (!picked) return null
      const { run, status } = picked

      const cached = completedJobsCache.get(service.id)
      let jobs
      if (cached && cached.runId === run.id) {
        jobs = cached.jobs
      } else {
        jobs = (await get(`${repoPath}/actions/runs/${run.id}/jobs`, { per_page: 100 })).jobs ?? []
        if (run.status === 'completed') completedJobsCache.set(service.id, { runId: run.id, jobs })
        else completedJobsCache.delete(service.id)
      }

      return normalizePipeline({ service, run, status, jobs, fetchedAt: now().toISOString() })
    }
  }
}
