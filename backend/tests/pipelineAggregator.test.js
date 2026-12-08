import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { createPipelineAggregator } from '../src/services/pipelineAggregator.js'
import { createServiceRegistry } from '../src/services/serviceRegistry.js'
import { createAdapterRegistry } from '../src/adapters/adapterRegistry.js'
import { AdapterError, AuthError, RateLimitError } from '../src/errors.js'
import { makeService, silentLogger } from './helpers.js'

const pipelineFor = (service, status = 'green') => ({
  serviceId: service.id,
  status,
  lastCommit: { hash: 'h', message: 'm' }
})

/** Build an aggregator around a scriptable fake adapter and a manual clock. */
function setup({ services = [makeService()], fetchPipeline, concurrency, adapterStats, authRetryMs, refreshIntervalMs } = {}) {
  let nowMs = Date.parse('2026-09-04T10:00:00Z')
  const calls = []
  const adapter = {
    id: 'github',
    label: 'GitHub',
    fetchPipeline: async (service) => {
      calls.push(service.id)
      return fetchPipeline(service, calls.length)
    },
    ...(adapterStats && { stats: adapterStats })
  }
  const logged = { warn: [], error: [], info: [] }
  const logger = {
    ...silentLogger,
    warn: (...a) => logged.warn.push(a),
    error: (...a) => logged.error.push(a),
    info: (...a) => logged.info.push(a)
  }
  const aggregator = createPipelineAggregator({
    registry: createServiceRegistry(services),
    adapters: createAdapterRegistry([adapter]),
    now: () => new Date(nowMs),
    logger,
    concurrency,
    ...(authRetryMs !== undefined && { authRetryMs }),
    ...(refreshIntervalMs !== undefined && { refreshIntervalMs })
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
      stale: false,
      unknownReason: 'not_fetched'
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

describe('rate limiting: nothing is left silent or broken', () => {
  const limitAt = (resetAt) => async () => {
    throw new RateLimitError('GitHub API rate limit reached', resetAt)
  }

  test('a rate limit with an unusable reset time still pauses (60 s), instead of breaking the refresh', async () => {
    for (const resetAt of [new Date(Number.NaN), undefined, null, 'soon', new Date('2026-09-04T09:00:00Z')]) {
      const { aggregator } = setup({ fetchPipeline: limitAt(resetAt) })
      await assert.doesNotReject(aggregator.refreshAll(), String(resetAt))
      assert.equal(aggregator.health().rateLimitedUntil, '2026-09-04T10:01:00.000Z', String(resetAt))
      assert.match(aggregator.view('api').error.message, /rate limit/i, 'the failure is recorded for the service')
    }
  })

  test('a reset time absurdly far away is capped at two hours', async () => {
    const { aggregator } = setup({ fetchPipeline: limitAt(new Date('2099-01-01T00:00:00Z')) })
    await aggregator.refreshAll()
    assert.equal(aggregator.health().rateLimitedUntil, '2026-09-04T12:00:00.000Z')
  })

  test('services the pause kept from being tried say so, instead of looking untouched', async () => {
    const services = ['a', 'b', 'c'].map((id) => makeService({ id }))
    const { aggregator } = setup({
      services,
      concurrency: 1,
      fetchPipeline: limitAt(new Date('2026-09-04T10:10:00Z'))
    })
    await aggregator.refreshAll()
    for (const id of ['b', 'c']) {
      const view = aggregator.view(id)
      assert.equal(view.fetched, true, `${id} has an entry`)
      assert.equal(view.status, 'unknown')
      assert.match(view.error.message, /paused/i, id)
      assert.match(view.error.message, /rate limit/i, id)
      assert.match(view.error.message, /10:10:00/, `${id} says when it resumes`)
    }
  })

  test('while paused, every service that has data is flagged stale with the reason; nothing is refetched', async () => {
    const services = ['a', 'b'].map((id) => makeService({ id }))
    let limited = false
    const { aggregator, calls, advance } = setup({
      services,
      fetchPipeline: (s) => (limited ? limitAt(new Date('2026-09-04T10:10:00Z'))() : Promise.resolve(pipelineFor(s)))
    })
    await aggregator.refreshAll()
    limited = true
    advance(30_000)
    await aggregator.refreshAll() // hits the limit
    const callsAtLimit = calls.length
    advance(30_000)
    await aggregator.refreshAll() // paused: returns at once
    assert.equal(calls.length, callsAtLimit, 'no request while paused')
    for (const id of ['a', 'b']) {
      const view = aggregator.view(id)
      assert.equal(view.status, 'green', 'the last known colour is kept')
      assert.equal(view.stale, true, id)
      assert.match(view.error.message, /rate limit/i, id)
    }
  })

  test('a pause that begins before a service was ever tried marks it too, when refreshAll returns early', async () => {
    const services = ['a', 'b'].map((id) => makeService({ id }))
    const { aggregator, advance } = setup({
      services,
      concurrency: 1,
      fetchPipeline: limitAt(new Date('2026-09-04T10:10:00Z'))
    })
    await aggregator.refreshAll()
    advance(60_000)
    await aggregator.refreshAll()
    assert.match(aggregator.view('b').error.message, /paused/i)
  })

  test('everything recovers by itself once the pause is over', async () => {
    const services = ['a', 'b'].map((id) => makeService({ id }))
    let limited = true
    const { aggregator, advance } = setup({
      services,
      concurrency: 1,
      fetchPipeline: (s) => (limited ? limitAt(new Date('2026-09-04T10:10:00Z'))() : Promise.resolve(pipelineFor(s)))
    })
    await aggregator.refreshAll()
    limited = false
    advance(11 * 60_000)
    await aggregator.refreshAll()
    for (const id of ['a', 'b']) {
      assert.equal(aggregator.view(id).error, null, id)
      assert.equal(aggregator.view(id).stale, false, id)
      assert.equal(aggregator.view(id).status, 'green', id)
    }
  })
})

describe('a rejected token (401)', () => {
  const rejected = () => Promise.reject(new AuthError('GitHub rejected the token (401). Check GITHUB_TOKEN.'))
  const three = ['a', 'b', 'c'].map((id) => makeService({ id }))

  test('is one global condition: nothing else is tried, and every service says why', async () => {
    const { aggregator, calls } = setup({ services: three, concurrency: 1, fetchPipeline: rejected })
    await aggregator.refreshAll()
    assert.equal(calls.length, 1, 'the other services are not tried with a token already known to be bad')
    for (const id of ['a', 'b', 'c']) {
      const view = aggregator.view(id)
      assert.match(view.error.message, /token/i, id)
      assert.equal(view.fetched, true, id)
    }
    assert.match(aggregator.view('b').error.message, /retry|resumes/i, 'a skipped service says when it will be tried again')
  })

  test('is not retried every cycle: it backs off for five minutes', async () => {
    const { aggregator, calls, advance } = setup({ services: three, fetchPipeline: rejected })
    await aggregator.refreshAll()
    const first = calls.length
    for (let i = 0; i < 9; i++) {
      advance(30_000)
      await aggregator.refreshAll()
    }
    assert.equal(calls.length, first, 'nine cycles (4.5 minutes) later: no requests')
    advance(30_000 + 1)
    await aggregator.refreshAll()
    assert.ok(calls.length > first, 'after five minutes it tries again')
  })

  test('the backoff length is configurable', async () => {
    const { aggregator, calls, advance } = setup({ fetchPipeline: rejected, authRetryMs: 10_000 })
    await aggregator.refreshAll()
    advance(9_000)
    await aggregator.refreshAll()
    assert.equal(calls.length, 1)
    advance(2_000)
    await aggregator.refreshAll()
    assert.equal(calls.length, 2)
  })

  test('is reported by health, with when it started and when it will be retried', async () => {
    const { aggregator } = setup({ fetchPipeline: rejected })
    assert.deepEqual(aggregator.health().auth, { rejected: false })
    await aggregator.refreshAll()
    const { auth, rateLimitedUntil } = aggregator.health()
    assert.equal(auth.rejected, true)
    assert.equal(auth.since, '2026-09-04T10:00:00.000Z')
    assert.equal(auth.retryAt, '2026-09-04T10:05:00.000Z')
    assert.match(auth.message, /token/i)
    assert.equal(rateLimitedUntil, null, 'it is not a rate limit')
  })

  test('data fetched while the token was still good is kept, flagged stale with the reason', async () => {
    let bad = false
    const { aggregator, advance } = setup({ fetchPipeline: (s) => (bad ? rejected() : Promise.resolve(pipelineFor(s))) })
    await aggregator.refreshAll()
    bad = true
    advance(30_000)
    await aggregator.refreshAll()
    const view = aggregator.view('api')
    assert.equal(view.status, 'green')
    assert.equal(view.stale, true)
    assert.match(view.error.message, /token/i)
  })

  test('the first rejection is logged once, loudly; the backoff does not repeat it every cycle', async () => {
    const { aggregator, logged, advance } = setup({ services: three, fetchPipeline: rejected })
    await aggregator.refreshAll()
    for (let i = 0; i < 12; i++) {
      advance(30_000)
      await aggregator.refreshAll()
    }
    assert.equal(logged.error.length, 1, 'one error line for the whole episode, though it was retried once')
    assert.match(String(logged.error[0][0]), /token/i)
    assert.match(String(logged.error[0][0]), /GITHUB_TOKEN/)
  })

  test('recovers on its own: the first success clears the condition, and says so', async () => {
    let bad = true
    const { aggregator, logged, advance } = setup({
      services: three,
      fetchPipeline: (s) => (bad ? rejected() : Promise.resolve(pipelineFor(s)))
    })
    await aggregator.refreshAll()
    bad = false
    advance(5 * 60_000 + 1)
    await aggregator.refreshAll()
    assert.deepEqual(aggregator.health().auth, { rejected: false })
    for (const id of ['a', 'b', 'c']) {
      assert.equal(aggregator.view(id).error, null, id)
      assert.equal(aggregator.view(id).status, 'green', id)
    }
    assert.ok(logged.info.some(([m]) => /token.*(accepted|valid|working)/i.test(String(m))), 'recovery is logged')
  })

  test('still rejected after the retry: backs off again, with no second error line', async () => {
    const { aggregator, calls, logged, advance } = setup({ fetchPipeline: rejected })
    await aggregator.refreshAll()
    advance(5 * 60_000 + 1)
    await aggregator.refreshAll()
    assert.equal(calls.length, 2)
    assert.equal(aggregator.health().auth.retryAt, '2026-09-04T10:10:00.001Z')
    assert.equal(aggregator.health().auth.since, '2026-09-04T10:00:00.000Z', 'it has been rejected since the first time')
    assert.equal(logged.error.length, 1)
  })

  test('an ordinary upstream error is NOT a token problem and pauses nothing', async () => {
    const { aggregator, calls } = setup({
      services: three,
      concurrency: 1,
      fetchPipeline: () => Promise.reject(new AdapterError('GitHub API responded with 500'))
    })
    await aggregator.refreshAll()
    assert.equal(calls.length, 3, 'every service is still tried')
    assert.deepEqual(aggregator.health().auth, { rejected: false })
  })
})

describe('health: starting, ok, degraded, down', () => {
  const fail500 = () => Promise.reject(new AdapterError('GitHub API responded with 500'))
  const two = ['a', 'b'].map((id) => makeService({ id }))

  test('starting before the first refresh has finished', () => {
    const { aggregator } = setup({ services: two, fetchPipeline: (s) => pipelineFor(s) })
    const h = aggregator.health()
    assert.equal(h.status, 'starting')
    assert.equal(h.lastRefreshAt, null)
    assert.equal(h.lastSuccessAt, null)
    assert.deepEqual(h.auth, { rejected: false })
  })

  test('ok once everything has been fetched', async () => {
    const { aggregator } = setup({ services: two, fetchPipeline: (s) => pipelineFor(s) })
    await aggregator.refreshAll()
    const h = aggregator.health()
    assert.equal(h.status, 'ok')
    assert.deepEqual(h.counts, { total: 2, fresh: 2, stale: 0, failing: 0, pending: 0 })
    assert.equal(h.lastSuccessAt, '2026-09-04T10:00:00.000Z')
    assert.deepEqual(h.reasons, [])
  })

  test('degraded when one service fails and the other is fine; down when all do', async () => {
    const some = setup({ services: two, fetchPipeline: (s) => (s.id === 'a' ? fail500() : pipelineFor(s)) })
    await some.aggregator.refreshAll()
    assert.equal(some.aggregator.health().status, 'degraded')
    assert.match(some.aggregator.health().reasons.join(' '), /1 of 2 services cannot be fetched/)

    const all = setup({ services: two, fetchPipeline: fail500 })
    await all.aggregator.refreshAll()
    assert.equal(all.aggregator.health().status, 'down')
  })

  test('lastSuccessAt only moves when a fetch succeeds, lastRefreshAt whenever a refresh finishes', async () => {
    let ok = true
    const { aggregator, advance } = setup({ fetchPipeline: (s) => (ok ? pipelineFor(s) : fail500()) })
    await aggregator.refreshAll()
    ok = false
    advance(60_000)
    await aggregator.refreshAll()
    const h = aggregator.health()
    assert.equal(h.lastSuccessAt, '2026-09-04T10:00:00.000Z')
    assert.equal(h.lastRefreshAt, '2026-09-04T10:01:00.000Z')
  })

  test('data that is simply no longer refreshed (e.g. the scheduler died) becomes stale, then down, with no error at all', async () => {
    const { aggregator, advance } = setup({ services: two, refreshIntervalMs: 30_000, fetchPipeline: (s) => pipelineFor(s) })
    await aggregator.refreshAll()
    advance(70_000)
    assert.equal(aggregator.health().status, 'ok', '70 s is within 2 x 30 s + 10 s')
    advance(1_000)
    const h = aggregator.health()
    assert.equal(h.status, 'down')
    assert.equal(h.counts.stale, 2)
    assert.match(h.reasons.join(' '), /old data/)
  })

  test('without a configured interval, age alone is never held against the data', async () => {
    const { aggregator, advance } = setup({ fetchPipeline: (s) => pipelineFor(s) })
    await aggregator.refreshAll()
    advance(24 * 3_600_000)
    assert.equal(aggregator.health().status, 'ok')
  })

  test('a rejected token is down at once, with the cause first', async () => {
    const { aggregator } = setup({
      services: two,
      fetchPipeline: () => Promise.reject(new AuthError('GitHub rejected the token (401). Check GITHUB_TOKEN.'))
    })
    await aggregator.refreshAll()
    const h = aggregator.health()
    assert.equal(h.status, 'down')
    assert.match(h.reasons[0], /GITHUB_TOKEN/)
  })

  test('a rate limit with current data is degraded and says when it ends', async () => {
    let limited = false
    const { aggregator, advance } = setup({
      services: two,
      refreshIntervalMs: 30_000,
      fetchPipeline: (s) =>
        limited && s.id === 'b'
          ? Promise.reject(new RateLimitError('GitHub API rate limit reached', new Date('2026-09-04T10:10:00Z')))
          : Promise.resolve(pipelineFor(s))
    })
    await aggregator.refreshAll()
    limited = true
    advance(30_000)
    await aggregator.refreshAll()
    const h = aggregator.health()
    assert.equal(h.status, 'degraded')
    assert.match(h.reasons.join(' '), /rate limit.*10:10:00/i)
    assert.equal(h.rateLimitedUntil, '2026-09-04T10:10:00.000Z')
  })

  test('still reports the upstream stats', async () => {
    const { aggregator } = setup({ adapterStats: () => ({ requests: 7 }), fetchPipeline: (s) => pipelineFor(s) })
    assert.deepEqual(aggregator.health().upstream, { github: { requests: 7 } })
  })
})

describe('operator logs: one line per change, never per cycle', () => {
  const failWith = (message) => () => Promise.reject(new AdapterError(message))
  const messages = (lines) => lines.map(([m]) => String(m))

  test('a service that starts failing is named once, however many cycles it keeps failing', async () => {
    const { aggregator, logged, advance } = setup({
      services: [makeService({ id: 'api' }), makeService({ id: 'web' })],
      fetchPipeline: (s) => (s.id === 'api' ? failWith('GitHub API responded with 500')() : pipelineFor(s))
    })
    for (let i = 0; i < 6; i++) {
      await aggregator.refreshAll()
      advance(30_000)
    }
    const lines = messages(logged.warn).filter((m) => m.includes('"api"'))
    assert.equal(lines.length, 1, lines.join(' | '))
    assert.match(lines[0], /500/)
    assert.ok(!messages(logged.warn).some((m) => m.includes('"web"')), 'healthy services are not mentioned')
  })

  test('a change of reason is a new line (404 is a different problem from a timeout)', async () => {
    let message = 'Repository or workflow not found (404)'
    const { aggregator, logged } = setup({ fetchPipeline: () => failWith(message)() })
    await aggregator.refreshAll()
    message = 'GitHub request failed: timed out after 10000ms'
    await aggregator.refreshAll()
    await aggregator.refreshAll()
    const lines = messages(logged.warn).filter((m) => m.includes('"api"'))
    assert.equal(lines.length, 2)
    assert.match(lines[0], /404/)
    assert.match(lines[1], /timed out/)
  })

  test('recovery is logged once, naming the service', async () => {
    let bad = true
    const { aggregator, logged } = setup({ fetchPipeline: (s) => (bad ? failWith('boom')() : pipelineFor(s)) })
    await aggregator.refreshAll()
    bad = false
    await aggregator.refreshAll()
    await aggregator.refreshAll()
    const lines = messages(logged.info).filter((m) => m.includes('"api"') && /recover/i.test(m))
    assert.equal(lines.length, 1)
  })

  test('a service that never failed logs nothing', async () => {
    const { aggregator, logged } = setup({ fetchPipeline: (s) => pipelineFor(s) })
    for (let i = 0; i < 3; i++) await aggregator.refreshAll()
    assert.equal(logged.warn.length + logged.error.length, 0)
    assert.ok(!messages(logged.info).some((m) => /recover/i.test(m)))
  })

  test('a rate limit is logged when it starts and when it ends, not every paused cycle', async () => {
    let limited = true
    const { aggregator, logged, advance } = setup({
      fetchPipeline: (s) =>
        limited
          ? Promise.reject(new RateLimitError('GitHub API rate limit reached', new Date('2026-09-04T10:10:00Z')))
          : Promise.resolve(pipelineFor(s))
    })
    await aggregator.refreshAll()
    for (let i = 0; i < 5; i++) {
      advance(30_000)
      await aggregator.refreshAll()
    }
    assert.equal(messages(logged.warn).filter((m) => /pausing/i.test(m)).length, 1)
    limited = false
    advance(10 * 60_000)
    await aggregator.refreshAll()
    await aggregator.refreshAll()
    assert.equal(messages(logged.info).filter((m) => /resumed/i.test(m)).length, 1)
  })

  test('the overall status is logged when it changes, with the reasons, and not otherwise', async () => {
    let bad = false
    const { aggregator, logged, advance } = setup({
      services: ['a', 'b'].map((id) => makeService({ id })),
      fetchPipeline: (s) => (bad && s.id === 'a' ? failWith('boom')() : pipelineFor(s))
    })
    const statusLines = () =>
      [...logged.info, ...logged.warn, ...logged.error].map(([m]) => String(m)).filter((m) => m.startsWith('[health]'))

    await aggregator.refreshAll()
    assert.equal(statusLines().length, 0, 'starting -> ok is not news')
    bad = true
    for (let i = 0; i < 3; i++) {
      advance(30_000)
      await aggregator.refreshAll()
    }
    assert.equal(statusLines().length, 1, statusLines().join(' | '))
    assert.match(logged.warn.at(-1)[0], /^\[health\] ok -> degraded/, 'trouble is a warning')
    assert.match(logged.warn.at(-1)[0], /1 of 2 services show old data/, 'it had good data first, so it is stale, not failing')
    bad = false
    advance(30_000)
    await aggregator.refreshAll()
    assert.equal(statusLines().length, 2)
    assert.match(logged.info.at(-1)[0], /^\[health\] degraded -> ok/, 'recovery is info')
  })

  test('starting straight into trouble is reported as the first status (the first refresh failed)', async () => {
    const { aggregator, logged } = setup({ fetchPipeline: failWith('GitHub API responded with 500') })
    await aggregator.refreshAll()
    const lines = [...logged.warn, ...logged.error].map(([m]) => String(m)).filter((m) => m.startsWith('[health]'))
    assert.equal(lines.length, 1)
    assert.match(lines[0], /starting -> down/)
  })

  test('unexpected errors are still logged as bugs, with the error object (stack)', async () => {
    const { aggregator, logged } = setup({ fetchPipeline: () => Promise.reject(new TypeError('bug')) })
    await aggregator.refreshAll()
    assert.equal(logged.error.length, 1)
    assert.ok(logged.error[0].some((a) => a instanceof TypeError))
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

describe('why a service is unknown (unknownReason)', () => {
  test('not_fetched before the first refresh', () => {
    const { aggregator } = setup({ fetchPipeline: async () => pipelineFor(makeService()) })
    assert.equal(aggregator.view('api').unknownReason, 'not_fetched')
  })

  test('no_runs when the repository has no usable runs', async () => {
    const { aggregator } = setup({ fetchPipeline: async () => null })
    await aggregator.refreshAll()
    assert.equal(aggregator.view('api').status, 'unknown')
    assert.equal(aggregator.view('api').unknownReason, 'no_runs')
  })

  test('error when the upstream call failed and there is nothing earlier to show', async () => {
    const { aggregator } = setup({
      fetchPipeline: async () => {
        throw new AdapterError('GitHub returned 404 for acme/api')
      }
    })
    await aggregator.refreshAll()
    assert.equal(aggregator.view('api').unknownReason, 'error')
  })

  test('none once there is a status to show, even when it is stale', async () => {
    let fail = false
    const { aggregator } = setup({
      fetchPipeline: async (service) => {
        if (fail) throw new AdapterError('boom')
        return pipelineFor(service)
      }
    })
    await aggregator.refreshAll()
    assert.equal(aggregator.view('api').unknownReason, null)
    fail = true
    await aggregator.refreshAll()
    assert.equal(aggregator.view('api').stale, true)
    assert.equal(aggregator.view('api').unknownReason, null)
  })

  test('a service held back by a pause before it was ever fetched is error, with the pause as its message', async () => {
    const { aggregator } = setup({
      services: [makeService({ id: 'a' }), makeService({ id: 'b' })],
      concurrency: 1,
      fetchPipeline: async () => {
        throw new RateLimitError('GitHub rate limit reached', new Date('2026-09-04T11:00:00Z'))
      }
    })
    await aggregator.refreshAll()
    assert.equal(aggregator.view('b').unknownReason, 'error')
    assert.match(aggregator.view('b').error.message, /paused/i)
  })
})

describe('warmingUp', () => {
  test('with no services at all there is nothing to wait for after the first refresh', async () => {
    const { aggregator } = setup({ services: [], fetchPipeline: async () => null })
    assert.equal(aggregator.warmingUp(), true)
    await aggregator.refreshAll()
    assert.equal(aggregator.warmingUp(), false)
    assert.equal(aggregator.health().status, 'ok')
  })

  test('is true until the first refresh has finished, then false', async () => {
    const { aggregator } = setup({ fetchPipeline: async (service) => pipelineFor(service) })
    assert.equal(aggregator.warmingUp(), true)
    await aggregator.refreshAll()
    assert.equal(aggregator.warmingUp(), false)
  })

  test('a first refresh in which everything failed is still the end of warming up: the failures are the answer', async () => {
    const { aggregator } = setup({
      fetchPipeline: async () => {
        throw new AdapterError('down')
      }
    })
    await aggregator.refreshAll()
    assert.equal(aggregator.warmingUp(), false)
  })

  test('agrees with the health status "starting"', async () => {
    const { aggregator } = setup({ fetchPipeline: async (service) => pipelineFor(service) })
    assert.equal(aggregator.health().status === 'starting', aggregator.warmingUp())
    await aggregator.refreshAll()
    assert.equal(aggregator.health().status === 'starting', aggregator.warmingUp())
  })
})

// Two CI systems at once. A pause or a rejected token belongs to ONE system: it must never stop, or be
// blamed on, another. (The aggregator used to keep one pause for the whole process.)
describe('two systems at once: a pause or a rejected token is per adapter', () => {
  const gh = (id) => makeService({ id, dataSource: 'github' })
  const gl = (id) => makeService({ id, dataSource: 'gitlab', dataSourceId: 'acme/' + id })
  const services = [gh('gh1'), gh('gh2'), gl('gl1'), gl('gl2')]
  const reset = new Date('2026-09-04T10:10:00Z')

  /** `behaviour[adapterId]` decides each fetch; every call is recorded per adapter. */
  function setupTwo({ behaviour, authRetryMs, refreshIntervalMs, list = services, concurrency = 1 } = {}) {
    let nowMs = Date.parse('2026-09-04T10:00:00Z')
    const calls = { github: [], gitlab: [] }
    const adapter = (id, label) => ({
      id,
      label,
      fetchPipeline: async (service) => {
        calls[id].push(service.id)
        return behaviour[id](service)
      }
    })
    const logged = { warn: [], error: [], info: [] }
    const logger = {
      ...silentLogger,
      warn: (...a) => logged.warn.push(a.join(' ')),
      error: (...a) => logged.error.push(a.join(' ')),
      info: (...a) => logged.info.push(a.join(' '))
    }
    const aggregator = createPipelineAggregator({
      registry: createServiceRegistry(list),
      adapters: createAdapterRegistry([adapter('github', 'GitHub'), adapter('gitlab', 'GitLab')]),
      now: () => new Date(nowMs),
      logger,
      concurrency,
      ...(authRetryMs !== undefined && { authRetryMs }),
      ...(refreshIntervalMs !== undefined && { refreshIntervalMs })
    })
    return { aggregator, calls, logged, advance: (ms) => (nowMs += ms) }
  }

  const ok = (service) => Promise.resolve(pipelineFor(service))
  const limited = () => Promise.reject(new RateLimitError('GitHub API rate limit reached', reset))
  const rejected = (system) => () =>
    Promise.reject(new AuthError(`${system} rejected the token (401). Check the ${system.toUpperCase()}_TOKEN setting.`))

  test('a rate limit on one system does not stop the other from refreshing', async () => {
    const { aggregator, calls, advance } = setupTwo({ behaviour: { github: limited, gitlab: ok } })
    await aggregator.refreshAll()
    assert.deepEqual(calls.gitlab, ['gl1', 'gl2'], 'GitLab is refreshed in the very cycle GitHub is limited')
    assert.equal(calls.github.length, 1, 'GitHub stops at the first 429')
    assert.equal(aggregator.view('gl1').status, 'green')
    assert.equal(aggregator.view('gl1').error, null, 'and nothing says GitLab was held back')

    advance(30_000)
    await aggregator.refreshAll()
    assert.equal(calls.github.length, 1, 'GitHub stays paused')
    assert.equal(calls.gitlab.length, 4, 'GitLab keeps being refreshed every cycle during GitHub\'s pause')
  })

  test('the services a pause holds back are the pausing system\'s own, and say which system and why', async () => {
    const { aggregator } = setupTwo({ behaviour: { github: limited, gitlab: ok } })
    await aggregator.refreshAll()
    assert.match(aggregator.view('gh2').error.message, /GitHub rate limit reached.*resumes at 2026-09-04T10:10:00/)
    assert.equal(aggregator.view('gl2').error, null)
  })

  test('health reports each system\'s pause on its own, and the top-level field is "any system"', async () => {
    const { aggregator } = setupTwo({ behaviour: { github: limited, gitlab: ok } })
    await aggregator.refreshAll()
    const h = aggregator.health()
    assert.equal(h.adapters.github.rateLimitedUntil, '2026-09-04T10:10:00.000Z')
    assert.equal(h.adapters.gitlab.rateLimitedUntil, null)
    assert.equal(h.rateLimitedUntil, '2026-09-04T10:10:00.000Z')
    assert.equal(h.status, 'degraded')
    assert.match(h.reasons.join(' '), /GitHub rate limit reached/)
    assert.doesNotMatch(h.reasons.join(' '), /GitLab/)
  })

  test('with two systems limited, the top-level "resumes at" is the later one (when everything is back), each keeps its own', async () => {
    const until = { github: new Date('2026-09-04T10:10:00Z'), gitlab: new Date('2026-09-04T10:30:00Z') }
    const limitUntil = (id) => () => Promise.reject(new RateLimitError('limit', until[id]))
    const { aggregator } = setupTwo({ behaviour: { github: limitUntil('github'), gitlab: limitUntil('gitlab') } })
    await aggregator.refreshAll()
    const h = aggregator.health()
    assert.equal(h.rateLimitedUntil, '2026-09-04T10:30:00.000Z')
    assert.equal(h.adapters.github.rateLimitedUntil, '2026-09-04T10:10:00.000Z')
    assert.equal(h.adapters.gitlab.rateLimitedUntil, '2026-09-04T10:30:00.000Z')
    assert.match(aggregator.view('gh2').error.message, /GitHub rate limit reached.*10:10:00/, 'held GitHub service: GitHub\'s pause')
    assert.match(aggregator.view('gl2').error.message, /GitLab rate limit reached.*10:30:00/, 'held GitLab service: GitLab\'s pause')
  })

  test('a cycle in which every system is held back does not move "last refresh"; one in which some is refreshed does', async () => {
    const { aggregator, advance } = setupTwo({ behaviour: { github: limited, gitlab: limited } })
    await aggregator.refreshAll()
    const first = aggregator.health().lastRefreshAt
    advance(30_000)
    await aggregator.refreshAll()
    assert.equal(aggregator.health().lastRefreshAt, first, 'both held: nothing was refreshed')

    const { aggregator: mixed, advance: advanceMixed } = setupTwo({ behaviour: { github: limited, gitlab: ok } })
    await mixed.refreshAll()
    const before = mixed.health().lastRefreshAt
    advanceMixed(30_000)
    await mixed.refreshAll()
    assert.notEqual(mixed.health().lastRefreshAt, before, 'GitLab was refreshed')
  })

  test('a pause ends for its own system, and says which one', async () => {
    let githubLimited = true
    const { aggregator, logged, advance } = setupTwo({
      behaviour: { github: (s) => (githubLimited ? limited() : ok(s)), gitlab: ok }
    })
    await aggregator.refreshAll()
    githubLimited = false
    advance(11 * 60_000)
    await aggregator.refreshAll()
    assert.equal(aggregator.view('gh1').status, 'green')
    assert.equal(aggregator.health().adapters.github.rateLimitedUntil, null)
    const lines = logged.info.filter((l) => /rate limit window is over/.test(l))
    assert.equal(lines.length, 1)
    assert.match(lines[0], /GitHub/)
    assert.doesNotMatch(lines[0], /GitLab/)
  })

  test('a rejected token on one system does not mark the other, and the name in the words is the right one', async () => {
    const { aggregator, logged } = setupTwo({ behaviour: { github: ok, gitlab: rejected('GitLab') } })
    await aggregator.refreshAll()
    assert.equal(aggregator.view('gh1').status, 'green')
    assert.equal(aggregator.view('gh1').error, null)
    assert.match(aggregator.view('gl1').error.message, /GitLab rejected the token/)
    assert.doesNotMatch(aggregator.view('gl1').error.message, /GitHub/)
    const h = aggregator.health()
    assert.equal(h.adapters.gitlab.auth.rejected, true)
    assert.deepEqual(h.adapters.github.auth, { rejected: false })
    assert.equal(h.auth.rejected, true, 'the top-level field says "some system\'s token is rejected"')
    assert.equal(h.auth.adapter, 'gitlab', '...and which one')
    assert.equal(logged.error.length, 1)
    assert.match(logged.error[0], /GitLab/)
  })

  test('a rejected token on one system, while the other is fresh, is degraded (not down), with the cause named', async () => {
    const { aggregator } = setupTwo({ behaviour: { github: ok, gitlab: rejected('GitLab') } })
    await aggregator.refreshAll()
    const h = aggregator.health()
    assert.equal(h.status, 'degraded')
    assert.match(h.reasons[0], /GitLab rejected the token/)
  })

  test('it is down when every system in use has its token rejected', async () => {
    const { aggregator } = setupTwo({ behaviour: { github: rejected('GitHub'), gitlab: rejected('GitLab') } })
    await aggregator.refreshAll()
    assert.equal(aggregator.health().status, 'down')
  })

  test('the other system keeps its refresh cycle while one is backing off a rejected token', async () => {
    const { aggregator, calls, advance } = setupTwo({
      behaviour: { github: ok, gitlab: rejected('GitLab') },
      authRetryMs: 5 * 60_000
    })
    await aggregator.refreshAll()
    advance(30_000)
    await aggregator.refreshAll()
    advance(30_000)
    await aggregator.refreshAll()
    assert.equal(calls.github.length, 6, 'GitHub: both services, three cycles')
    assert.equal(calls.gitlab.length, 1, 'GitLab: tried once, then backing off')
    advance(5 * 60_000)
    await aggregator.refreshAll()
    assert.equal(calls.gitlab.length, 2, 'and tried again after the back-off')
  })

  test('one system working again does not clear the other\'s rejected token', async () => {
    let gitlabGood = false
    const { aggregator, logged, advance } = setupTwo({
      behaviour: { github: rejected('GitHub'), gitlab: (s) => (gitlabGood ? ok(s) : rejected('GitLab')()) },
      authRetryMs: 60_000
    })
    await aggregator.refreshAll()
    assert.equal(aggregator.health().adapters.gitlab.auth.rejected, true)
    gitlabGood = true
    advance(61_000)
    await aggregator.refreshAll()
    const h = aggregator.health()
    assert.equal(h.adapters.gitlab.auth.rejected, false, 'GitLab recovered')
    assert.equal(h.adapters.github.auth.rejected, true, 'GitLab\'s success must not clear GitHub\'s problem')
    assert.equal(logged.info.filter((l) => /accepted again/.test(l)).length, 1)
    assert.match(logged.info.find((l) => /accepted again/.test(l)), /GitLab/)
  })

  test('a recovered token is announced once, for its own system', async () => {
    let githubGood = false
    const { aggregator, logged, advance } = setupTwo({
      behaviour: { github: (s) => (githubGood ? ok(s) : rejected('GitHub')()), gitlab: ok },
      authRetryMs: 60_000
    })
    await aggregator.refreshAll()
    githubGood = true
    advance(61_000)
    await aggregator.refreshAll()
    const lines = logged.info.filter((l) => /accepted again/.test(l))
    assert.equal(lines.length, 1)
    assert.match(lines[0], /GitHub token accepted again/)
    assert.equal(aggregator.health().adapters.github.auth.rejected, false)
    assert.equal(aggregator.health().auth.rejected, false)
  })

  test('two failing systems still log a handful of lines over many cycles, not one per cycle', async () => {
    // GitLab keeps answering "limited", each time with a reset ten minutes ahead (as a real API does)
    let clock = () => 0
    const limitedAhead = () =>
      Promise.reject(new RateLimitError('GitLab API rate limit reached', new Date(clock() + 10 * 60_000)))
    const { aggregator, logged, advance } = setupTwo({
      behaviour: { github: rejected('GitHub'), gitlab: limitedAhead },
      refreshIntervalMs: 30_000
    })
    let elapsed = Date.parse('2026-09-04T10:00:00Z')
    clock = () => elapsed
    for (let i = 0; i < 40; i += 1) {
      await aggregator.refreshAll()
      advance(30_000)
      elapsed += 30_000
    }
    const total = logged.error.length + logged.warn.length
    assert.ok(total <= 6, `expected a handful of lines, got ${total}: ${[...logged.error, ...logged.warn].join(' | ')}`)
    assert.equal(logged.error.length, 1, 'the rejected token is said once')
  })

  // A CI system that hangs must cost only itself. The hung system is listed FIRST, so a shared queue starves
  // the other one.
  describe('a hang on one system does not delay the other', () => {
    const hungFirst = [gl('gl1'), gl('gl2'), gh('gh1'), gh('gh2')]
    /** Let everything that can run without the hung system run. */
    const settle = () => new Promise((resolve) => setImmediate(resolve))

    /** GitLab answers at once until `hang()`; from then on its requests wait for `release()`. */
    function hangableGitlab() {
      let held = null
      return {
        behaviour: (service) => (held ? held.promise.then(() => pipelineFor(service)) : ok(service)),
        hang() {
          let release
          const promise = new Promise((resolve) => (release = resolve))
          held = { promise, release }
        },
        release() {
          held.release()
          held = null
        }
      }
    }

    function setupHang({ github = ok, hangNow = true, list = hungFirst, ...options } = {}) {
      const lab = hangableGitlab()
      if (hangNow) lab.hang()
      return { lab, ...setupTwo({ list, behaviour: { github, gitlab: lab.behaviour }, ...options }) }
    }

    test('the other system is refreshed at once, and again on the next cycle', async () => {
      const { aggregator, calls, lab } = setupHang()
      const first = aggregator.refreshAll()
      await settle()
      assert.deepEqual(calls.github, ['gh1', 'gh2'], 'first cycle')
      assert.equal(aggregator.view('gh1').status, 'green')

      const second = aggregator.refreshAll()
      await settle()
      assert.deepEqual(calls.github, ['gh1', 'gh2', 'gh1', 'gh2'], 'next cycle, with GitLab still hanging')
      assert.deepEqual(calls.gitlab, ['gl1'], 'the hung system is not asked again while its refresh is running')

      lab.release()
      await Promise.all([first, second])
      assert.deepEqual(calls.gitlab, ['gl1', 'gl2'], 'one refresh of GitLab, shared by both cycles')
    })

    test('refreshAll resolves only when every system has finished', async () => {
      const { aggregator, lab } = setupHang()
      let done = false
      const first = aggregator.refreshAll().then(() => (done = true))
      await settle()
      assert.equal(done, false)
      lab.release()
      await first
      assert.equal(done, true)
      assert.equal(aggregator.view('gl2').status, 'green')
    })

    test('`concurrency` is a limit per system', async () => {
      const running = { github: 0, gitlab: 0 }
      const peak = { github: 0, gitlab: 0, total: 0 }
      const slow = (id) => async (service) => {
        peak[id] = Math.max(peak[id], ++running[id])
        peak.total = Math.max(peak.total, running.github + running.gitlab)
        await new Promise((resolve) => setTimeout(resolve, 5))
        running[id]--
        return pipelineFor(service)
      }
      const list = [...['a', 'b', 'c', 'd', 'e'].map(gh), ...['f', 'g', 'h', 'i', 'j'].map(gl)]
      const { aggregator } = setupTwo({ list, concurrency: 2, behaviour: { github: slow('github'), gitlab: slow('gitlab') } })
      await aggregator.refreshAll()
      assert.deepEqual(peak, { github: 2, gitlab: 2, total: 4 })
    })

    test('warming up and "starting" last until EVERY system has finished a first refresh', async () => {
      const { aggregator, lab, advance } = setupHang()
      const first = aggregator.refreshAll()
      await settle()
      const second = aggregator.refreshAll()
      await settle()
      assert.equal(aggregator.view('gh1').status, 'green')
      assert.equal(aggregator.warmingUp(), true)
      assert.equal(aggregator.health().status, 'starting')
      assert.equal(aggregator.health().lastRefreshAt, null)
      advance(40_000)
      lab.release()
      await Promise.all([first, second])
      assert.equal(aggregator.health().lastRefreshAt, '2026-09-04T10:00:40.000Z', 'when the last system finished')
      assert.equal(aggregator.warmingUp(), false)
      assert.equal(aggregator.health().status, 'ok')
    })

    test('lastRefreshAt moves only once every system has finished since it last moved', async () => {
      const { aggregator, lab, advance } = setupHang({ hangNow: false })
      await aggregator.refreshAll()
      assert.equal(aggregator.health().lastRefreshAt, '2026-09-04T10:00:00.000Z')

      lab.hang()
      advance(30_000)
      const slow = aggregator.refreshAll()
      await settle()
      advance(30_000)
      const next = aggregator.refreshAll() // GitHub finishes a second time, at 10:01:00
      await settle()
      assert.equal(aggregator.health().lastRefreshAt, '2026-09-04T10:00:00.000Z', 'GitLab has not finished since')

      advance(30_000)
      lab.release() // GitLab finishes at 10:01:30
      await Promise.all([slow, next])
      assert.equal(aggregator.health().lastRefreshAt, '2026-09-04T10:01:30.000Z', 'now every system has')
    })

    test('lastSuccessAt does not go backwards when a slow request succeeds after a newer one', async () => {
      // One GitLab service: a second, asked after the release, would put the newer time back and hide this
      const { aggregator, lab, advance } = setupHang({ list: [gl('gl1'), gh('gh1')] })
      const first = aggregator.refreshAll() // GitLab asked at 10:00:00
      await settle()
      advance(30_000)
      const second = aggregator.refreshAll() // GitHub succeeds at 10:00:30
      await settle()
      lab.release()
      await Promise.all([first, second])
      assert.equal(aggregator.view('gl1').fetchedAt, '2026-09-04T10:00:00.000Z')
      assert.equal(aggregator.health().lastSuccessAt, '2026-09-04T10:00:30.000Z')
    })

    test('the status change a healthy system causes is logged while the other still hangs, once', async () => {
      let broken = false
      const { aggregator, logged, lab, advance } = setupHang({
        hangNow: false,
        github: (s) => (broken ? Promise.reject(new AdapterError('GitHub API responded with 500')) : ok(s))
      })
      await aggregator.refreshAll()
      lab.hang()
      broken = true
      const pending = []
      for (let i = 0; i < 4; i += 1) {
        advance(30_000)
        pending.push(aggregator.refreshAll())
        await settle()
      }
      assert.equal(logged.warn.filter((l) => l.startsWith('[health] ok -> degraded')).length, 1, logged.warn.join(' | '))
      assert.equal(logged.warn.filter((l) => l.startsWith('[health]')).length, 1)
      lab.release()
      await Promise.all(pending)
    })

    test('a pause on the healthy system starts, holds and ends while the other still hangs', async () => {
      let limitedNow = true
      const { aggregator, calls, logged, lab, advance } = setupHang({ github: (s) => (limitedNow ? limited() : ok(s)) })
      const first = aggregator.refreshAll()
      await settle()
      advance(30_000)
      const second = aggregator.refreshAll()
      await settle()
      assert.equal(calls.github.length, 1, 'paused: not asked again')
      assert.match(aggregator.view('gh1').error.message, /paused/i)
      limitedNow = false
      advance(10 * 60_000)
      const third = aggregator.refreshAll()
      await settle()
      assert.equal(aggregator.view('gh1').status, 'green')
      assert.equal(logged.info.filter((l) => /rate limit window is over/.test(l)).length, 1)
      assert.equal(aggregator.health().lastRefreshAt, null, 'GitLab has still not finished once')
      lab.release()
      await Promise.all([first, second, third])
    })

    test('a refresh that fails outright is not kept as "still running": that system is asked again', async () => {
      let broken = true
      // Not even an Error: handling it throws, so GitLab's whole refresh fails, not just one service's
      const gitlab = (service) => (broken ? Promise.reject(null) : ok(service))
      const { aggregator, calls } = setupTwo({ list: [gl('gl1'), gh('gh1')], behaviour: { github: ok, gitlab } })
      // Without this failure the rest of the test would prove nothing
      await assert.rejects(aggregator.refreshAll(), TypeError)
      await settle()

      broken = false
      await assert.doesNotReject(aggregator.refreshAll(), 'the failed refresh must not be handed out again')
      assert.deepEqual(calls.gitlab, ['gl1', 'gl1'])
      assert.equal(aggregator.view('gl1').status, 'green')
      assert.equal(aggregator.warmingUp(), false)
    })
  })

  test('an adapter without a label is called by its id, never by someone else\'s name', async () => {
    const aggregator = createPipelineAggregator({
      registry: createServiceRegistry([gl('x'), gl('y')]),
      adapters: createAdapterRegistry([{ id: 'gitlab', fetchPipeline: async () => { throw new RateLimitError('limit', reset) } }]),
      now: () => new Date('2026-09-04T10:00:00Z'),
      logger: silentLogger,
      concurrency: 1
    })
    await aggregator.refreshAll()
    const message = aggregator.view('y').error.message // held back by the pause, so it carries the cause
    assert.match(message, /gitlab/i)
    assert.doesNotMatch(message, /GitHub/)
  })
})
