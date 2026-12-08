/**
 * Pipeline aggregator — owns the in-memory pipeline status of every service.
 *
 * Refreshes call each service's adapter and store the normalized result.
 * Failures never wipe good data: the last successful pipeline keeps being
 * served, flagged `stale`, along with the error. A rate-limit error pauses
 * refreshing until the upstream reset time instead of burning requests, and
 * every service the pause keeps from being refreshed says so (it is never
 * left looking untouched).
 *
 * A pause and a rejected token belong to ONE CI system (adapter): GitHub being
 * rate limited must not stop GitLab, and a rejected GitLab token must not be
 * blamed on GitHub. So that state is kept per adapter id (`service.dataSource`).
 *
 * Scheduling is per system too: each has its own pool of requests and its own refresh in flight, so one
 * that hangs delays only itself, in this cycle and in the ones after it.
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
  /**
   * adapterId -> while set and in the future, none of that adapter's services is fetched:
   * { until: Date, reason: 'rate_limit' | 'auth', cause: string }
   */
  const pauses = new Map()
  /** adapterId -> set from that adapter's first 401 until a request succeeds again: { since, retryAt, message } (ISO strings) */
  const authFailures = new Map()
  /** When a refresh of EVERY system last completed: null until each has finished one */
  let lastRefreshAt = null
  let lastSuccessAt = null
  /** serviceId -> the error message we last logged for it: logs say what CHANGED, not what persists */
  const loggedFailures = new Map()
  let loggedStatus = 'starting'
  /** adapterId -> that system's refresh that is running now (a Promise) */
  const inFlight = new Map()
  /** adapterIds that have finished a refresh since lastRefreshAt last moved */
  const finishedSince = new Set()

  /** adapterId -> its services, for each CI system that has any (in registry order) */
  const bySystem = () => Map.groupBy(registry.all(), (service) => service.dataSource)

  /** What the adapter is called in messages: its own label, else its id (never someone else's name). */
  const labelOf = (adapterId) => adapters.get(adapterId).label ?? adapterId

  const isPaused = (adapterId) => {
    const pause = pauses.get(adapterId)
    return pause !== undefined && now() < pause.until
  }

  /** Pause `adapterId` until `until`, unless it is already paused for longer. */
  function startPause(adapterId, reason, cause, until) {
    if (isPaused(adapterId) && pauses.get(adapterId).until >= until) return
    pauses.set(adapterId, { until, reason, cause })
  }

  /** A pause that has run out (isPaused() is false): a rate limit says so, a token retry just proceeds. */
  function endExpiredPause(adapterId) {
    const pause = pauses.get(adapterId)
    if (!pause || isPaused(adapterId)) return
    if (pause.reason === 'rate_limit') {
      logger.info(`[aggregator] ${labelOf(adapterId)} rate limit window is over; refreshing has resumed`)
    }
    pauses.delete(adapterId)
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
    const pause = pauses.get(service.dataSource)
    recordFailure(
      service,
      `Refresh paused: ${pause.cause}. Refreshing resumes at ${pause.until.toISOString()}.`,
      now().toISOString()
    )
  }

  async function refreshOne(service) {
    const adapterId = service.dataSource
    if (isPaused(adapterId)) return recordPaused(service)

    const attemptAt = now().toISOString()
    try {
      const pipeline = await adapters.get(adapterId).fetchPipeline(service)
      state.set(service.id, {
        status: pipeline?.status ?? 'unknown',
        pipeline,
        noPipeline: pipeline === null,
        fetchedAt: attemptAt,
        lastAttemptAt: attemptAt,
        error: null
      })
      // Systems refresh independently, so a slow request may succeed after one that was made later
      if (lastSuccessAt === null || attemptAt > lastSuccessAt) lastSuccessAt = attemptAt
      if (loggedFailures.delete(service.id)) logger.info(`[aggregator] "${service.id}" recovered`)
      if (authFailures.has(adapterId)) {
        logger.info(`[aggregator] ${labelOf(adapterId)} token accepted again; refreshing has resumed`)
        authFailures.delete(adapterId)
        if (pauses.get(adapterId)?.reason === 'auth') pauses.delete(adapterId)
      }
    } catch (err) {
      if (err instanceof AuthError) {
        const retryAt = new Date(now().getTime() + authRetryMs)
        const failure = authFailures.get(adapterId)
        if (!failure) {
          // Once per episode: the retries that follow are expected and stay quiet
          logger.error(
            `[aggregator] ${err.message} Refreshing ${labelOf(adapterId)} is paused; it will be retried every ` +
              `${authRetryMs / 60_000} minutes and resumes by itself once the token works.`
          )
          authFailures.set(adapterId, { since: attemptAt, retryAt: retryAt.toISOString(), message: err.message })
        } else {
          failure.retryAt = retryAt.toISOString()
        }
        startPause(adapterId, 'auth', `${labelOf(adapterId)} rejected the token`, retryAt)
      } else if (err instanceof RateLimitError) {
        startPause(adapterId, 'rate_limit', `${labelOf(adapterId)} rate limit reached`, usableResumeTime(err.resetAt, now().getTime()))
        logger.warn(
          `[aggregator] ${err.message}; pausing ${labelOf(adapterId)} refreshes until ${pauses.get(adapterId).until.toISOString()}`
        )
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

  /** Each CI system that has services, with its own pause and token state (in registry order). */
  function upstreams() {
    return [...bySystem().keys()].map((id) => ({
      id,
      label: labelOf(id),
      rateLimitedUntil: isPaused(id) && pauses.get(id).reason === 'rate_limit' ? pauses.get(id).until.toISOString() : null,
      auth: authFailures.has(id) ? { rejected: true, ...authFailures.get(id) } : { rejected: false }
    }))
  }

  const summary = () =>
    summarizeHealth({
      views: registry.all().map((service) => view(service.id)),
      nowMs: now().getTime(),
      refreshIntervalMs,
      lastRefreshAt,
      upstreams: upstreams()
    })

  /**
   * The old top-level fields, now "any system": the latest pause, and the first rejected token (with its
   * system). Operators and the README rely on them; `adapters` has the detail.
   */
  function rollups() {
    const all = upstreams()
    const limits = all.map((u) => u.rateLimitedUntil).filter(Boolean).sort()
    const rejected = all.find((u) => u.auth.rejected)
    return {
      rateLimitedUntil: limits.length > 0 ? limits[limits.length - 1] : null,
      auth: rejected ? { ...rejected.auth, adapter: rejected.id } : { rejected: false }
    }
  }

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

  /** One system has finished. "Last refresh" moves only when every system has since it last moved. */
  function noteFinished(adapterId) {
    finishedSince.add(adapterId)
    if (finishedSince.size === bySystem().size) {
      lastRefreshAt = now().toISOString()
      finishedSince.clear()
    }
    logStatusChange() // says nothing while still "starting"
  }

  /** Refresh one system's services, or join the refresh of them that is already running. */
  function refreshSystem(adapterId, services) {
    let running = inFlight.get(adapterId)
    if (!running) {
      running = mapWithConcurrency(services, concurrency, refreshOne)
        .then(() => noteFinished(adapterId))
        .finally(() => inFlight.delete(adapterId))
      inFlight.set(adapterId, running)
    }
    return running
  }

  return {
    /**
     * Refresh every service. A system whose previous refresh is still running is not asked again: the call
     * shares that one. Resolves when every system is done; never rejects for per-service failures.
     */
    refreshAll() {
      for (const id of [...pauses.keys()]) endExpiredPause(id)
      const held = registry.all().filter((service) => isPaused(service.dataSource))
      if (held.length > 0 && held.length === registry.size) {
        // Everything is held back: say so on every service, and do not move "last refresh" (nothing was refreshed)
        for (const service of held) recordPaused(service)
        return Promise.resolve()
      }
      const systems = bySystem()
      if (systems.size === 0) lastRefreshAt = now().toISOString() // nothing to wait for
      // refreshOne leaves a paused system's services alone (and says why)
      return Promise.all([...systems].map(([id, services]) => refreshSystem(id, services))).then(() => {})
    },

    /** Current view of one service's pipeline state. */
    view,

    /** True until every system has finished a first refresh (the same moment health stops saying "starting"). */
    warmingUp: () => lastRefreshAt === null,

    /** Operational status for the health endpoint: see healthSummary.js for what the status means. */
    health: () => ({
      ...summary(),
      lastRefreshAt,
      lastSuccessAt,
      ...rollups(),
      // The same, per CI system: what is paused or rejected is always one system's
      adapters: Object.fromEntries(upstreams().map(({ id, rateLimitedUntil, auth }) => [id, { rateLimitedUntil, auth }])),
      upstream: adapters.stats()
    })
  }
}
