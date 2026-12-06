/**
 * Pipeline aggregator — owns the in-memory pipeline status of every service.
 *
 * Refreshes call each service's adapter and store the normalized result.
 * Failures never wipe good data: the last successful pipeline keeps being
 * served, flagged `stale`, along with the error. A rate-limit error pauses
 * all refreshing until the upstream reset time instead of burning requests,
 * and every service the pause keeps from being refreshed says so (it is never
 * left looking untouched).
 */

import { AdapterError, AuthError, RateLimitError } from '../errors.js'
import { summarizeHealth } from './healthSummary.js'

const DEFAULT_CONCURRENCY = 5
// A rejected token stays rejected until someone fixes it: look again now and then, not every cycle.
const DEFAULT_AUTH_RETRY_MS = 5 * 60_000
// An adapter's resume time is not trusted blindly (a new adapter may get it wrong): unusable or
// already-past means "try again in a minute"; far away is capped, so a bad value cannot stop
// refreshing for good.
const FALLBACK_PAUSE_MS = 60_000
const MAX_PAUSE_MS = 2 * 60 * 60_000

/** A valid Date in the future, at most MAX_PAUSE_MS away, whatever `value` is. */
function usableResumeTime(value, nowMs) {
  const ms = value instanceof Date ? value.getTime() : Number.NaN
  if (!Number.isFinite(ms) || ms <= nowMs) return new Date(nowMs + FALLBACK_PAUSE_MS)
  return new Date(Math.min(ms, nowMs + MAX_PAUSE_MS))
}

/** Run `worker` over `items` with at most `limit` in flight. */
async function mapWithConcurrency(items, limit, worker) {
  let next = 0
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) await worker(items[next++])
  })
  await Promise.all(runners)
}

