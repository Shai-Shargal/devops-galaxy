/**
 * Failure and recovery, end to end: a fake GitHub (a real HTTP server) behind the real adapter,
 * aggregator and Express app. The question each scenario answers is the one an operator has:
 * "can I tell, from /api/health and the logs alone, whether this is healthy or failing?"
 *
 * Only the clock is fake (shared by the adapter and the aggregator), so minutes pass instantly.
 */

import { test, describe, before, after, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { createApp } from '../src/app.js'
import { createGithubAdapter } from '../src/adapters/githubAdapter.js'
import { createAdapterRegistry } from '../src/adapters/adapterRegistry.js'
import { createPipelineAggregator } from '../src/services/pipelineAggregator.js'
import { createServiceRegistry } from '../src/services/serviceRegistry.js'
import { makeRun, makeJob, makeService } from './helpers.js'

const TOKEN = 'ghp_FAKE_TOKEN_FOR_TESTS_0123456789'
const REFRESH_MS = 30_000
const START = Date.parse('2026-09-04T10:00:00Z')

// ---- the fake GitHub ---------------------------------------------------------------------------
const repos = ['acme/api', 'acme/web', 'acme/jobs']
let fake // { server, url, requests, mode, tokenValid }

function startFakeGithub() {
  const state = { requests: [], mode: {}, tokenValid: true, clockMs: () => START, attempt: 1, etagVersion: 1 }
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://fake')
    const repo = url.pathname.split('/').slice(2, 4).join('/')
    state.requests.push({ path: url.pathname, repo, hadToken: Boolean(req.headers.authorization), ifNoneMatch: req.headers['if-none-match'] ?? null })
    const mode = state.mode[repo] ?? 'ok'
    const send = (status, body, headers = {}) => {
      res.writeHead(status, { 'content-type': 'application/json', ...headers })
      res.end(typeof body === 'string' ? body : JSON.stringify(body))
    }
    if (req.headers.authorization && !state.tokenValid) return send(401, { message: 'Bad credentials' })
    if (mode === 'hang') return // never answers
    if (mode === '500') return send(500, { message: 'Server Error' })
    if (mode === '404') return send(404, { message: 'Not Found' })
    if (mode === 'badjson') return send(200, '<html>not json</html>')
    if (mode === 'ratelimit-date') {
      const when = new Date(state.clockMs() + 10 * 60_000).toUTCString()
      return send(429, { message: 'secondary rate limit' }, { 'retry-after': when })
    }
    if (mode === 'ratelimit-garbage') return send(403, { message: 'rate limit' }, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': 'later' })
    // GitHub's conditional requests: a validator per response, and a bodiless 304 when it still matches
    if (mode === 'etag') {
      const etag = `"v${state.etagVersion}-${url.pathname}"`
      if (req.headers['if-none-match'] === etag) return send(304, '', { etag })
      const failing = state.etagVersion > 1
      const body = url.pathname.endsWith('/jobs')
        ? { jobs: [makeJob({ name: 'Build' }), makeJob({ name: 'Test', conclusion: failing ? 'failure' : 'success' })] }
        : { workflow_runs: [makeRun({ id: state.etagVersion, conclusion: failing ? 'failure' : 'success', head_repository: { full_name: repo } })] }
      return send(200, body, { etag })
    }
    // "Re-run all jobs": the SAME run id, with run_attempt raised and a new outcome
    if (mode === 'rerun') {
      const conclusion = state.attempt === 1 ? 'failure' : 'success'
      if (url.pathname.endsWith('/jobs')) return send(200, { jobs: [makeJob({ name: 'Build' }), makeJob({ name: 'Test', conclusion })] })
      return send(200, { workflow_runs: [makeRun({ id: 1, run_attempt: state.attempt, conclusion, head_repository: { full_name: repo } })] })
    }
    if (url.pathname.endsWith('/jobs')) return send(200, { jobs: [makeJob({ name: 'Build' }), makeJob({ name: 'Test' })] })
    const conclusion = mode === 'red' ? 'failure' : 'success'
    send(200, { workflow_runs: [makeRun({ id: 1, conclusion, head_repository: { full_name: repo } })] })
  })
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => {
      state.server = server
      state.url = `http://127.0.0.1:${server.address().port}`
      resolve(state)
    })
  )
}

