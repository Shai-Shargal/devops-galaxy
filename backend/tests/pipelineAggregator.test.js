import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { createPipelineAggregator } from '../src/services/pipelineAggregator.js'
import { createServiceRegistry } from '../src/services/serviceRegistry.js'
import { createAdapterRegistry } from '../src/adapters/adapterRegistry.js'
import { AdapterError, RateLimitError } from '../src/errors.js'
import { makeService, silentLogger } from './helpers.js'

const pipelineFor = (service, status = 'green') => ({
  serviceId: service.id,
  status,
  lastCommit: { hash: 'h', message: 'm' }
})

/** Build an aggregator around a scriptable fake adapter and a manual clock. */
function setup({ services = [makeService()], fetchPipeline, concurrency, adapterStats } = {}) {
  let nowMs = Date.parse('2026-09-04T10:00:00Z')
  const calls = []
  const adapter = {
    id: 'github',
    fetchPipeline: async (service) => {
      calls.push(service.id)
      return fetchPipeline(service, calls.length)
    },
    ...(adapterStats && { stats: adapterStats })
  }
  const logged = { warn: [], error: [] }
  const logger = {
    ...silentLogger,
    warn: (...a) => logged.warn.push(a),
    error: (...a) => logged.error.push(a)
  }
  const aggregator = createPipelineAggregator({
    registry: createServiceRegistry(services),
    adapters: createAdapterRegistry([adapter]),
    now: () => new Date(nowMs),
    logger,
    concurrency
  })
  return { aggregator, calls, logged, advance: (ms) => (nowMs += ms) }
}

describe('view before any refresh', () => {
  test('is unknown and flagged as not fetched', () => {
    const { aggregator } = setup({ fetchPipeline: async () => null })
    assert.deepEqual(aggregator.view('api'), {
      fetched: false,
      status: 'unknown',
      pipeline: null,
      noPipeline: false,
      fetchedAt: null,
      error: null,
      stale: false
    })
  })
})

describe('successful refresh', () => {
  test('stores status, pipeline and fetch time', async () => {
    const { aggregator } = setup({ fetchPipeline: async (s) => pipelineFor(s, 'red') })
    await aggregator.refreshAll()
    const view = aggregator.view('api')
    assert.equal(view.status, 'red')
    assert.equal(view.pipeline.serviceId, 'api')
    assert.equal(view.fetchedAt, '2026-09-04T10:00:00.000Z')
    assert.equal(view.error, null)
    assert.equal(view.stale, false)
    assert.equal(aggregator.health().lastRefreshAt, '2026-09-04T10:00:00.000Z')
  })

  test('a repo with no runs is unknown with noPipeline set (not an error)', async () => {
    const { aggregator } = setup({ fetchPipeline: async () => null })
    await aggregator.refreshAll()
    const view = aggregator.view('api')
    assert.equal(view.status, 'unknown')
    assert.equal(view.noPipeline, true)
    assert.equal(view.error, null)
  })

  test('refreshes every registered service', async () => {
    const services = [makeService({ id: 'a' }), makeService({ id: 'b' }), makeService({ id: 'c' })]
    const { aggregator, calls } = setup({ services, fetchPipeline: async (s) => pipelineFor(s) })
    await aggregator.refreshAll()
    assert.deepEqual([...calls].sort(), ['a', 'b', 'c'])
  })
})

describe('failed refresh', () => {
  test('with no earlier data: unknown, error recorded, not stale', async () => {
    const { aggregator } = setup({
      fetchPipeline: async () => {
        throw new AdapterError('boom')
      }
    })
    await aggregator.refreshAll()
    const view = aggregator.view('api')
    assert.equal(view.status, 'unknown')
    assert.equal(view.pipeline, null)
    assert.equal(view.error.message, 'boom')
    assert.equal(view.stale, false)
  })

  test('keeps serving the last good pipeline, flagged stale with the error', async () => {
    let fail = false
    const { aggregator, advance } = setup({
      fetchPipeline: async (s) => {
        if (fail) throw new AdapterError('upstream down')
        return pipelineFor(s, 'green')
      }
    })
    await aggregator.refreshAll()
    const goodFetchedAt = aggregator.view('api').fetchedAt

    fail = true
    advance(30_000)
    await aggregator.refreshAll()

    const view = aggregator.view('api')
    assert.equal(view.status, 'green', 'old status is kept')
    assert.equal(view.pipeline.serviceId, 'api')
    assert.equal(view.stale, true)
    assert.equal(view.error.message, 'upstream down')
    assert.equal(view.fetchedAt, goodFetchedAt, 'fetchedAt still reflects the last good fetch')
  })

  test('recovers: a later success clears the error and stale flag', async () => {
    let fail = true
    const { aggregator } = setup({
      fetchPipeline: async (s) => {
        if (fail) throw new AdapterError('down')
        return pipelineFor(s)
      }
    })
    await aggregator.refreshAll()
    fail = false
    await aggregator.refreshAll()
    const view = aggregator.view('api')
    assert.equal(view.error, null)
    assert.equal(view.stale, false)
    assert.equal(view.status, 'green')
  })

  test('one failing service does not affect the others', async () => {
    const services = [makeService({ id: 'good' }), makeService({ id: 'bad' })]
    const { aggregator } = setup({
      services,
      fetchPipeline: async (s) => {
        if (s.id === 'bad') throw new AdapterError('nope')
        return pipelineFor(s)
      }
    })
    await aggregator.refreshAll()
    assert.equal(aggregator.view('good').status, 'green')
    assert.equal(aggregator.view('bad').status, 'unknown')
  })

  test('expected adapter errors are not logged as bugs; unexpected ones are', async () => {
    const expected = setup({
      fetchPipeline: async () => {
        throw new AdapterError('upstream')
      }
    })
    await expected.aggregator.refreshAll()
    assert.equal(expected.logged.error.length, 0)

    const unexpected = setup({
      fetchPipeline: async () => {
        throw new TypeError('bug')
      }
    })
    await unexpected.aggregator.refreshAll()
    assert.equal(unexpected.logged.error.length, 1)
    assert.equal(unexpected.aggregator.view('api').error.message, 'bug')
  })
})

