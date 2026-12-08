/**
 * GitLab CI adapter.
 *
 * Two requests per service: the branch's pipeline list, then the jobs of the chosen pipeline
 * (which also carry the commit). Requests are conditional (ETag); against gitlab.com without a
 * token a 304 was measured to still count against the limit.
 *
 * The jobs of a finished pipeline are reused until its `updated_at` changes: retrying a job keeps
 * the pipeline's id, exactly like GitHub's re-run keeps the run id.
 */

import { AdapterError, AuthError, RateLimitError } from '../errors.js'
import { createConditionalGet } from './conditionalGet.js'
import { rateLimitResetAt } from './githubRateLimit.js'
import { pickPipeline, pipelineState, normalizeGitlabPipeline } from './gitlabMapping.js'

// Headroom: canceled, skipped and merge-request pipelines are passed over
const PIPELINES_PER_PAGE = 20
const DEFAULT_TIMEOUT_MS = 10_000

export function createGitlabAdapter({
  token = null,
  apiUrl = 'https://gitlab.com/api/v4',
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  now = () => new Date()
} = {}) {
  // serviceId -> { attemptKey, jobs } for the last finished pipeline fetched
  const completedJobsCache = new Map()

  const headers = { Accept: 'application/json', 'User-Agent': 'devops-galaxy' }
  // Not PRIVATE-TOKEN: fetch drops Authorization when redirected to another host, but would
  // forward a custom header, token included
  if (token) headers.Authorization = `Bearer ${token}`

  function errorFor(response) {
    if (response.status === 429) {
      const retryAfter = response.headers.get('retry-after')
      const reset = response.headers.get('ratelimit-reset')
      return new RateLimitError('GitLab API rate limit reached', rateLimitResetAt({ retryAfter, reset, now: now() }))
    }
    if (response.status === 401) {
      return new AuthError(
        token
          ? 'GitLab rejected the token (401). Check GITLAB_TOKEN: it may have expired or been revoked.'
          : 'GitLab requires a token (401). Set GITLAB_TOKEN.'
      )
    }
    if (response.status === 404) {
      return new AdapterError('Project not found (404). It may not exist, or it is private and no token with access is configured.')
    }
    if (response.status === 403) {
      return new AdapterError('GitLab refused access (403). The project may hide its pipelines, or the token lacks read access.')
    }
    return new AdapterError(`GitLab API responded with ${response.status}`)
  }

  const http = createConditionalGet({
    system: 'GitLab',
    apiUrl,
    headers,
    rateHeaderPrefix: 'ratelimit',
    errorFor,
    fetchImpl,
    timeoutMs
  })

  /** GET a list; a 200 that is something else must not read as "no pipelines". */
  async function getList(path, params, cacheKey) {
    const body = await http.get(path, params, cacheKey)
    if (!Array.isArray(body)) throw new AdapterError('GitLab request failed: the response was not a list')
    return body
  }

  return {
    id: 'gitlab',
    /** What messages call this system */
    label: 'GitLab',

    /**
     * @param service registry entry (needs dataSourceId "group/project" and branch)
     * @returns the normalized pipeline, or null when the project has no usable pipelines
     */
    async fetchPipeline(service) {
      const project = `/projects/${encodeURIComponent(service.dataSourceId)}`
      const pipelines = await getList(
        `${project}/pipelines`,
        { ref: service.branch, per_page: PIPELINES_PER_PAGE },
        `${service.id}:pipelines`
      )

      const picked = pickPipeline(pipelines)
      if (!picked) return null
      const { pipeline, status } = picked

      const attemptKey = `${pipeline.id}:${pipeline.updated_at}`
      const cached = completedJobsCache.get(service.id)
      let jobs
      if (cached && cached.attemptKey === attemptKey) {
        jobs = cached.jobs
      } else {
        jobs = await getList(`${project}/pipelines/${pipeline.id}/jobs`, { per_page: 100 }, `${service.id}:jobs`)
        if (pipelineState(pipeline) === 'completed') completedJobsCache.set(service.id, { attemptKey, jobs })
        else completedJobsCache.delete(service.id)
      }

      return normalizeGitlabPipeline({ service, pipeline, status, jobs, fetchedAt: now().toISOString() })
    },

    /** Request counters and the latest rate-limit snapshot, for /api/health. */
    stats: http.stats
  }
}
