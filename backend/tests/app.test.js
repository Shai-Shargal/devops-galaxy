import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createApp } from '../src/app.js'
import { createServiceRegistry } from '../src/services/serviceRegistry.js'
import { makeService, silentLogger } from './helpers.js'

const config = { corsOrigins: ['http://localhost:5173'], githubToken: null, refreshIntervalMs: 30_000 }

const services = [
  makeService({ id: 'ok', name: 'OK Service', workflow: 'ci.yml', dependsOn: ['bad'] }),
  makeService({ id: 'stale', name: 'Stale Service' }),
  makeService({ id: 'norun', name: 'No Runs' }),
  makeService({ id: 'bad', name: 'Failing Fetch' }),
  makeService({ id: 'pending', name: 'Not Yet Fetched' })
]

const pipeline = {
  serviceId: 'ok',
  status: 'green',
  stages: { build: { status: 'passed' } },
  lastCommit: { hash: 'abc', message: 'msg', author: 'a' }
}

const views = {
  ok: { fetched: true, status: 'green', pipeline, noPipeline: false, fetchedAt: '2026-09-04T10:00:00Z', error: null, stale: false },
  stale: {
    fetched: true, status: 'red', pipeline: { ...pipeline, serviceId: 'stale', status: 'red' }, noPipeline: false,
    fetchedAt: '2026-09-04T09:00:00Z', error: { message: 'upstream down' }, stale: true
  },
  norun: { fetched: true, status: 'unknown', pipeline: null, noPipeline: true, fetchedAt: '2026-09-04T10:00:00Z', error: null, stale: false },
  bad: { fetched: true, status: 'unknown', pipeline: null, noPipeline: false, fetchedAt: null, error: { message: 'GitHub API responded with 500' }, stale: false },
  pending: { fetched: false, status: 'unknown', pipeline: null, noPipeline: false, fetchedAt: null, error: null, stale: false }
}

/** What the fake aggregator reports as its health; tests change it to play out a situation. */
const okHealth = {
  status: 'ok',
  reasons: [],
  counts: { total: 5, fresh: 5, stale: 0, failing: 0, pending: 0 },
  oldestDataAgeMs: 4_000,
  lastRefreshAt: '2026-09-04T10:00:00Z',
  lastSuccessAt: '2026-09-04T10:00:00Z',
  rateLimitedUntil: null,
  auth: { rejected: false },
  upstream: {}
}
let currentHealth = okHealth

const aggregator = {
  view: (id) => views[id],
  health: () => currentHealth,
  warmingUp: () => false
}

let server
let base
const api = (path, init) => fetch(`${base}${path}`, init)

before(async () => {
  const app = createApp({ config, registry: createServiceRegistry(services), aggregator, logger: silentLogger })
  server = app.listen(0)
  await new Promise((resolve) => server.once('listening', resolve))
  base = `http://localhost:${server.address().port}`
})

after(() => new Promise((resolve) => server.close(resolve)))

