/**
 * Pure mapping from Jenkins API payloads to DevOps Galaxy's model.
 * No I/O here, so every rule can be unit-tested with plain objects.
 */

import { stageForJob, groupStages, secondsBetween, firstLine } from './stages.js'

/** "team/api" is the job "api" in the folder "team": /job/team/job/api */
export function jobPath(dataSourceId) {
  return dataSourceId
    .split('/')
    .map((name) => `/job/${encodeURIComponent(name)}`)
    .join('')
}

// Characters Jenkins does not allow in a job name. A multibranch project stores them percent-encoded
// in the branch job's name ("a/b" is the job "a%2Fb", seen on a real server), so the URL encodes that again.
const NOT_IN_A_JOB_NAME = /[?*/\\%!@#$^&|<>[\]:;]/g

export function branchPath(branch) {
  const name = branch.replace(NOT_IN_A_JOB_NAME, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`)
  return `/job/${encodeURIComponent(name)}`
}

/**
 * Health implied by a build:
 *  - still running      -> 'orange' (its result so far does not count yet)
 *  - SUCCESS            -> 'green'
 *  - FAILURE, UNSTABLE  -> 'red' (UNSTABLE is a finished build with failing tests)
 *  - ABORTED, NOT_BUILT -> null: says nothing about health, so look at an older one
 *  - no result yet      -> 'orange'
 */
export function buildStatus({ result, building }) {
  if (building) return 'orange'
  if (result === 'SUCCESS') return 'green'
  if (result === 'FAILURE' || result === 'UNSTABLE') return 'red'
  if (result === 'ABORTED' || result === 'NOT_BUILT') return null
  return 'orange'
}

/** From builds ordered newest-first: { build, status } for the first that counts, or null. */
export function pickBuild(builds) {
  for (const build of builds) {
    const status = buildStatus(build)
    if (status) return { build, status }
  }
  return null
}

const WAITING_FOR_A_PERSON = 'PAUSED_PENDING_INPUT'

/** Stage state (Pipeline Stage View plugin) in the frontend's vocabulary. */
export function jenkinsStageStatus({ status }) {
  switch (status) {
    case 'SUCCESS':
      return 'passed'
    case 'FAILED':
    case 'UNSTABLE':
      return 'failed'
    case 'ABORTED':
    case 'NOT_EXECUTED':
      return 'skipped'
    default:
      return 'running'
  }
}

/** Jenkins gives milliseconds since 1970, and 0 for "never". */
const isoTime = (ms) => (Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null)

// Jenkins' own steps, and only checking the code out, are not building it
const HOUSEKEEPING = /^declarative:|^check[ -]?out( scm| code| sources?)?$/i

// Longer than this and a stage did something
const NEVER_RAN_BELOW_MS = 100

/**
 * The stages in the model's words (a stage has a start and a length, no end).
 *
 * After a failure, a Declarative Pipeline reports every later stage as FAILED too, with the same
 * error and a few milliseconds, although none of them ran. Those are "skipped", with no times.
 */
function describedStages(stages, url) {
  const seenErrors = new Set()
  return stages.map((stage) => {
    const error = stage.status === 'FAILED' && stage.error ? `${stage.error.type}\n${stage.error.message}` : null
    const neverRan = error !== null && seenErrors.has(error) && stage.durationMillis < NEVER_RAN_BELOW_MS
    if (error !== null) seenErrors.add(error)

    const status = neverRan ? 'skipped' : jenkinsStageStatus(stage)
    const startedAt = neverRan ? null : isoTime(stage.startTimeMillis)
    const done = status !== 'running'
    const completedAt = done && startedAt ? isoTime(stage.startTimeMillis + (stage.durationMillis ?? 0)) : null
    const name = stage.name ?? ''
    return { name, stage: HOUSEKEEPING.test(name) ? null : stageForJob(name), status, startedAt, completedAt, done, url }
  })
}

export function buildJenkinsStages(stages, runUrl) {
  return groupStages(describedStages(stages, runUrl))
}

function summarizeStages(stages, runUrl) {
  return describedStages(stages, runUrl).map(({ name, stage, status, startedAt, completedAt, url }) => ({
    name,
    stage,
    status,
    startedAt,
    completedAt,
    duration: secondsBetween(startedAt, completedAt),
    url
  }))
}

// The API has no authentication, so anything that looks like an address is left out
const noAddress = (value) => (typeof value === 'string' && !value.includes('@') ? value : null)

const newest = (changes) =>
  changes.reduce((best, change) => (!best || (change.timestamp ?? 0) >= (best.timestamp ?? 0) ? change : best), null)

/**
 * The commit a build was made from. The git plugin notes the built revision; the change lists
 * (oldest first; `changeSets` on a Pipeline run, `changeSet` on a freestyle one) say what it was.
 */
export function buildCommit(build) {
  const sets = build.changeSets ?? (build.changeSet ? [build.changeSet] : [])
  const changes = sets.flatMap((set) => set?.items ?? [])
  const built = [...new Set((build.actions ?? []).map((a) => a?.lastBuiltRevision?.SHA1).filter(Boolean))]
  const change = newest(changes.filter((c) => built.includes(c.commitId))) ?? newest(changes)
  return {
    // With no change to go by, a revision is only claimed when there is just one repository
    hash: change?.commitId ?? (built.length === 1 ? built[0] : ''),
    message: firstLine(change?.msg),
    author: noAddress(change?.author?.fullName) ?? '',
    url: '',
    pushedAt: isoTime(change?.timestamp)
  }
}

/** The user id of whoever pressed "Build", if someone did. */
function startedBy(build) {
  const causes = (build.actions ?? []).flatMap((action) => action?.causes ?? [])
  return noAddress(causes.find((cause) => cause?.userId)?.userId)
}

/**
 * Assemble the pipeline object the API returns for one service: the same fields as GitHub's.
 * `describe` is the stage view of the build, or null when there is none: then no stage is shown,
 * rather than one made up from the build's result.
 */
export function normalizeJenkinsBuild({ service, build, status, describe, runUrl, branch, fetchedAt }) {
  const stages = describe?.stages ?? []
  const running = build.building || !build.result
  const waiting = running && [describe, ...stages].some((part) => part?.status === WAITING_FOR_A_PERSON)
  const completedAt = running ? null : isoTime(build.timestamp + (build.duration ?? 0))

  return {
    serviceId: service.id,
    status,
    runState: waiting ? 'waiting' : running ? 'running' : 'completed',
    stages: buildJenkinsStages(stages, runUrl),
    jobs: summarizeStages(stages, runUrl),
    lastCommit: buildCommit(build),
    runId: build.number,
    runNumber: build.number,
    runUrl,
    branch,
    triggeredBy: startedBy(build),
    triggeredAt: isoTime(build.timestamp),
    completedAt,
    totalDuration: running ? null : Math.round((build.duration ?? 0) / 1000),
    fetchedAt
  }
}

/** A build still in the queue has no number, commit or stages yet; none are claimed. */
export function normalizeQueuedBuild({ service, queueItem, jobUrl, branch, fetchedAt }) {
  return {
    serviceId: service.id,
    status: 'orange',
    runState: 'queued',
    stages: {},
    jobs: [],
    lastCommit: { hash: '', message: '', author: '', url: '', pushedAt: null },
    runId: null,
    runNumber: null,
    runUrl: jobUrl,
    branch,
    triggeredBy: null,
    triggeredAt: isoTime(queueItem?.inQueueSince),
    completedAt: null,
    totalDuration: null,
    fetchedAt
  }
}

// A job name may hold spaces and brackets, but not these (control characters included)
const NOT_IN_A_PATH = /[?#\\\u0000-\u001f]/

const isJobName = (name) => name.trim() !== '' && name !== '.' && name !== '..' && !NOT_IN_A_PATH.test(name)

/** What a Jenkins entry in services.json must look like. `webUrl` is JENKINS_URL, null when unset. */
export function jenkinsServiceRules(webUrl = null) {
  return {
    validate({ dataSourceId, workflow, where }) {
      if (!webUrl) {
        throw new Error(`${where}: a Jenkins service needs JENKINS_URL, the address of your Jenkins`)
      }
      if (!dataSourceId.split('/').every(isJobName)) {
        throw new Error(`${where}: dataSourceId must be a job path like "folder/job" (got "${dataSourceId}")`)
      }
      if (workflow !== undefined) {
        throw new Error(`${where}: "workflow" is a GitHub setting; a Jenkins service names its job in dataSourceId`)
      }
    },
    // Jenkins does not say where the code lives; set "repository" to link it
    repositoryUrl: () => ''
  }
}
