/// <reference types="node" />
/**
 * Tests for the API -> Service mapper. Run with `npm test` (Node's built-in
 * runner; apiMapper.ts only has type imports, so Node can execute it directly).
 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { mapApiServices, mapApiService, computeFreshness, ApiContractError } from './apiMapper.ts'
import type { ApiService, ApiPipeline } from './apiMapper.ts'

const layout = { initialTheta: 0.5, thetaStep: 1.4 }

const pipeline = (over: Partial<ApiPipeline> = {}): ApiPipeline => ({
  status: 'green',
  stages: {
    build: { status: 'passed', duration: 24 },
    test: { status: 'passed', duration: 121 }
  },
  lastCommit: {
    hash: 'abc123',
    message: 'Fix parsing',
    author: 'Alice',
    authorEmail: 'alice@example.com',
    url: 'https://github.com/acme/api/commit/abc123',
    pushedAt: '2026-09-04T09:55:00Z'
  },
  runNumber: 42,
  branch: 'main',
  triggeredBy: 'alice',
  triggeredAt: '2026-09-04T10:00:00Z',
  completedAt: '2026-09-04T10:02:05Z',
  totalDuration: 125,
  ...over
})

const api = (over: Partial<ApiService> = {}): ApiService => ({
  id: 'api',
  name: 'API',
  description: 'Backend API',
  team: 'Backend',
  repository: 'https://github.com/acme/api',
  documentation: '',
  dataSource: 'github',
  dependsOn: ['db'],
  status: 'green',
  lastUpdated: '2026-09-04T10:03:00Z',
  lastCommit: { hash: 'abc123', message: 'Fix parsing' },
  pipeline: pipeline(),
  ...over
})

describe('mapApiService', () => {
  test('maps a healthy service with a pipeline', () => {
    const s = mapApiService(api(), 0, layout)
    assert.equal(s.id, 'api')
    assert.equal(s.name, 'API')
    assert.equal(s.team, 'Backend')
    assert.equal(s.repository, 'https://github.com/acme/api')
    assert.equal(s.dataSource, 'github')
    assert.deepEqual(s.dependencies, ['db'])
    assert.equal(s.status, 'green')
    assert.equal(s.lastUpdate, '2026-09-04T10:03:00Z')
    assert.equal(s.error, undefined)
  })

  test('maps the pipeline into the frontend shape', () => {
    const { pipeline: p } = mapApiService(api(), 0, layout)
    assert.ok(p)
    assert.deepEqual(p.latestRun, {
      number: 42,
      branch: 'main',
      status: 'passed',
      triggeredBy: 'alice',
      triggeredAt: '2026-09-04T10:00:00Z',
      completedAt: '2026-09-04T10:02:05Z',
      duration: 125,
      stages: {
        build: { status: 'passed', duration: 24 },
        test: { status: 'passed', duration: 121 }
      }
    })
    assert.equal(p.lastCommit.hash, 'abc123')
    assert.equal(p.lastCommit.author, 'Alice')
    assert.equal(p.lastCommit.pushedAt, '2026-09-04T09:55:00Z')
  })

  test('stages the pipeline has no job for stay absent (not invented)', () => {
    const { pipeline: p } = mapApiService(api(), 0, layout)
    assert.deepEqual(Object.keys(p!.latestRun.stages), ['build', 'test'])
  })

  test('derives the run status from the pipeline health', () => {
    const run = (status: ApiPipeline['status']) =>
      mapApiService(api({ status, pipeline: pipeline({ status }) }), 0, layout).pipeline!.latestRun.status
    assert.equal(run('green'), 'passed')
    assert.equal(run('red'), 'failed')
    assert.equal(run('orange'), 'running')
  })

  test('a running pipeline: null durations and completion become 0 / null', () => {
    const p = mapApiService(
      api({
        status: 'orange',
        pipeline: pipeline({
          status: 'orange',
          completedAt: null,
          totalDuration: null,
          stages: { test: { status: 'running', duration: null } }
        })
      }),
      0,
      layout
    ).pipeline!
    assert.equal(p.latestRun.completedAt, null)
    assert.equal(p.latestRun.duration, null)
    assert.deepEqual(p.latestRun.stages.test, { status: 'running', duration: 0 })
  })

  test('null optional pipeline fields get safe string defaults', () => {
    const p = mapApiService(
      api({
        pipeline: pipeline({
          branch: null,
          triggeredBy: null,
          triggeredAt: null,
          lastCommit: { hash: 'h', message: 'm', pushedAt: null }
        })
      }),
      0,
      layout
    ).pipeline!
    assert.equal(p.latestRun.branch, '')
    assert.equal(p.latestRun.triggeredBy, '')
    assert.equal(p.latestRun.triggeredAt, '')
    assert.equal(p.lastCommit.author, '')
    assert.equal(p.lastCommit.url, '')
    assert.equal(p.lastCommit.pushedAt, '')
  })

  test('an unknown service has no pipeline and carries the error', () => {
    const s = mapApiService(
      api({ status: 'unknown', lastUpdated: null, lastCommit: null, pipeline: null, error: 'GitHub API responded with 500' }),
      0,
      layout
    )
    assert.equal(s.status, 'unknown')
    assert.equal(s.pipeline, null)
    assert.equal(s.lastUpdate, null)
    assert.equal(s.error, 'GitHub API responded with 500')
  })

  test('a missing pipeline field (list fetched without include=pipeline) is null', () => {
    const { pipeline: _omitted, ...withoutPipeline } = api()
    assert.equal(mapApiService(withoutPipeline, 0, layout).pipeline, null)
  })

  test('a status the frontend does not know becomes unknown', () => {
    assert.equal(mapApiService(api({ status: 'purple' }), 0, layout).status, 'unknown')
  })

  test('a stale service keeps its data and shows why it may be outdated', () => {
    const s = mapApiService(api({ status: 'red', stale: true, error: 'upstream down' }), 0, layout)
    assert.equal(s.status, 'red')
    assert.ok(s.pipeline)
    assert.equal(s.error, 'upstream down')
  })

  test('positions follow list order in fixed steps', () => {
    assert.equal(mapApiService(api(), 0, layout).position.theta, 0.5)
    assert.equal(mapApiService(api(), 2, layout).position.theta, 0.5 + 2 * 1.4)
  })

  test('positions never wrap back to the start (a wrap would put two planets on top of each other)', () => {
    const at = (index: number) => mapApiService(api(), index, layout).position.theta
    for (const index of [45, 46, 50, 1000]) {
      assert.ok(at(index) > at(index - 1), `service ${index + 1} must be further along than service ${index}`)
    }
  })

  test('rejects an unsupported dataSource', () => {
    assert.throws(() => mapApiService(api({ dataSource: 'svn' }), 0, layout), ApiContractError)
  })

  for (const field of ['id', 'name', 'team'] as const) {
    test(`rejects a service with no ${field}`, () => {
      assert.throws(() => mapApiService(api({ [field]: undefined }), 0, layout), new RegExp(field))
    })
  }
})

describe('mapApiServices', () => {
  test('maps every service in order', () => {
    const list = mapApiServices({ services: [api({ id: 'a' }), api({ id: 'b' })], count: 2 }, layout)
    assert.deepEqual(list.map((s) => s.id), ['a', 'b'])
    assert.ok(list[1].position.theta > list[0].position.theta)
  })

  test('an empty list is valid', () => {
    assert.deepEqual(mapApiServices({ services: [] }, layout), [])
  })

  test('rejects a response that is not { services: [...] }', () => {
    for (const bad of [null, undefined, 'x', 42, {}, { services: 'nope' }, []]) {
      assert.throws(() => mapApiServices(bad, layout), ApiContractError, JSON.stringify(bad))
    }
  })

  test('names the offending item when one is malformed', () => {
    assert.throws(
      () => mapApiServices({ services: [api({ id: 'ok' }), { id: 'broken' }] }, layout),
      /services\[1\]/
    )
  })
})

describe('computeFreshness', () => {
  // All ages are measured on the SERVER's clock: response timestamp minus each service's lastUpdated
  const at = (iso: string) => iso
  const body = (timestamp: string | undefined, updates: Array<string | null>, refreshIntervalMs?: unknown) => ({
    timestamp,
    refreshIntervalMs,
    services: updates.map((lastUpdated, i) => ({ id: 's' + i, lastUpdated }))
  })

  test('the age is that of the OLDEST service, so one stale service is not hidden by fresh ones', () => {
    const f = computeFreshness(
      body(at('2026-09-04T10:10:00Z'), ['2026-09-04T10:09:55Z', '2026-09-04T10:08:30Z', '2026-09-04T10:09:40Z'])
    )
    assert.equal(f.dataAgeMs, 90_000)
  })

  test('a service whose refreshes keep failing (very old lastUpdated) drives the age', () => {
    const f = computeFreshness(body(at('2026-09-04T10:10:00Z'), ['2026-09-04T10:09:58Z', '2026-09-04T10:00:00Z']))
    assert.equal(f.dataAgeMs, 10 * 60_000)
  })

  test('services never fetched (null) are ignored; if none has data the age is null', () => {
    assert.equal(computeFreshness(body(at('2026-09-04T10:10:00Z'), [null, '2026-09-04T10:09:50Z'])).dataAgeMs, 10_000)
    assert.equal(computeFreshness(body(at('2026-09-04T10:10:00Z'), [null, null])).dataAgeMs, null)
  })

  test("uses the server's timestamp, not the browser's clock: a wildly different local clock changes nothing", () => {
    // 2001 is nowhere near the machine's real date, so any use of Date.now() would give a huge number
    const f = computeFreshness(body(at('2001-01-01T00:10:00Z'), ['2001-01-01T00:09:55Z']))
    assert.equal(f.dataAgeMs, 5_000)
  })

  test('an update stamped slightly after the response (clock jitter) is clamped to 0, never negative', () => {
    assert.equal(computeFreshness(body(at('2026-09-04T10:10:00Z'), ['2026-09-04T10:10:02Z'])).dataAgeMs, 0)
  })

  test('unparseable or missing timestamps give no age rather than NaN', () => {
    assert.equal(computeFreshness(body(undefined, ['2026-09-04T10:09:55Z'])).dataAgeMs, null)
    assert.equal(computeFreshness(body('not a date', ['2026-09-04T10:09:55Z'])).dataAgeMs, null)
    assert.equal(computeFreshness(body(at('2026-09-04T10:10:00Z'), ['yesterday'])).dataAgeMs, null)
  })

  test('passes the refresh interval through when it is a positive number', () => {
    assert.equal(computeFreshness(body(at('2026-09-04T10:10:00Z'), [], 30_000)).refreshIntervalMs, 30_000)
  })

  test('ignores a refresh interval that is missing, zero, negative, infinite or not a number', () => {
    for (const bad of [undefined, 0, -1, Infinity, NaN, '30000', null]) {
      assert.equal(computeFreshness(body(at('2026-09-04T10:10:00Z'), [], bad)).refreshIntervalMs, null, String(bad))
    }
  })

  test('never throws on a malformed body', () => {
    for (const bad of [null, undefined, 'x', 42, [], {}, { services: 'nope' }, { services: [null, 5] }]) {
      assert.deepEqual(
        computeFreshness(bad),
        { dataAgeMs: null, refreshIntervalMs: null, serviceAgesMs: {}, warmingUp: false },
        JSON.stringify(bad)
      )
    }
  })

  describe('per-service ages (which planets are stale, not just the oldest)', () => {
    const now = at('2026-09-04T10:10:00Z')

    test('gives each service its own age, keyed by id, on the server clock', () => {
      const f = computeFreshness(body(now, ['2026-09-04T10:09:55Z', '2026-09-04T10:00:00Z']))
      assert.deepEqual(f.serviceAgesMs, { s0: 5_000, s1: 600_000 })
    })

    test('the overall age is the largest of the per-service ages', () => {
      const f = computeFreshness(body(now, ['2026-09-04T10:09:55Z', '2026-09-04T10:08:30Z']))
      assert.equal(f.dataAgeMs, Math.max(...Object.values(f.serviceAgesMs ?? {})))
    })

    test('services never fetched (null) or with an unparseable time have no entry', () => {
      const f = computeFreshness(body(now, [null, 'yesterday', '2026-09-04T10:09:50Z']))
      assert.deepEqual(f.serviceAgesMs, { s2: 10_000 })
    })

    test('an update stamped after the response is age 0, never negative', () => {
      assert.deepEqual(computeFreshness(body(now, ['2026-09-04T10:10:02Z'])).serviceAgesMs, { s0: 0 })
    })

    test('no usable server timestamp means no ages at all', () => {
      assert.deepEqual(computeFreshness(body(undefined, ['2026-09-04T10:09:55Z'])).serviceAgesMs, {})
    })

    test('a service without a string id cannot be keyed, so it is left out', () => {
      const f = computeFreshness({
        timestamp: now,
        services: [{ lastUpdated: '2026-09-04T10:09:55Z' }, { id: 7, lastUpdated: '2026-09-04T10:09:55Z' }, { id: 'ok', lastUpdated: '2026-09-04T10:09:55Z' }]
      })
      assert.deepEqual(f.serviceAgesMs, { ok: 5_000 })
    })

    test('...but a service without an id still counts towards the overall oldest age', () => {
      const f = computeFreshness({ timestamp: now, services: [{ lastUpdated: '2026-09-04T09:10:00Z' }, { id: 'ok', lastUpdated: '2026-09-04T10:09:55Z' }] })
      assert.equal(f.dataAgeMs, 60 * 60_000)
    })
  })
})

describe('mapApiService: what the planet needs to tell the truth', () => {
  test('carries stale data through as stale (the backend sends it, the planet shows it)', () => {
    assert.equal(mapApiService(api({ stale: true, error: 'upstream down' }), 0, layout).stale, true)
  })

  test('a service that is not stale has no stale flag', () => {
    assert.equal('stale' in mapApiService(api(), 0, layout), false)
    assert.equal('stale' in mapApiService(api({ stale: false }), 0, layout), false)
  })

  test('only a real true counts as stale', () => {
    for (const junk of ['true', 1, {}, [], null]) {
      assert.equal('stale' in mapApiService(api({ stale: junk as never }), 0, layout), false, String(junk))
    }
  })

  test('maps why a service is unknown, for the three reasons the backend gives', () => {
    for (const reason of ['not_fetched', 'no_runs', 'error']) {
      const s = mapApiService(api({ status: 'unknown', pipeline: null, unknownReason: reason as never }), 0, layout)
      assert.equal(s.unknownReason, reason)
    }
  })

  test('an unknown reason it does not recognise is dropped, not shown or trusted', () => {
    for (const junk of ['sad', '', 7, null, {}]) {
      const s = mapApiService(api({ status: 'unknown', pipeline: null, unknownReason: junk as never }), 0, layout)
      assert.equal('unknownReason' in s, false, String(junk))
    }
  })

  test('maps what an unfinished run is doing and how long it has been going', () => {
    const run = mapApiService(
      api({ status: 'orange', pipeline: pipeline({ status: 'orange', runState: 'waiting', activeForSeconds: 5400, stuck: true }) }),
      0, layout
    ).pipeline!.latestRun
    assert.equal(run.runState, 'waiting')
    assert.equal(run.activeForSeconds, 5400)
    assert.equal(run.stuck, true)
  })

  test('a finished run carries none of it', () => {
    const run = mapApiService(api(), 0, layout).pipeline!.latestRun
    assert.equal('runState' in run, false)
    assert.equal('activeForSeconds' in run, false)
    assert.equal('stuck' in run, false)
  })

  test('garbage in those fields is dropped, so a bad value can never make a planet claim something', () => {
    const run = mapApiService(
      api({
        status: 'orange',
        pipeline: pipeline({ status: 'orange', runState: 'exploding' as never, activeForSeconds: -5, stuck: 'yes' as never })
      }),
      0, layout
    ).pipeline!.latestRun
    assert.equal('runState' in run, false)
    assert.equal('activeForSeconds' in run, false)
    assert.equal('stuck' in run, false)
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, '60' as never]) {
      const r = mapApiService(api({ status: 'orange', pipeline: pipeline({ status: 'orange', activeForSeconds: bad }) }), 0, layout).pipeline!.latestRun
      assert.equal('activeForSeconds' in r, false, String(bad))
    }
  })
})

describe('computeFreshness: warmingUp', () => {
  const at = '2026-09-04T10:10:00Z'
  test('is true only when the backend says it is warming up', () => {
    assert.equal(computeFreshness({ timestamp: at, services: [], warmingUp: true }).warmingUp, true)
    assert.equal(computeFreshness({ timestamp: at, services: [], warmingUp: false }).warmingUp, false)
  })
  test('is false when the backend says nothing, or something that is not a boolean true', () => {
    assert.equal(computeFreshness({ timestamp: at, services: [] }).warmingUp, false)
    for (const junk of ['true', 1, {}, null]) {
      assert.equal(computeFreshness({ timestamp: at, services: [], warmingUp: junk }).warmingUp, false, String(junk))
    }
  })
  test('a malformed body is not warming up either', () => {
    assert.equal(computeFreshness(null).warmingUp, false)
  })
})