describe('GET /api/services', () => {
  test('lists every service with status, commit summary and count', async () => {
    const res = await api('/api/services')
    assert.equal(res.status, 200)
    const body = await res.json()
    assert.equal(body.count, 5)
    assert.ok(body.timestamp)

    const ok = body.services.find((s) => s.id === 'ok')
    assert.equal(ok.status, 'green')
    assert.equal(ok.lastUpdated, '2026-09-04T10:00:00Z')
    assert.deepEqual(ok.lastCommit, { hash: 'abc', message: 'msg' })
    assert.equal(ok.stale, undefined)
    assert.equal(ok.error, undefined)
  })

  test('flags stale data and surfaces the error without failing the request', async () => {
    const body = await (await api('/api/services')).json()
    const stale = body.services.find((s) => s.id === 'stale')
    assert.equal(stale.stale, true)
    assert.equal(stale.error, 'upstream down')
    assert.equal(stale.status, 'red')
  })

  test('tells the client how often the backend refreshes, so it can judge whether data is overdue', async () => {
    const body = await (await api('/api/services')).json()
    assert.equal(body.refreshIntervalMs, 30_000)
  })

  test('the list carries the server clock (timestamp), which a client needs to measure data age without trusting its own clock', async () => {
    const before = Date.now()
    const body = await (await api('/api/services')).json()
    const stamp = Date.parse(body.timestamp)
    assert.ok(stamp >= before - 1 && stamp <= Date.now() + 1)
  })

  test('the timestamp comes from the app\'s clock, so a fixed clock gives a reproducible response', async () => {
    const app = createApp({
      config, registry: createServiceRegistry(services), aggregator, logger: silentLogger,
      now: () => Date.parse('2026-09-04T12:00:00Z')
    })
    const srv = app.listen(0)
    await new Promise((resolve) => srv.once('listening', resolve))
    const body = await (await fetch(`http://localhost:${srv.address().port}/api/services`)).json()
    await new Promise((resolve) => srv.close(resolve))
    assert.equal(body.timestamp, '2026-09-04T12:00:00.000Z')
  })

  test('includes dependsOn on every item', async () => {
    const body = await (await api('/api/services')).json()
    assert.deepEqual(body.services.find((s) => s.id === 'ok').dependsOn, ['bad'])
    assert.deepEqual(body.services.find((s) => s.id === 'stale').dependsOn, [])
  })

  test('omits pipelines by default (the list stays light)', async () => {
    const body = await (await api('/api/services')).json()
    assert.ok(body.services.every((s) => !('pipeline' in s)))
  })

  test('?include=pipeline embeds each pipeline, or null when there is none', async () => {
    const body = await (await api('/api/services?include=pipeline')).json()
    const byId = Object.fromEntries(body.services.map((s) => [s.id, s]))
    assert.equal(byId.ok.pipeline.status, 'green')
    assert.equal(byId.stale.pipeline.status, 'red')
    assert.equal(byId.norun.pipeline, null)
    assert.equal(byId.bad.pipeline, null)
    assert.equal(byId.pending.pipeline, null)
  })

  test('?include accepts a comma-separated list and ignores unknown values', async () => {
    const withBoth = await (await api('/api/services?include=foo,pipeline')).json()
    assert.ok(withBoth.services.every((s) => 'pipeline' in s))
    const unknownOnly = await (await api('/api/services?include=foo')).json()
    assert.ok(unknownOnly.services.every((s) => !('pipeline' in s)))
  })

  test('services that could not be fetched are listed as unknown', async () => {
    const body = await (await api('/api/services')).json()
    const bad = body.services.find((s) => s.id === 'bad')
    assert.equal(bad.status, 'unknown')
    assert.equal(bad.lastCommit, null)
    assert.equal(bad.error, 'GitHub API responded with 500')
    assert.equal(body.services.find((s) => s.id === 'pending').lastUpdated, null)
  })
})

describe('GET /api/services/:id', () => {
  test('returns service metadata including dependencies and workflow', async () => {
    const res = await api('/api/services/ok')
    assert.equal(res.status, 200)
    const { service } = await res.json()
    assert.equal(service.id, 'ok')
    assert.equal(service.dataSourceId, 'acme/api')
    assert.equal(service.workflow, 'ci.yml')
    assert.deepEqual(service.dependsOn, ['bad'])
  })

  test('404 in the documented error format for an unknown id', async () => {
    const res = await api('/api/services/ghost')
    assert.equal(res.status, 404)
    const body = await res.json()
    assert.equal(body.error, 'Service not found')
    assert.equal(body.statusCode, 404)
    assert.deepEqual(body.details, { serviceId: 'ghost' })
    assert.ok(body.timestamp)
  })
})

