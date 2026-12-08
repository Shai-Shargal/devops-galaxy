/**
 * Pure mapping from GitHub Actions API payloads to DevOps Galaxy's model.
 * No I/O here, so every rule can be unit-tested with plain objects.
 */

import { stageForJob, groupStages, secondsBetween, firstLine } from './stages.js'

export { stageForJob }

const FAILING_CONCLUSIONS = new Set(['failure', 'timed_out', 'startup_failure', 'action_required'])

/**
 * Health implied by a workflow run:
 *  - not finished            -> 'orange' (running / queued)
 *  - success                 -> 'green'
 *  - failure-like conclusion -> 'red'
 *  - cancelled/skipped/etc.  -> null: says nothing about health, so the
 *                               caller should look at an older run
 */
export function runStatus(run) {
  if (run.status !== 'completed') return 'orange'
  if (run.conclusion === 'success') return 'green'
  if (FAILING_CONCLUSIONS.has(run.conclusion)) return 'red'
  return null
}

/**
 * What an unfinished run is doing. Orange alone cannot say whether it is working, queued behind a busy
 * runner, or waiting for a person to approve it: the UI words those differently.
 *   running   in_progress (and any status GitHub adds later: orange has always meant "in progress")
 *   queued    queued, requested, pending
 *   waiting   waiting (an environment's required reviewers, a deployment gate)
 *   completed finished: its conclusion decides the colour
 */
export function runState(run) {
  switch (run.status) {
    case 'completed':
      return 'completed'
    case 'queued':
    case 'requested':
    case 'pending':
      return 'queued'
    case 'waiting':
      return 'waiting'
    default:
      return 'running'
  }
}

/**
 * Whether a run reflects the health of the tracked branch itself. Excludes:
 *  - pull-request runs (event "pull_request", "pull_request_target", ...);
 *  - runs from forks. GitHub's `exclude_pull_requests` flag misses fork PRs,
 *    and a contributor's fork branch can have the same name as ours (e.g.
 *    "master"), so a stranger's failing PR would otherwise turn us red.
 */
export function isTrackedBranchRun(run, repo) {
  if (typeof run.event === 'string' && run.event.startsWith('pull_request')) return false
  const headRepo = run.head_repository?.full_name
  if (repo && headRepo && headRepo.toLowerCase() !== repo.toLowerCase()) return false
  return true
}

/**
 * From runs ordered newest-first, pick the first one that reflects the
 * tracked branch and says something about health. `repo` is "owner/repo".
 * Returns { run, status } or null if none qualify.
 */
export function pickRun(runs, repo) {
  for (const run of runs) {
    if (!isTrackedBranchRun(run, repo)) continue
    const status = runStatus(run)
    if (status) return { run, status }
  }
  return null
}

/** Job state in the frontend's stage vocabulary. */
export function jobStageStatus(job) {
  if (job.status !== 'completed') return 'running'
  switch (job.conclusion) {
    case 'success':
    case 'neutral':
      return 'passed'
    case 'skipped':
    case 'cancelled':
      return 'skipped'
    default:
      return 'failed'
  }
}

/** Per-job summary, kept alongside stages so unmatched jobs are never hidden. */
export function summarizeJobs(jobs) {
  return jobs.map((job) => ({
    name: job.name,
    stage: stageForJob(job.name),
    status: jobStageStatus(job),
    startedAt: job.started_at ?? null,
    completedAt: job.completed_at ?? null,
    duration: secondsBetween(job.started_at, job.completed_at),
    url: job.html_url ?? null
  }))
}

/** Group jobs into the build/test/deploy stages (by job name: GitHub has no stages of its own). */
export function buildStages(jobs) {
  return groupStages(
    jobs.map((job) => ({
      stage: stageForJob(job.name),
      status: jobStageStatus(job),
      startedAt: job.started_at ?? null,
      completedAt: job.completed_at ?? null,
      done: job.status === 'completed',
      url: job.html_url ?? null
    }))
  )
}

// A workflow file name ("ci.yml") or numeric workflow id
const WORKFLOW_PATTERN = /^[A-Za-z0-9_.-]+$/
// "owner/repo": letters, digits, '.', '_' and '-'
const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/

/** What a GitHub entry in services.json must look like, and where its repository link goes. */
export function githubServiceRules() {
  return {
    validate({ dataSourceId, workflow, where }) {
      if (!REPO_PATTERN.test(dataSourceId)) {
        throw new Error(`${where}: dataSourceId must look like "owner/repo" (got "${dataSourceId}")`)
      }
      if (workflow !== undefined && !WORKFLOW_PATTERN.test(workflow)) {
        throw new Error(`${where}: "workflow" must be a workflow file name like "ci.yml"`)
      }
    },
    repositoryUrl: (dataSourceId) => `https://github.com/${dataSourceId}`
  }
}

/** Assemble the pipeline object the API returns for one service. */
export function normalizePipeline({ service, run, status, jobs, fetchedAt }) {
  const completed = run.status === 'completed'
  const commit = run.head_commit
  const repoUrl = (run.repository?.html_url ?? service.repository ?? '').replace(/\/+$/, '')

  return {
    serviceId: service.id,
    status,
    runState: runState(run),
    stages: buildStages(jobs),
    jobs: summarizeJobs(jobs),
    // No author email on purpose: the API is unauthenticated, so anything here is public.
    lastCommit: {
      hash: run.head_sha ?? commit?.id ?? '',
      message: firstLine(commit?.message),
      author: commit?.author?.name ?? run.actor?.login ?? '',
      url: repoUrl && run.head_sha ? `${repoUrl}/commit/${run.head_sha}` : '',
      pushedAt: commit?.timestamp ?? null
    },
    runId: run.id,
    runNumber: run.run_number,
    runUrl: run.html_url ?? null,
    branch: run.head_branch ?? null,
    triggeredBy: run.triggering_actor?.login ?? run.actor?.login ?? null,
    triggeredAt: run.run_started_at ?? run.created_at ?? null,
    completedAt: completed ? (run.updated_at ?? null) : null,
    totalDuration: completed ? secondsBetween(run.run_started_at ?? run.created_at, run.updated_at) : null,
    fetchedAt
  }
}
