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

const aggregator = {
  view: (id) => views[id],
  health: () => ({ lastRefreshAt: '2026-09-04T10:00:00Z', rateLimitedUntil: null })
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
  test('reports ok with operational info and no secrets', async () => {
    const body = await (await api('/api/health')).json()
    assert.equal(body.status, 'ok')
    assert.equal(body.services, 5)
    assert.equal(body.githubAuthenticated, false)
    assert.equal(body.lastRefreshAt, '2026-09-04T10:00:00Z')
    assert.equal(body.rateLimitedUntil, null)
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
