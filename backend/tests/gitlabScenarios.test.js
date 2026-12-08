/**
 * The real GitHub and GitLab adapters, aggregator and app over real HTTP, each against its own fake
 * server. What a unit test with a fake fetch cannot show: real status codes, headers, 304s, a hung
 * socket, and that one system's trouble stays its own.
 */

import { test, describe, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { createApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import { createPipelineAggregator } from '../src/services/pipelineAggregator.js'
import { createServiceRegistry } from '../src/services/serviceRegistry.js'
import { createAdapterRegistry } from '../src/adapters/adapterRegistry.js'
import { createGithubAdapter } from '../src/adapters/githubAdapter.js'
import { createGitlabAdapter } from '../src/adapters/gitlabAdapter.js'
import { makeService, makeRun, makeJob, silentLogger } from './helpers.js'
import { makeGlPipeline, makeGlJob } from './gitlabFixtures.js'

const SITUATIONS = ['ok', 'red', 'running', 'queued', 'manual', 'empty', 'gone', 'broken', 'hang']

/** A fake GitLab: `modes[project]` decides what it answers for that project. */
async function startGitlab() {
  const state = { modes: {}, limited: false, tokenValid: true, notModified: 0, requests: 0 }
  state.server = http.createServer((req, res) => {
    state.requests += 1
    const url = new URL(req.url, 'http://x')
    const project = decodeURIComponent(url.pathname.split('/')[4]).split('/').at(-1)
    const mode = state.modes[project] ?? project
    const send = (status, body, headers = {}) => {
      res.writeHead(status, { 'content-type': 'application/json', ...headers })
      res.end(body === null ? undefined : JSON.stringify(body))
    }
    if (!state.tokenValid) return send(401, { message: '401 Unauthorized' })
    if (state.limited) return send(429, { message: 'Retry later' }, { 'retry-after': '120' })
    if (mode === 'gone') return send(404, { message: '404 Project Not Found' })
    if (mode === 'broken') return send(502, { message: 'bad gateway' })
    if (mode === 'hang') return
    const status = { ok: 'success', red: 'failed', running: 'running', queued: 'pending', manual: 'manual' }[mode]
    const etag = `W/"${project}-${mode}"`
    if (req.headers['if-none-match'] === etag) {
      state.notModified += 1
      return send(304, null)
    }
    if (url.pathname.endsWith('/jobs')) {
      const jobStatus = { success: 'success', failed: 'failed', pending: 'pending', manual: 'manual' }[status] ?? 'running'
      return send(200, [makeGlJob({ stage: 'test', status: jobStatus })], { etag })
    }
    send(200, status ? [makeGlPipeline({ status })] : [], { etag })
  })
  await new Promise((resolve) => state.server.listen(0, '127.0.0.1', resolve))
  state.url = `http://127.0.0.1:${state.server.address().port}/api/v4`
  return state
}

/** A fake GitHub that is either fine or rate limited. */
async function startGithub() {
  const state = { limited: false, requests: 0 }
  state.server = http.createServer((req, res) => {
    state.requests += 1
    const send = (status, body, headers = {}) => {
      res.writeHead(status, { 'content-type': 'application/json', ...headers })
      res.end(JSON.stringify(body))
    }
    if (state.limited) return send(429, { message: 'slow down' }, { 'retry-after': '600' })
    if (req.url.includes('/jobs')) return send(200, { jobs: [makeJob()] })
    send(200, { workflow_runs: [makeRun({ head_repository: { full_name: 'acme/api' } })] })
  })
  await new Promise((resolve) => state.server.listen(0, '127.0.0.1', resolve))
  state.url = `http://127.0.0.1:${state.server.address().port}`
  return state
}

const stop = async (server) => {
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))
}

let github
let gitlab
let api
let aggregator
let base

const services = [
  makeService({ id: 'hub', dataSourceId: 'acme/api' }),
  ...SITUATIONS.map((name) => makeService({ id: name, dataSource: 'gitlab', dataSourceId: `acme/platform/${name}` }))
]

