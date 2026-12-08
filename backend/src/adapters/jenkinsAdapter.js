/**
 * Jenkins adapter.
 *
 * Usually two requests per service: the job (queue and latest builds), then the chosen build's
 * stages from the Pipeline Stage View plugin (`wfapi`), which a freestyle job or a server without
 * the plugin answers with 404. A multibranch job takes one more: the branch's own job.
 *
 * Links in Jenkins' answers are never followed: every URL is built from JENKINS_URL, so the
 * credentials cannot be sent anywhere else. Jenkins sends no ETags, so every refresh is a full read.
 */

import { AdapterError, AuthError, RateLimitError } from '../errors.js'
import { createConditionalGet } from './conditionalGet.js'
import { rateLimitResetAt } from './githubRateLimit.js'
import { jobPath, branchPath, pickBuild, normalizeJenkinsBuild, normalizeQueuedBuild } from './jenkinsMapping.js'

// Headroom: aborted and not-built builds are passed over
const BUILDS_SHOWN = 20
const DEFAULT_TIMEOUT_MS = 10_000

// Only what is used. No email addresses, and no links.
const CHANGES = 'items[commitId,msg,timestamp,author[fullName]]'
const JOB_TREE =
  'inQueue,queueItem[inQueueSince],jobs[name]{0,1},' +
  'builds[number,result,building,timestamp,duration,actions[causes[userId],lastBuiltRevision[SHA1]],' +
  `changeSet[${CHANGES}],changeSets[${CHANGES}]]{0,${BUILDS_SHOWN}}`

export function createJenkinsAdapter({
  url,
  user = null,
  token = null,
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  now = () => new Date()
} = {}) {
  // serviceId -> { key, describe } for the last finished build asked about (describe may be null)
  const finishedStages = new Map()

  const headers = { Accept: 'application/json', 'User-Agent': 'devops-galaxy' }
  const authenticated = Boolean(user && token)
  if (authenticated) headers.Authorization = `Basic ${Buffer.from(`${user}:${token}`).toString('base64')}`

  function errorForStatus(response) {
    if (response.status === 429) {
      // Jenkins itself has no rate limit; something in front of it may
      const retryAfter = response.headers.get('retry-after')
      return new RateLimitError('Jenkins rate limit reached', rateLimitResetAt({ retryAfter, reset: null, now: now() }))
    }
    if (response.status === 401) {
      return new AuthError(
        authenticated
          ? 'Jenkins rejected the credentials (401). Check JENKINS_USER and JENKINS_TOKEN: the API token may have been revoked.'
          : 'Jenkins requires credentials (401). Set JENKINS_USER and JENKINS_TOKEN.'
      )
    }
    // Not an AuthError: Jenkins also answers 403 for one job the user may not read
    if (response.status === 403) {
      return new AdapterError(
        authenticated
          ? 'Jenkins refused access (403). The user lacks read permission for this job.'
          : 'Jenkins refused access (403). Anonymous users may not read this job; set JENKINS_USER and JENKINS_TOKEN.'
      )
    }
    if (response.status === 404) {
      return new AdapterError('Job not found (404). Check the job path; Jenkins also answers this for jobs the user may not see.')
    }
    return new AdapterError(`Jenkins responded with ${response.status}`)
  }

  const http = createConditionalGet({
    system: 'Jenkins',
    apiUrl: url,
    headers,
    rateHeaderPrefix: 'x-ratelimit',
    errorFor: (response) => Object.assign(errorForStatus(response), { status: response.status }),
    fetchImpl,
    timeoutMs
  })

  /** GET JSON. A login page from a proxy, or a body that stalls, is an expected failure, not a bug. */
  async function ask(path, params, cacheKey) {
    try {
      return await http.get(path, params, cacheKey)
    } catch (err) {
      if (err instanceof SyntaxError) {
        throw new AdapterError('Jenkins request failed: the answer was not JSON (a login page in front of Jenkins?)', { cause: err })
      }
      if (err.name === 'TimeoutError') {
        throw new AdapterError(`Jenkins request failed: timed out after ${timeoutMs}ms`, { cause: err })
      }
      throw err
    }
  }

  /** A job (it has `builds`) or something holding jobs. Anything else must not read as "no builds". */
  async function readJob(path, cacheKey) {
    const body = await ask(`${path}/api/json`, { tree: JOB_TREE }, cacheKey)
    if (!Array.isArray(body?.builds) && !Array.isArray(body?.jobs)) {
      throw new AdapterError(
        'Jenkins answered without a list of builds. The user may lack read access, or something in front of Jenkins hides the API.'
      )
    }
    return body
  }

  /** The service's job, following a multibranch project to the service's branch. */
  async function findJob(service) {
    const path = jobPath(service.dataSourceId)
    const job = await readJob(path, `${service.id}:job`)
    if (Array.isArray(job.builds)) return { job, path, branch: null }

    const { branch } = service
    const branchJobPath = path + branchPath(branch)
    let branchJob
    try {
      branchJob = await readJob(branchJobPath, `${service.id}:branch`)
    } catch (err) {
      if (err.status !== 404) throw err
      throw new AdapterError(`Branch "${branch}" not found under this job (404). For a folder, put the job's full path in dataSourceId.`)
    }
    if (!Array.isArray(branchJob.builds)) {
      throw new AdapterError(`"${branch}" under this path is a folder, not a job. Put the job's full path in dataSourceId.`)
    }
    return { job: branchJob, path: branchJobPath, branch }
  }

  /** The build's stage view, or null when there is none (404: no plugin, or not a Pipeline). */
  async function readStages(service, path, build) {
    const finished = !build.building && Boolean(build.result)
    // The timestamp tells a re-created job that reuses a number from the build asked about before
    const key = `${path}:${build.number}:${build.timestamp}`
    const cached = finishedStages.get(service.id)
    if (finished && cached?.key === key) return cached.describe

    let describe = null
    try {
      describe = await ask(`${path}/${build.number}/wfapi/describe`, {}, `${service.id}:stages`)
      if (!Array.isArray(describe?.stages)) {
        throw new AdapterError('Jenkins request failed: the stage data had no list of stages')
      }
    } catch (err) {
      if (err.status !== 404) throw err
    }

    if (finished) finishedStages.set(service.id, { key, describe })
    else finishedStages.delete(service.id)
    return describe
  }

  return {
    id: 'jenkins',
    /** What messages call this system */
    label: 'Jenkins',

    /**
     * @param service registry entry (dataSourceId is the job path; branch is used for multibranch)
     * @returns the normalized pipeline, or null when the job has no usable builds
     */
    async fetchPipeline(service) {
      const { job, path, branch } = await findJob(service)
      const fetchedAt = () => now().toISOString()

      // A running build says more than the one queued behind it
      if (job.inQueue === true && !job.builds[0]?.building) {
        return normalizeQueuedBuild({ service, queueItem: job.queueItem, jobUrl: `${url}${path}/`, branch, fetchedAt: fetchedAt() })
      }

      const picked = pickBuild(job.builds)
      if (!picked) return null
      const { build, status } = picked
      // It goes into a URL path
      if (!Number.isInteger(build.number) || build.number < 1) {
        throw new AdapterError('Jenkins request failed: a build without a usable number')
      }

      const describe = await readStages(service, path, build)
      const runUrl = `${url}${path}/${build.number}/`
      return normalizeJenkinsBuild({ service, build, status, describe, runUrl, branch, fetchedAt: fetchedAt() })
    },

    /** Request counters, for /api/health. */
    stats: http.stats
  }
}
