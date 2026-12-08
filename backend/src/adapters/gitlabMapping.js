/**
 * Pure mapping from GitLab CI API payloads to DevOps Galaxy's model.
 * No I/O here, so every rule can be unit-tested with plain objects.
 */

import { stageForJob, groupStages, secondsBetween, earliest, latest, firstLine } from './stages.js'

const QUEUED = new Set(['created', 'pending', 'preparing', 'waiting_for_resource', 'waiting_for_callback', 'scheduled'])

/**
 * Health implied by a pipeline:
 *  - success            -> 'green'
 *  - failed             -> 'red'
 *  - canceled, skipped  -> null: says nothing about health, so look at an older one
 *  - anything else      -> 'orange' (running, queued, waiting for a person, or a status added later)
 */
export function pipelineStatus({ status }) {
  if (status === 'success') return 'green'
  if (status === 'failed') return 'red'
  if (status === 'canceled' || status === 'skipped') return null
  return 'orange'
}

/** What an unfinished pipeline is doing, in the words the UI knows (see githubMapping.runState). */
export function pipelineState({ status }) {
  if (status === 'success' || status === 'failed') return 'completed'
  if (status === 'manual') return 'waiting'
  return QUEUED.has(status) ? 'queued' : 'running'
}

// These run for a merge request, a parent pipeline or a security scan, not for the branch itself
const NOT_THE_BRANCH = new Set([
  'merge_request_event',
  'external_pull_request_event',
  'parent_pipeline',
  'ondemand_dast_scan',
  'ondemand_dast_validation'
])

/** From pipelines ordered newest-first: { pipeline, status } for the first that counts, or null. */
export function pickPipeline(pipelines) {
  for (const pipeline of pipelines) {
    if (NOT_THE_BRANCH.has(pipeline.source)) continue
    const status = pipelineStatus(pipeline)
    if (status) return { pipeline, status }
  }
  return null
}

/** Job state in the frontend's stage vocabulary. */
export function gitlabJobStatus(job) {
  switch (job.status) {
    case 'success':
      return 'passed'
    case 'failed':
      return 'failed'
    case 'canceled':
    case 'skipped':
      return 'skipped'
    case 'manual':
      // Optional (allowed to fail): nobody has to run it. Otherwise the pipeline is waiting for it.
      return job.allow_failure ? 'skipped' : 'running'
    default:
      return 'running'
  }
}

/** GitLab's own stage name decides; the job name is the fallback ("verify" says nothing by itself). */
const stageOf = (job) => stageForJob(job.stage ?? '') ?? stageForJob(job.name ?? '')

export function buildGitlabStages(jobs) {
  // "created" is a job still waiting for earlier stages. A stage made only of those has not started,
  // so it is left out (GitHub does not even list such jobs) rather than shown as running.
  const started = new Set(jobs.filter((job) => job.status !== 'created').map(stageOf))
  return groupStages(
    jobs.map((job) => {
      const status = gitlabJobStatus(job)
      return {
        stage: started.has(stageOf(job)) ? stageOf(job) : null,
        // A job that is allowed to fail does not fail its stage (GitLab: "passed with warnings")
        status: status === 'failed' && job.allow_failure ? 'passed' : status,
        startedAt: job.started_at ?? null,
        completedAt: job.finished_at ?? null,
        done: status !== 'running',
        url: job.web_url ?? null
      }
    })
  )
}

function summarizeJobs(jobs) {
  return jobs.map((job) => ({
    name: job.name,
    stage: stageOf(job),
    status: gitlabJobStatus(job),
    startedAt: job.started_at ?? null,
    completedAt: job.finished_at ?? null,
    duration: secondsBetween(job.started_at, job.finished_at),
    url: job.web_url ?? null
  }))
}

/**
 * When the work now going on began. GitLab keeps the pipeline's created_at when a job is retried, so a
 * retry of yesterday's pipeline would look a day old (and "stuck"). A retried job is a new job, so the
 * running and queued jobs' own creation times say; without any, the pipeline's does.
 */
function activeSince(pipeline, jobs) {
  const active = jobs.filter((job) => job.status === 'running' || job.status === 'pending')
  return earliest(active.map((job) => job.created_at)) ?? pipeline.created_at ?? null
}

/** Assemble the pipeline object the API returns for one service: the same fields as GitHub's. */
export function normalizeGitlabPipeline({ service, pipeline, status, jobs, fetchedAt }) {
  const state = pipelineState(pipeline)
  const completed = state === 'completed'
  // The pipeline list carries no commit or user; every job payload does
  const commit = jobs.find((job) => job.commit)?.commit
  const startedAt = earliest(jobs.map((job) => job.started_at))
  const finishedAt = completed ? (latest(jobs.map((job) => job.finished_at)) ?? pipeline.updated_at ?? null) : null

  return {
    serviceId: service.id,
    status,
    runState: state,
    stages: buildGitlabStages(jobs),
    jobs: summarizeJobs(jobs),
    // No author email on purpose: the API is unauthenticated, so anything here is public.
    lastCommit: {
      hash: pipeline.sha ?? commit?.id ?? '',
      message: firstLine(commit?.title ?? commit?.message),
      author: commit?.author_name ?? '',
      url: commit?.web_url ?? '',
      pushedAt: commit?.committed_date ?? null
    },
    runId: pipeline.id,
    runNumber: pipeline.iid,
    runUrl: pipeline.web_url ?? null,
    branch: pipeline.ref ?? null,
    triggeredBy: jobs.find((job) => job.user)?.user.username ?? null,
    triggeredAt: activeSince(pipeline, jobs),
    completedAt: finishedAt,
    totalDuration: completed ? secondsBetween(startedAt, finishedAt) : null,
    fetchedAt
  }
}

// "group/project", with any number of subgroups; a segment of only dots is not a name
const PATH_SEGMENT = /^(?!\.{1,2}$)[A-Za-z0-9_.-]+$/

/** What a GitLab entry in services.json must look like. `webUrl` is where its repository links go. */
export function gitlabServiceRules(webUrl = 'https://gitlab.com') {
  return {
    validate({ dataSourceId, workflow, where }) {
      const segments = dataSourceId.split('/')
      if (segments.length < 2 || !segments.every((segment) => PATH_SEGMENT.test(segment))) {
        throw new Error(`${where}: dataSourceId must look like "group/project" (got "${dataSourceId}")`)
      }
      if (workflow !== undefined) {
        throw new Error(`${where}: "workflow" is a GitHub setting; a GitLab project has one pipeline per branch`)
      }
    },
    repositoryUrl: (dataSourceId) => `${webUrl}/${dataSourceId}`
  }
}