// ---- the system under test ---------------------------------------------------------------------
let nowMs
let logs
let aggregator
let app
let base
let appServer
const advance = (ms) => (nowMs += ms)
const api = async (path) => {
  const res = await fetch(`${base}${path}`)
  return { status: res.status, text: await res.clone().text(), body: await res.json() }
}
const health = async () => (await api('/api/health')).body
const services = async () => (await api('/api/services?include=pipeline')).body.services
const logLines = (level) => logs.filter((l) => l.level === level).map((l) => l.text)
const allLogText = () => logs.map((l) => l.text).join('\n')

function build({ token = TOKEN, timeoutMs = 10_000 } = {}) {
  const logger = {}
  for (const level of ['log', 'info', 'warn', 'error']) {
    logger[level] = (...args) => logs.push({ level, text: args.map((a) => (a instanceof Error ? a.stack : String(a))).join(' ') })
  }
  const now = () => new Date(nowMs)
  const registry = createServiceRegistry(
    repos.map((repo) => makeService({ id: repo.split('/')[1], name: repo, dataSourceId: repo, dependsOn: [] }))
  )
  const adapters = createAdapterRegistry([createGithubAdapter({ token, apiUrl: fake.url, timeoutMs, now })])
  aggregator = createPipelineAggregator({ registry, adapters, now, logger, refreshIntervalMs: REFRESH_MS })
  app = createApp({ config: { corsOrigins: [], githubToken: token, refreshIntervalMs: REFRESH_MS }, registry, aggregator, logger })
}

before(async () => {
  fake = await startFakeGithub()
  fake.clockMs = () => nowMs
})
after(() => {
  fake.server.closeAllConnections()
  return new Promise((resolve) => fake.server.close(resolve))
})

async function start(options) {
  build(options)
  await new Promise((resolve) => {
    appServer = app.listen(0, '127.0.0.1', resolve)
  })
  base = `http://127.0.0.1:${appServer.address().port}`
}

async function shutdown() {
  appServer.closeAllConnections()
  await new Promise((resolve) => appServer.close(resolve))
}

beforeEach(async () => {
  nowMs = START
  logs = []
  fake.requests.length = 0
  fake.mode = {}
  fake.tokenValid = true
  fake.attempt = 1
  fake.etagVersion = 1
  await start()
})

afterEach(shutdown)

const cycle = async (ms = REFRESH_MS) => {
  advance(ms)
  await aggregator.refreshAll()
}

// ------------------------------------------------------------------------------------------------

describe('healthy', () => {
  test('starting, then ok, and ready; nothing needs logging', async () => {
    assert.equal((await health()).status, 'starting')
    assert.equal((await api('/api/health/ready')).status, 503, 'not ready before the first refresh')
    await aggregator.refreshAll()
    const h = await health()
    assert.equal(h.status, 'ok')
    assert.deepEqual(h.counts, { total: 3, fresh: 3, stale: 0, failing: 0, pending: 0 })
    assert.equal((await api('/api/health/ready')).status, 200)
    assert.equal(logs.filter((l) => l.level !== 'log' && l.level !== 'info').length, 0)
  })

  test('no commit author email anywhere in what the API serves', async () => {
    await aggregator.refreshAll()
    const list = await api('/api/services?include=pipeline')
    const one = await api('/api/services/api/pipeline')
    for (const response of [list, one]) {
      assert.equal(response.status, 200)
      assert.ok(!response.text.includes('alice@example.com'), 'the fake commit has that address; it must not leak')
      assert.ok(!/authorEmail/.test(response.text))
    }
    assert.equal(one.body.pipeline.lastCommit.author, 'Alice Chen', 'the name is still there')
  })
})