describe('GET /api/services/:id/pipeline', () => {
  test('200 with the pipeline', async () => {
    const res = await api('/api/services/ok/pipeline')
    assert.equal(res.status, 200)
    const body = await res.json()
    assert.equal(body.pipeline.status, 'green')
    assert.equal(body.stale, undefined)
  })

  test('200 with stale data carries a stale flag and the error', async () => {
    const body = await (await api('/api/services/stale/pipeline')).json()
    assert.equal(body.pipeline.status, 'red')
    assert.equal(body.stale, true)
    assert.equal(body.error, 'upstream down')
  })

  test('404 when the repo has no usable runs', async () => {
    const res = await api('/api/services/norun/pipeline')
    assert.equal(res.status, 404)
    const body = await res.json()
    assert.equal(body.error, 'No pipeline data available')
    assert.match(body.details.reason, /branch "main"/)
  })

  test('503 with the reason when the fetch failed and there is no earlier data', async () => {
    const res = await api('/api/services/bad/pipeline')
    assert.equal(res.status, 503)
    assert.equal((await res.json()).details.reason, 'GitHub API responded with 500')
  })

  test('503 with Retry-After before the first refresh completes', async () => {
    const res = await api('/api/services/pending/pipeline')
    assert.equal(res.status, 503)
    assert.equal(res.headers.get('retry-after'), '5')
  })

  test('404 for an unknown service', async () => {
    assert.equal((await api('/api/services/ghost/pipeline')).status, 404)
  })
})

describe('GET /api/health', () => {
  const withHealth = async (health, fn) => {
    currentHealth = { ...okHealth, ...health }
    try {
      return await fn()
    } finally {
      currentHealth = okHealth
    }
  }

  test('reports ok with operational info and no secrets', async () => {
    const body = await (await api('/api/health')).json()
    assert.equal(body.status, 'ok')
    assert.equal(body.services, 5)
    assert.equal(body.githubAuthenticated, false)
    assert.equal(body.lastRefreshAt, '2026-09-04T10:00:00Z')
    assert.equal(body.lastSuccessAt, '2026-09-04T10:00:00Z')
    assert.equal(body.rateLimitedUntil, null)
    assert.deepEqual(body.auth, { rejected: false })
    assert.deepEqual(body.counts, okHealth.counts)
    assert.deepEqual(body.reasons, [])
  })

  test('the status is the aggregator\'s, not a constant: degraded and down are reported as such', async () => {
    for (const status of ['starting', 'degraded', 'down']) {
      await withHealth({ status, reasons: [`why it is ${status}`] }, async () => {
        const res = await api('/api/health')
        assert.equal(res.status, 200, 'the body carries the news; the endpoint itself answered')
        const body = await res.json()
        assert.equal(body.status, status)
        assert.deepEqual(body.reasons, [`why it is ${status}`])
      })
    }
  })

  test('says why a token problem is a token problem, without ever containing a token', async () => {
    const auth = { rejected: true, since: '2026-09-04T10:00:00.000Z', retryAt: '2026-09-04T10:05:00.000Z', message: 'GitHub rejected the token (401). Check GITHUB_TOKEN.' }
    await withHealth({ status: 'down', auth }, async () => {
      const text = await (await api('/api/health')).text()
      assert.deepEqual(JSON.parse(text).auth, auth)
      assert.ok(!/ghp_|github_pat_/.test(text))
    })
  })
})

describe('GET /api/health/live', () => {
  test('answers 200 whatever the data looks like: it only says the process is up', async () => {
    for (const status of ['ok', 'starting', 'degraded', 'down']) {
      currentHealth = { ...okHealth, status }
      const res = await api('/api/health/live')
      assert.equal(res.status, 200, status)
      assert.equal((await res.json()).status, 'alive')
    }
    currentHealth = okHealth
  })

  test('does not depend on the aggregator at all', async () => {
    const exploding = { ...aggregator, health: () => { throw new Error('boom') } }
    const app = createApp({ config, registry: createServiceRegistry(services), aggregator: exploding, logger: silentLogger })
    const s = app.listen(0)
    await new Promise((resolve) => s.once('listening', resolve))
    try {
      assert.equal((await fetch(`http://localhost:${s.address().port}/api/health/live`)).status, 200)
    } finally {
      await new Promise((resolve) => s.close(resolve))
    }
  })
})