export function createPipelineAggregator({
  registry,
  adapters,
  now = () => new Date(),
  logger = console,
  concurrency = DEFAULT_CONCURRENCY,
  authRetryMs = DEFAULT_AUTH_RETRY_MS,
  // How often data is meant to be refreshed; lets health tell data nobody refreshes any more from fresh data.
  refreshIntervalMs = null
}) {
  /** serviceId -> { status, pipeline, noPipeline, fetchedAt, lastAttemptAt, error } */
  const state = new Map()
  /** While set and in the future, nothing is fetched: { until: Date, reason: 'rate_limit' | 'auth', cause: string } */
  let pause = null
  /** Set from the first 401 until a request succeeds again: { since, retryAt, message } (ISO strings) */
  let authFailure = null
  let lastRefreshAt = null
  let lastSuccessAt = null
  /** serviceId -> the error message we last logged for it: logs say what CHANGED, not what persists */
  const loggedFailures = new Map()
  let loggedStatus = 'starting'
  let inFlight = null

  const isPaused = () => pause !== null && now() < pause.until

  /** Pause until `until`, unless we are already paused for longer. */
  function startPause(reason, cause, until) {
    if (isPaused() && pause.until >= until) return
    pause = { until, reason, cause }
  }

  /** Keep what we know about a service and record why it was not refreshed. */
  function recordFailure(service, message, attemptAt) {
    const previous = state.get(service.id)
    state.set(service.id, {
      status: previous?.status ?? 'unknown',
      pipeline: previous?.pipeline ?? null,
      noPipeline: false,
      fetchedAt: previous?.fetchedAt ?? null,
      lastAttemptAt: attemptAt,
      error: { message, at: attemptAt }
    })
  }

  /** A service the pause kept from being refreshed: say so, rather than look untouched. */
  function recordPaused(service) {
    recordFailure(
      service,
      `Refresh paused: ${pause.cause}. Refreshing resumes at ${pause.until.toISOString()}.`,
      now().toISOString()
    )
  }

  async function refreshOne(service) {
    if (isPaused()) return recordPaused(service)

    const attemptAt = now().toISOString()
    try {
      const pipeline = await adapters.get(service.dataSource).fetchPipeline(service)
      state.set(service.id, {
        status: pipeline?.status ?? 'unknown',
        pipeline,
        noPipeline: pipeline === null,
        fetchedAt: attemptAt,
        lastAttemptAt: attemptAt,
        error: null
      })
      lastSuccessAt = attemptAt
      if (loggedFailures.delete(service.id)) logger.info(`[aggregator] "${service.id}" recovered`)
      if (authFailure) {
        logger.info('[aggregator] GitHub token accepted again; refreshing has resumed')
        authFailure = null
        if (pause?.reason === 'auth') pause = null
      }
    } catch (err) {
      if (err instanceof AuthError) {
        const retryAt = new Date(now().getTime() + authRetryMs)
        if (!authFailure) {
          // Once per episode: the retries that follow are expected and stay quiet
          logger.error(
            `[aggregator] ${err.message} Refreshing is paused; it will be retried every ${authRetryMs / 60_000} minutes ` +
              'and resumes by itself once the token works.'
          )
          authFailure = { since: attemptAt, retryAt: retryAt.toISOString(), message: err.message }
        } else {
          authFailure.retryAt = retryAt.toISOString()
        }
        startPause('auth', 'GitHub rejected the token', retryAt)
      } else if (err instanceof RateLimitError) {
        startPause('rate_limit', 'GitHub rate limit reached', usableResumeTime(err.resetAt, now().getTime()))
        logger.warn(`[aggregator] ${err.message}; pausing refreshes until ${pause.until.toISOString()}`)
      } else if (!(err instanceof AdapterError)) {
        // Not an expected upstream failure — this is a bug worth a stack trace.
        logger.error(`[aggregator] unexpected error refreshing "${service.id}":`, err)
        loggedFailures.set(service.id, err.message)
      } else if (loggedFailures.get(service.id) !== err.message) {
        // Expected upstream failure: said once per service and per reason, not every cycle
        logger.warn(`[aggregator] "${service.id}" cannot be refreshed: ${err.message}`)
        loggedFailures.set(service.id, err.message)
      }
      recordFailure(service, err.message, attemptAt)
    }
  }

  function view(serviceId) {
    const entry = state.get(serviceId)
    if (!entry) {
      return {
        fetched: false,
        status: 'unknown',
        pipeline: null,
        noPipeline: false,
        fetchedAt: null,
        error: null,
        stale: false,
        unknownReason: 'not_fetched'
      }
    }
    return {
      fetched: true,
      status: entry.status,
      pipeline: entry.pipeline,
      noPipeline: entry.noPipeline,
      fetchedAt: entry.fetchedAt,
      error: entry.error,
      // Serving old data because the latest refresh failed
      stale: Boolean(entry.error && entry.pipeline),
      // Why there is no status, for a service that has none: grey alone cannot say "not asked yet",
      // "the repository has no runs" and "the upstream failed" apart
      unknownReason: entry.pipeline ? null : entry.noPipeline ? 'no_runs' : entry.error ? 'error' : null
    }
  }

  const summary = () =>
    summarizeHealth({
      views: registry.all().map((service) => view(service.id)),
      nowMs: now().getTime(),
      refreshIntervalMs,
      lastRefreshAt,
      rateLimitedUntil: isPaused() && pause.reason === 'rate_limit' ? pause.until.toISOString() : null,
      auth: authFailure ? { rejected: true, ...authFailure } : { rejected: false }
    })

  /** Log the overall status when it changes (and "starting -> ok" is not news). */
  function logStatusChange() {
    const { status, reasons, counts } = summary()
    const previous = loggedStatus
    if (status === previous) return
    loggedStatus = status
    if (status === 'ok') {
      if (previous === 'starting') return
      return logger.info(`[health] ${previous} -> ok: all ${counts.total} services are up to date`)
    }
    logger.warn(`[health] ${previous} -> ${status}: ${reasons.join(' ')}`)
  }

  return {
    /**
     * Refresh every service. Concurrent calls share one in-flight refresh.
     * Resolves when done; never rejects for per-service failures.
     */
    refreshAll() {
      if (isPaused()) {
        for (const service of registry.all()) recordPaused(service)
        return Promise.resolve()
      }
      if (pause) {
        // The pause is over (isPaused() was false). A rate limit says so; a token retry just proceeds.
        if (pause.reason === 'rate_limit') logger.info('[aggregator] rate limit window is over; refreshing has resumed')
        pause = null
      }
      if (inFlight) return inFlight
      inFlight = mapWithConcurrency(registry.all(), concurrency, refreshOne)
        .then(() => {
          lastRefreshAt = now().toISOString()
          logStatusChange()
        })
        .finally(() => {
          inFlight = null
        })
      return inFlight
    },

    /** Current view of one service's pipeline state. */
    view,

    /** True until the first refresh has finished (the same moment health stops saying "starting"). */
    warmingUp: () => lastRefreshAt === null,

    /** Operational status for the health endpoint: see healthSummary.js for what the status means. */
    health: () => ({
      ...summary(),
      lastRefreshAt,
      lastSuccessAt,
      rateLimitedUntil: isPaused() && pause.reason === 'rate_limit' ? pause.until.toISOString() : null,
      auth: authFailure ? { rejected: true, ...authFailure } : { rejected: false },
      upstream: adapters.stats()
    })
  }
}