describe('the token is revoked', () => {
  test('health goes down with the cause, ready says 503, stale data stays visible, one error line, no hammering, then it heals', async () => {
    await aggregator.refreshAll()
    assert.equal((await health()).status, 'ok')

    fake.tokenValid = false
    await cycle()
    const h = await health()
    assert.equal(h.status, 'down')
    assert.equal(h.auth.rejected, true)
    assert.match(h.reasons[0], /GITHUB_TOKEN/)
    assert.equal(h.githubAuthenticated, true, 'a token is configured; it is just no longer accepted')
    assert.equal((await api('/api/health/ready')).status, 503)

    const list = await services()
    assert.equal(list.length, 3)
    for (const service of list) {
      assert.equal(service.status, 'green', 'the last known colour is kept')
      assert.equal(service.stale, true)
      assert.match(service.error, /token/i)
      assert.ok(service.pipeline, 'and its pipeline')
    }

    // five minutes of cycles: asking GitHub again would be hammering
    const before = fake.requests.length
    for (let i = 0; i < 8; i++) await cycle()
    assert.equal(fake.requests.length, before, 'no requests while backing off')
    assert.equal(logLines('error').length, 1, `one error line for the whole episode:\n${logLines('error').join('\n')}`)
    assert.match(logLines('error')[0], /GITHUB_TOKEN/)

    // the operator fixes the token
    fake.tokenValid = true
    await cycle(60_000)
    const healed = await health()
    assert.equal(healed.status, 'ok')
    assert.deepEqual(healed.auth, { rejected: false })
    assert.ok(logLines('info').some((l) => /token accepted again/.test(l)))
    assert.equal((await api('/api/health/ready')).status, 200)

    assert.ok(!allLogText().includes(TOKEN), 'the token is never logged')
    assert.ok(!JSON.stringify(await api('/api/health')).includes(TOKEN))
  })
})

describe('GitHub rate limit', () => {
  for (const [mode, label] of [['ratelimit-date', 'Retry-After as an HTTP date'], ['ratelimit-garbage', 'unusable reset headers']]) {
    test(`${label}: pauses, says so, and resumes by itself`, async () => {
      await aggregator.refreshAll()
      fake.mode = { 'acme/api': mode }
      await cycle()
      const h = await health()
      assert.ok(h.rateLimitedUntil, 'the pause is reported')
      assert.match(h.reasons.join(' '), /rate limit/i)
      assert.notEqual(h.status, 'ok')

      const before = fake.requests.length
      await cycle()
      assert.equal(fake.requests.length, before, 'nothing is requested while paused')
      // `web` was fetched fine before the limit hit; now the pause is what keeps it from refreshing
      const web = (await services()).find((s) => s.id === 'web')
      assert.match(web.error ?? '', /paused.*rate limit/i, 'a service the pause holds back says why')
      assert.equal(web.stale, true)
      assert.equal(logLines('warn').filter((l) => /pausing/.test(l)).length, 1, 'the pause is logged once')

      fake.mode = {}
      await cycle(11 * 60_000)
      const healed = await health()
      assert.equal(healed.status, 'ok')
      assert.equal(healed.rateLimitedUntil, null)
      assert.ok(logLines('info').some((l) => /rate limit window is over/.test(l)))
      })
  }
})

describe('one repository misbehaves', () => {
  test('a 500 makes one service stale, health degraded, with the service named once in the log', async () => {
    await aggregator.refreshAll()
    fake.mode = { 'acme/jobs': '500' }
    for (let i = 0; i < 4; i++) await cycle()
    const h = await health()
    assert.equal(h.status, 'degraded')
    assert.match(h.reasons.join(' '), /1 of 3 services show old data/)
    assert.equal(logLines('warn').filter((l) => l.includes('"jobs"')).length, 1)
    assert.equal((await api('/api/health/ready')).status, 200, 'degraded still serves')

    fake.mode = {}
    await cycle()
    assert.equal((await health()).status, 'ok')
    assert.equal(logLines('info').filter((l) => l.includes('"jobs" recovered')).length, 1)
  })

  test('a 404 from the start is a failing service (no data to show), distinct from a stale one', async () => {
    fake.mode = { 'acme/web': '404' }
    await aggregator.refreshAll()
    const h = await health()
    assert.equal(h.status, 'degraded')
    assert.match(h.reasons.join(' '), /1 of 3 services cannot be fetched/)
    assert.equal(h.counts.failing, 1)
    const web = (await services()).find((s) => s.id === 'web')
    assert.equal(web.status, 'unknown')
    assert.match(web.error, /404/)
  })

  test('a malformed response is a logged bug-with-a-stack, and the service is reported as failing', async () => {
    fake.mode = { 'acme/api': 'badjson' }
    await aggregator.refreshAll()
    assert.equal(logLines('error').length, 1)
    assert.match(logLines('error')[0], /api/)
    assert.equal((await health()).counts.failing, 1)
  })
})

