/**
 * How long a run has been going, and whether that is too long.
 *
 * A planet that stays orange for days reads as "in progress" while a runner is dead or an approval
 * nobody gave is holding it. This is worked out when a response is built, not when the data is
 * fetched, because a run keeps getting older after it was fetched. It uses the SERVER's clock
 * (never the browser's), against the start time GitHub reported.
 */

/**
 * `pipeline` with `activeForSeconds` and `stuck` added, if its run has not finished. Anything else
 * (a finished run, no pipeline) is returned as it is. The input is never changed: the cached
 * pipeline is shared by every request.
 *
 * Stale data is never called stuck: the last refresh failed, so the run may have finished since,
 * and "stuck" would be a claim nobody has checked. Its age is still reported.
 *
 * A missing or unreadable start time says nothing about how long the run has gone: no age, not stuck.
 * A start time in the future (clock skew) counts as just started.
 */
export function withActivity(pipeline, nowMs, stuckAfterMs, { stale = false } = {}) {
  if (!pipeline || pipeline.status !== 'orange') return pipeline

  const startedMs = typeof pipeline.triggeredAt === 'string' ? Date.parse(pipeline.triggeredAt) : Number.NaN
  if (!Number.isFinite(startedMs)) return { ...pipeline, stuck: false }

  const ageMs = Math.max(0, nowMs - startedMs)
  return {
    ...pipeline,
    activeForSeconds: Math.round(ageMs / 1000),
    stuck: !stale && ageMs > stuckAfterMs
  }
}