beforeEach(async () => {
  github = await startGithub()
  gitlab = await startGitlab()
  const registry = createServiceRegistry(services)
  aggregator = createPipelineAggregator({
    registry,
    adapters: createAdapterRegistry([
      createGithubAdapter({ apiUrl: github.url, token: 'gh-test' }),
      createGitlabAdapter({ apiUrl: gitlab.url, token: 'gl-test', timeoutMs: 300 })
    ]),
    logger: silentLogger
  })
  const app = createApp({ config: loadConfig({}), registry, aggregator, logger: silentLogger })
  await new Promise((resolve) => {
    api = app.listen(0, '127.0.0.1', resolve)
  })
  base = `http://127.0.0.1:${api.address().port}`
})

afterEach(async () => {
  await Promise.all([stop(api), stop(github.server), stop(gitlab.server)])
})

const list = async () => (await fetch(`${base}/api/services?include=pipeline`)).json()
const health = async () => (await fetch(`${base}/api/health`)).json()
const byId = async () => Object.fromEntries((await list()).services.map((s) => [s.id, s]))

describe('every GitLab situation over real HTTP', () => {
  test('is reported with the right colour, run state and reason', async () => {
    await aggregator.refreshAll()
    const s = await byId()
    assert.deepEqual(
      Object.fromEntries(SITUATIONS.map((id) => [id, s[id].status])),
      { ok: 'green', red: 'red', running: 'orange', queued: 'orange', manual: 'orange', empty: 'unknown', gone: 'unknown', broken: 'unknown', hang: 'unknown' }
    )
    assert.equal(s.running.pipeline.runState, 'running')
    assert.equal(s.queued.pipeline.runState, 'queued')
    assert.equal(s.manual.pipeline.runState, 'waiting')
    assert.equal(s.red.pipeline.stages.test.status, 'failed')
    assert.equal(s.empty.unknownReason, 'no_runs')
    assert.match(s.gone.error, /Project not found \(404\)/)
    assert.match(s.broken.error, /GitLab API responded with 502/)
    assert.match(s.hang.error, /GitLab request failed: timed out after 300ms/)
  })

  test('an unchanged project is answered with 304s and stays green', async () => {
    await aggregator.refreshAll()
    await aggregator.refreshAll()
    assert.ok(gitlab.notModified > 0)
    assert.equal((await byId()).ok.status, 'green')
    assert.ok((await health()).upstream.gitlab.notModified > 0)
  })
})

describe('one system\'s trouble stays its own', () => {
  test('GitHub rate limited: GitLab keeps changing on screen while GitHub keeps its last status', async () => {
    await aggregator.refreshAll()
    github.limited = true
    gitlab.modes.ok = 'red'
    await aggregator.refreshAll()
    const s = await byId()
    assert.equal(s.hub.status, 'green')
    assert.equal(s.hub.stale, true)
    assert.match(s.hub.error, /GitHub API rate limit reached/)
    assert.equal(s.ok.status, 'red', 'GitLab was refreshed during GitHub\'s pause')
    assert.equal(s.ok.stale, undefined)
    const h = await health()
    assert.ok(h.adapters.github.rateLimitedUntil)
    assert.equal(h.adapters.gitlab.rateLimitedUntil, null)
  })

  test('GitLab rate limited: it stops asking GitLab, GitHub carries on, and the words name GitLab', async () => {
    gitlab.limited = true
    await aggregator.refreshAll()
    const afterFirst = gitlab.requests
    await aggregator.refreshAll()
    assert.equal(gitlab.requests, afterFirst, 'no more requests to a limited GitLab')
    const s = await byId()
    assert.equal(s.hub.status, 'green')
    assert.match(s.gone.error, /GitLab (API )?rate limit reached/)
    assert.doesNotMatch(s.gone.error, /GitHub/)
  })

  test('GitLab token revoked: GitLab planets keep their last status as old, GitHub is untouched, degraded not down', async () => {
    await aggregator.refreshAll()
    gitlab.tokenValid = false
    await aggregator.refreshAll()
    const s = await byId()
    assert.equal(s.ok.status, 'green')
    assert.equal(s.ok.stale, true)
    assert.equal(s.hub.stale, undefined)
    const h = await health()
    assert.equal(h.status, 'degraded')
    assert.equal(h.auth.adapter, 'gitlab')
  })
})