describe('GitHub is slow or unreachable', () => {
  test('a hung request times out, and everything is reported (not silently waiting)', async () => {
    await shutdown()
    await start({ timeoutMs: 150 })
    fake.mode = { 'acme/api': 'hang', 'acme/web': 'hang', 'acme/jobs': 'hang' }
    await aggregator.refreshAll()
    const h = await health()
    assert.equal(h.status, 'down', 'nothing is fresh')
    assert.equal(h.counts.failing, 3)
    assert.match((await services())[0].error, /timed out/)
  })

  test('all of GitHub down: down, with one warn per service, and it heals when GitHub is back', async () => {
    await aggregator.refreshAll()
    fake.mode = { 'acme/api': '500', 'acme/web': '500', 'acme/jobs': '500' }
    for (let i = 0; i < 3; i++) await cycle()
    // data is 30-90 s old, so it is still "fresh" for a while; the errors already show per service
    await cycle(60_000)
    assert.equal((await health()).status, 'down')
    assert.equal(logLines('warn').filter((l) => /cannot be refreshed/.test(l)).length, 3)
    fake.mode = {}
    await cycle()
    assert.equal((await health()).status, 'ok')
  })
})

describe('the refresh loop stops', () => {
  test('with no error anywhere, data nobody refreshes becomes stale and then down: silence is itself detected', async () => {
    await aggregator.refreshAll()
    advance(70_000)
    assert.equal((await health()).status, 'ok')
    advance(2_000)
    const h = await health()
    assert.equal(h.status, 'down')
    assert.match(h.reasons.join(' '), /old data/)
  })
})

describe('what GitHub does on a normal day (over real HTTP)', () => {
  test('conditional requests: an unchanged repository is a 304 that costs nothing and still counts as confirmed, a change is a 200', async () => {
    fake.mode = { 'acme/api': 'etag' }
    await aggregator.refreshAll()
    const first = (await services()).find((s) => s.id === 'api')
    assert.equal(first.status, 'green')

    advance(REFRESH_MS)
    fake.requests.length = 0
    await aggregator.refreshAll()
    const apiRequests = fake.requests.filter((r) => r.repo === 'acme/api')
    assert.equal(apiRequests.length, 1, 'the run list only: no jobs request when nothing changed')
    assert.ok(apiRequests[0].ifNoneMatch, 'sent the validator it was given')
    assert.equal((await health()).upstream.github.notModified, 1, 'GitHub answered 304')
    const second = (await services()).find((s) => s.id === 'api')
    assert.equal(second.status, 'green')
    assert.ok(Date.parse(second.lastUpdated) > Date.parse(first.lastUpdated), 'a 304 still confirms the data is current')

    fake.etagVersion = 2 // a new commit: a new run (id 2), so no validator matches any more
    advance(REFRESH_MS)
    await aggregator.refreshAll()
    const third = (await services()).find((s) => s.id === 'api')
    assert.equal(third.status, 'red', 'a 304 must never mask a real change')
    assert.equal(third.pipeline.stages.test.status, 'failed')
  })

  test('a re-run that keeps the run id (only run_attempt rises) is shown as what it now is, not as the first attempt', async () => {
    fake.mode = { 'acme/api': 'rerun' }
    await aggregator.refreshAll()
    const first = (await services()).find((s) => s.id === 'api')
    assert.equal(first.status, 'red')
    assert.equal(first.pipeline.stages.test.status, 'failed')

    fake.attempt = 2 // someone clicked "Re-run all jobs" and it passed before our next poll
    advance(REFRESH_MS)
    await aggregator.refreshAll()
    const second = (await services()).find((s) => s.id === 'api')
    assert.equal(second.status, 'green')
    assert.equal(second.pipeline.stages.test.status, 'passed', 'green run, failed stage: the two must agree')
  })
})
