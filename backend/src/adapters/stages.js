/**
 * The model's build / test / deploy stages, shared by every adapter. Pure.
 */

// Order matters: "Build and deploy" counts as deploy, "test-build" as test.
const STAGE_PATTERNS = [
  ['deploy', /deploy|release|publish|ship/i],
  ['test', /test|spec|e2e|coverage/i],
  ['build', /build|compile|lint|typecheck|type-check|package|bundle|install|check/i]
]

/** Which of the model's stages a name belongs to, or null. */
export function stageForJob(name) {
  for (const [stage, pattern] of STAGE_PATTERNS) {
    if (pattern.test(name)) return stage
  }
  return null
}

// When several jobs share a stage (e.g. a test matrix) the worst state wins.
const STAGE_STATUS_PRIORITY = ['failed', 'running', 'passed', 'skipped']

export function secondsBetween(start, end) {
  if (!start || !end) return null
  return Math.max(0, Math.round((new Date(end) - new Date(start)) / 1000))
}

export function earliest(values) {
  const present = values.filter(Boolean).sort()
  return present[0] ?? null
}

export function latest(values) {
  const present = values.filter(Boolean).sort()
  return present.at(-1) ?? null
}

export function firstLine(text) {
  return (text ?? '').split('\n')[0].trim()
}

/**
 * Group jobs into stages. Stages with no matching job are omitted. Duration is the wall-clock
 * span of the stage's jobs (they run in parallel), in seconds.
 *
 * @param jobs  [{ stage, status, startedAt, completedAt, done, url }], already in the model's words
 */
export function groupStages(jobs) {
  const grouped = {}
  for (const job of jobs) {
    if (!job.stage) continue
    ;(grouped[job.stage] ??= []).push(job)
  }

  const stages = {}
  for (const [stage, stageJobs] of Object.entries(grouped)) {
    const statuses = stageJobs.map((j) => j.status)
    const startedAt = earliest(stageJobs.map((j) => j.startedAt))
    const completedAt = stageJobs.every((j) => j.done) ? latest(stageJobs.map((j) => j.completedAt)) : null

    stages[stage] = {
      status: STAGE_STATUS_PRIORITY.find((s) => statuses.includes(s)),
      startedAt,
      completedAt,
      duration: secondsBetween(startedAt, completedAt),
      url: stageJobs[0].url ?? null
    }
  }
  return stages
}