describe('GET /api/health/ready', () => {
  const readyWith = async (status) => {
    currentHealth = { ...okHealth, status, reasons: status === 'ok' ? [] : [`because ${status}`] }
    try {
      return await api('/api/health/ready')
    } finally {
      currentHealth = okHealth
    }
  }

  test('200 when it can serve current data: ok, and also degraded (some data is better than none)', async () => {
    assert.equal((await readyWith('ok')).status, 200)
    assert.equal((await readyWith('degraded')).status, 200)
  })

  test('503 while starting and when down, with the reasons in the body so the failure explains itself', async () => {
    for (const status of ['starting', 'down']) {
      const res = await readyWith(status)
      assert.equal(res.status, 503, status)
      const body = await res.json()
      assert.equal(body.status, status)
      assert.deepEqual(body.reasons, [`because ${status}`])
    }
  })
})

describe('cross-cutting behavior', () => {
  test('unknown routes return a JSON 404', async () => {
    const res = await api('/api/nope')
    assert.equal(res.status, 404)
    assert.equal((await res.json()).error, 'Not found')
  })

  test('CORS: allows the configured origin', async () => {
    const res = await api('/api/services', { headers: { Origin: 'http://localhost:5173' } })
    assert.equal(res.headers.get('access-control-allow-origin'), 'http://localhost:5173')
  })

  test('CORS: does not grant other origins', async () => {
    const res = await api('/api/services', { headers: { Origin: 'https://evil.example' } })
    assert.equal(res.headers.get('access-control-allow-origin'), null)
  })

  test('does not advertise Express', async () => {
    assert.equal((await api('/api/health')).headers.get('x-powered-by'), null)
  })

  test('internal errors return a generic 500 without leaking details', async () => {
    const exploding = { ...aggregator, view: () => { throw new Error('secret internal detail') } }
    const app = createApp({ config, registry: createServiceRegistry(services), aggregator: exploding, logger: silentLogger })
    const s = app.listen(0)
    await new Promise((resolve) => s.once('listening', resolve))
    try {
      const res = await fetch(`http://localhost:${s.address().port}/api/services`)
      assert.equal(res.status, 500)
      const text = await res.text()
      assert.ok(!text.includes('secret internal detail'))
      assert.equal(JSON.parse(text).error, 'Internal server error')
    } finally {
      await new Promise((resolve) => s.close(resolve))
    }
  })
})

// ---- liveness: warming up, why a service is unknown, and runs that go on too long ----