describe('rate limiting', () => {
  const rateLimited = (resetAt) => async () => {
    throw new RateLimitError('GitHub API rate limit reached', resetAt)
  }

  test('pauses all refreshing until the reset time, then resumes', async () => {
    const services = [makeService({ id: 'a' }), makeService({ id: 'b' })]
    let limited = true
    const { aggregator, calls, advance } = setup({
      services,
      concurrency: 1,
      fetchPipeline: (s) =>
        limited
          ? rateLimited(new Date('2026-09-04T10:10:00Z'))()
          : Promise.resolve(pipelineFor(s))
    })

    await aggregator.refreshAll()
    assert.equal(calls.length, 1, 'second service is not even tried once the limit is hit')
    assert.equal(aggregator.health().rateLimitedUntil, '2026-09-04T10:10:00.000Z')

    advance(60_000)
    await aggregator.refreshAll()
    assert.equal(calls.length, 1, 'still paused one minute later')

    limited = false
    advance(10 * 60_000)
    await aggregator.refreshAll()
    assert.equal(calls.length, 3, 'both services refreshed after the reset')
    assert.equal(aggregator.health().rateLimitedUntil, null)
    assert.equal(aggregator.view('a').status, 'green')
  })

  test('data fetched before the limit is kept and flagged stale', async () => {
    let limited = false
    const { aggregator, advance } = setup({
      fetchPipeline: (s) =>
        limited ? rateLimited(new Date('2026-09-04T11:00:00Z'))() : Promise.resolve(pipelineFor(s))
    })
    await aggregator.refreshAll()
    limited = true
    advance(30_000)
    await aggregator.refreshAll()
    const view = aggregator.view('api')
    assert.equal(view.stale, true)
    assert.match(view.error.message, /rate limit/i)
  })
})

describe('concurrency', () => {
  test('overlapping refreshAll calls share one refresh', async () => {
    let release
    const gate = new Promise((r) => (release = r))
    const { aggregator, calls } = setup({
      fetchPipeline: async (s) => {
        await gate
        return pipelineFor(s)
      }
    })
    const first = aggregator.refreshAll()
    const second = aggregator.refreshAll()
    release()
    await Promise.all([first, second])
    assert.equal(calls.length, 1)
    // ...and once finished, a new refresh does run
    await aggregator.refreshAll()
    assert.equal(calls.length, 2)
  })

  test('never has more than `concurrency` adapter calls in flight', async () => {
    const services = Array.from({ length: 8 }, (_, i) => makeService({ id: `s${i}` }))
    let inFlight = 0
    let peak = 0
    const { aggregator } = setup({
      services,
      concurrency: 3,
      fetchPipeline: async (s) => {
        inFlight++
        peak = Math.max(peak, inFlight)
        await new Promise((r) => setTimeout(r, 5))
        inFlight--
        return pipelineFor(s)
      }
    })
    await aggregator.refreshAll()
    assert.equal(peak, 3)
    assert.equal(aggregator.view('s7').status, 'green')
  })
})

describe('health', () => {
  test('reports the adapters\' upstream stats', () => {
    const { aggregator } = setup({
      fetchPipeline: async () => null,
      adapterStats: () => ({ requests: 7, notModified: 5, rateLimit: { remaining: 4990 } })
    })
    assert.deepEqual(aggregator.health().upstream, {
      github: { requests: 7, notModified: 5, rateLimit: { remaining: 4990 } }
    })
  })

  test('upstream is empty when the adapters report no stats', () => {
    const { aggregator } = setup({ fetchPipeline: async () => null })
    assert.deepEqual(aggregator.health().upstream, {})
  })
})
