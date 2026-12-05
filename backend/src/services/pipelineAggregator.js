/**
 * Pipeline aggregator — owns the in-memory pipeline status of every service.
 *
 * Refreshes call each service's adapter and store the normalized result.
 * Failures never wipe good data: the last successful pipeline keeps being
 * served, flagged `stale`, along with the error. A rate-limit error pauses
 * all refreshing until the upstream reset time instead of burning requests.
 */

import { RateLimitError } from '../errors.js'

const DEFAULT_CONCURRENCY = 5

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
  concurrency = DEFAULT_CONCURRENCY
}) {
  /** serviceId -> { status, pipeline, noPipeline, fetchedAt, lastAttemptAt, error } */
  const state = new Map()
  let pausedUntil = null
  let lastRefreshAt = null
  let inFlight = null

  const isPaused = () => pausedUntil !== null && now() < pausedUntil

  async function refreshOne(service) {
    if (isPaused()) return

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
    } catch (err) {
      if (err instanceof RateLimitError) {
        pausedUntil = !pausedUntil || err.resetAt > pausedUntil ? err.resetAt : pausedUntil
        logger.warn(`[aggregator] ${err.message}; pausing refreshes until ${pausedUntil.toISOString()}`)
      } else if (err.name !== 'AdapterError') {
        // Not an expected upstream failure — this is a bug worth a stack trace.
        logger.error(`[aggregator] unexpected error refreshing "${service.id}":`, err)
      }
      const previous = state.get(service.id)
      state.set(service.id, {
        status: previous?.status ?? 'unknown',
        pipeline: previous?.pipeline ?? null,
        noPipeline: false,
        fetchedAt: previous?.fetchedAt ?? null,
        lastAttemptAt: attemptAt,
        error: { message: err.message, at: attemptAt }
      })
    }
  }

  return {
    /**
     * Refresh every service. Concurrent calls share one in-flight refresh.
     * Resolves when done; never rejects for per-service failures.
     */
    refreshAll() {
      if (isPaused()) return Promise.resolve()
      if (inFlight) return inFlight
      inFlight = mapWithConcurrency(registry.all(), concurrency, refreshOne)
        .then(() => {
          lastRefreshAt = now().toISOString()
        })
        .finally(() => {
          inFlight = null
        })
      return inFlight
    },

    /** Current view of one service's pipeline state. */
    view(serviceId) {
      const entry = state.get(serviceId)
      if (!entry) {
        return { fetched: false, status: 'unknown', pipeline: null, noPipeline: false, fetchedAt: null, error: null, stale: false }
      }
      return {
        fetched: true,
        status: entry.status,
        pipeline: entry.pipeline,
        noPipeline: entry.noPipeline,
        fetchedAt: entry.fetchedAt,
        error: entry.error,
        // Serving old data because the latest refresh failed
        stale: Boolean(entry.error && entry.pipeline)
      }
    },

    /** Operational status for the health endpoint. */
    health: () => ({
      lastRefreshAt,
      rateLimitedUntil: isPaused() ? pausedUntil.toISOString() : null,
      upstream: adapters.stats()
    })
  }
}