describe('what the list says about warming up, unknown services and stuck runs', () => {
  const NOW = Date.parse('2026-09-04T12:00:00Z')
  const ago = (min) => new Date(NOW - min * 60_000).toISOString()
  const activeRun = (id, runState, minutesAgo) => ({
    serviceId: id, status: 'orange', runState, triggeredAt: ago(minutesAgo), stages: {}, lastCommit: { hash: 'h', message: 'm' }
  })
  const view = (extra) => ({
    fetched: true, status: 'orange', noPipeline: false, fetchedAt: ago(0), error: null, stale: false, unknownReason: null, ...extra
  })

  const liveServices = ['quick', 'old', 'approval', 'old-stale', 'done', 'none', 'broken', 'new'].map((id) =>
    makeService({ id, name: id })
  )
  const liveViews = {
    quick: view({ pipeline: activeRun('quick', 'running', 10) }),
    old: view({ pipeline: activeRun('old', 'queued', 90) }),
    approval: view({ pipeline: activeRun('approval', 'waiting', 5) }),
    'old-stale': view({ pipeline: activeRun('old-stale', 'running', 300), stale: true, error: { message: 'upstream down' } }),
    done: view({ status: 'green', pipeline: { serviceId: 'done', status: 'green', runState: 'completed', triggeredAt: ago(500), lastCommit: { hash: 'h', message: 'm' } } }),
    none: view({ status: 'unknown', pipeline: null, noPipeline: true, unknownReason: 'no_runs' }),
    broken: view({ status: 'unknown', pipeline: null, fetchedAt: null, error: { message: 'GitHub returned 404' }, unknownReason: 'error' }),
    new: { fetched: false, status: 'unknown', pipeline: null, noPipeline: false, fetchedAt: null, error: null, stale: false, unknownReason: 'not_fetched' }
  }
  let warming = false
  const liveAggregator = { view: (id) => liveViews[id], health: () => okHealth, warmingUp: () => warming }

  let liveServer
  let liveBase
  before(async () => {
    const app = createApp({
      config: { ...config, stuckAfterMs: 60 * 60_000 },
      registry: createServiceRegistry(liveServices),
      aggregator: liveAggregator,
      logger: silentLogger,
      now: () => NOW
    })
    liveServer = app.listen(0)
    await new Promise((resolve) => liveServer.once('listening', resolve))
    liveBase = `http://localhost:${liveServer.address().port}`
  })
  after(() => new Promise((resolve) => liveServer.close(resolve)))

  const list = async (query = '?include=pipeline') => (await fetch(`${liveBase}/api/services${query}`)).json()
  const byId = (body) => Object.fromEntries(body.services.map((s) => [s.id, s]))

  test('warmingUp is true while the aggregator is warming up, false after', async () => {
    warming = true
    assert.equal((await list()).warmingUp, true)
    warming = false
    assert.equal((await list()).warmingUp, false)
  })

  test('says why a service is unknown, and says nothing for the others', async () => {
    const s = byId(await list())
    assert.equal(s.none.unknownReason, 'no_runs')
    assert.equal(s.broken.unknownReason, 'error')
    assert.equal(s.new.unknownReason, 'not_fetched')
    for (const id of ['quick', 'old', 'approval', 'old-stale', 'done']) assert.equal('unknownReason' in s[id], false, id)
  })

  test('an active run reports its state and how long it has been going, and is stuck only past the limit', async () => {
    const s = byId(await list())
    assert.equal(s.quick.pipeline.runState, 'running')
    assert.equal(s.quick.pipeline.activeForSeconds, 600)
    assert.equal(s.quick.pipeline.stuck, false)
    assert.equal(s.old.pipeline.runState, 'queued')
    assert.equal(s.old.pipeline.activeForSeconds, 5400)
    assert.equal(s.old.pipeline.stuck, true)
    assert.equal(s.approval.pipeline.runState, 'waiting')
    assert.equal(s.approval.pipeline.stuck, false)
  })

  test('stale data is never called stuck, though its age is reported', async () => {
    const s = byId(await list())
    assert.equal(s['old-stale'].stale, true)
    assert.equal(s['old-stale'].pipeline.stuck, false)
    assert.equal(s['old-stale'].pipeline.activeForSeconds, 18_000)
  })

  test('a finished run carries no activity fields', async () => {
    const { pipeline } = byId(await list()).done
    assert.equal('stuck' in pipeline, false)
    assert.equal('activeForSeconds' in pipeline, false)
  })

  test('the cached pipeline itself is not changed by serving it', async () => {
    await list()
    assert.equal('stuck' in liveViews.old.pipeline, false)
  })

  test('GET /:id/pipeline reports the same activity fields', async () => {
    const res = await fetch(`${liveBase}/api/services/old/pipeline`)
    const { pipeline } = await res.json()
    assert.equal(pipeline.stuck, true)
    assert.equal(pipeline.activeForSeconds, 5400)
  })

  test('the limit comes from the config (stuckAfterMs), with 60 minutes when it is not set', async () => {
    const make = async (cfg) => {
      const app = createApp({ config: cfg, registry: createServiceRegistry(liveServices), aggregator: liveAggregator, logger: silentLogger, now: () => NOW })
      const srv = app.listen(0)
      await new Promise((resolve) => srv.once('listening', resolve))
      const body = await (await fetch(`http://localhost:${srv.address().port}/api/services?include=pipeline`)).json()
      await new Promise((resolve) => srv.close(resolve))
      return byId(body)
    }
    const strict = await make({ ...config, stuckAfterMs: 5 * 60_000 })
    assert.equal(strict.quick.pipeline.stuck, true, '10 minutes is past a 5-minute limit')
    const unset = await make({ ...config })
    assert.equal(unset.quick.pipeline.stuck, false)
    assert.equal(unset.old.pipeline.stuck, true, 'the default is 60 minutes: 90 is past it')
  })
})
