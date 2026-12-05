/// <reference types="node" />
/**
 * Tests for the API -> Service mapper. Run with `npm test` (Node's built-in
 * runner; apiMapper.ts only has type imports, so Node can execute it directly).
 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { mapApiServices, mapApiService, ApiContractError } from './apiMapper.ts'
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
