/**
 * The real GitHub, GitLab and Jenkins adapters, aggregator and app over real HTTP, each against its
 * own fake server: real status codes, a hung socket, a closed port, and that one system's trouble
 * stays its own.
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
import { createJenkinsAdapter } from '../src/adapters/jenkinsAdapter.js'
import { makeService, makeRun, makeJob, silentLogger } from './helpers.js'
import { makeGlPipeline, makeGlJob } from './gitlabFixtures.js'
import {
  T0,
  makeBuild,
  makeRunningBuild,
  makeJenkinsJob,
  makeMultibranch,
  makeStage,
  makeDescribe
} from './jenkinsFixtures.js'

const USER = 'ci-reader'
const TOKEN = 'jk-test'
const BASIC = `Basic ${Buffer.from(`${USER}:${TOKEN}`).toString('base64')}`

const SITUATIONS = [
  'ok', 'red', 'unstable', 'running', 'approval', 'queued', 'empty', 'freestyle', 'multi',
  'gone', 'forbidden', 'broken', 'hidden', 'login', 'badjson', 'hang'
]

/** What each situation answers for its job and for its build's stages (null: 404, no plugin). */
function answers(mode) {
  const stage = (status, over = {}) => makeDescribe([makeStage({ name: 'Test', status })], over)
  switch (mode) {
    case 'ok':
      return [makeJenkinsJob(), stage('SUCCESS')]
    case 'red':
      return [makeJenkinsJob([makeBuild({ result: 'FAILURE' })]), stage('FAILED')]
    case 'unstable':
      return [makeJenkinsJob([makeBuild({ result: 'UNSTABLE' })]), stage('UNSTABLE')]
    case 'running':
      return [makeJenkinsJob([makeRunningBuild()]), stage('IN_PROGRESS', { status: 'IN_PROGRESS' })]
    case 'approval':
      return [makeJenkinsJob([makeRunningBuild()]), stage('PAUSED_PENDING_INPUT', { status: 'PAUSED_PENDING_INPUT' })]
    case 'queued':
      return [makeJenkinsJob([makeBuild()], { inQueue: true, queueItem: { inQueueSince: T0 } }), null]
    case 'empty':
      return [makeJenkinsJob([]), null]
    case 'freestyle':
      return [makeJenkinsJob([makeBuild()], { _class: 'hudson.model.FreeStyleProject' }), null]
    default:
      return [makeJenkinsJob(), stage('SUCCESS')]
  }
}

/** A fake Jenkins: `modes[job]` decides what it answers for that job. */
async function startJenkins() {
  const state = { modes: {}, tokenValid: true, requests: 0 }
  state.server = http.createServer((req, res) => {
    state.requests += 1
    const url = new URL(req.url, 'http://x')
    // /job/team/job/<name>/...
    const name = url.pathname.split('/')[4]
    const mode = state.modes[name] ?? name
    const send = (status, body, type = 'application/json') => {
      res.writeHead(status, { 'content-type': type })
      res.end(typeof body === 'string' ? body : JSON.stringify(body))
    }
    if (!state.tokenValid || req.headers.authorization !== BASIC) return send(401, '<html>Unauthorized</html>', 'text/html')
    // A real Jenkins behind Tomcat refuses raw brackets in the query
    if (/[[\]{}]/.test(req.url)) return send(400, '<html>Invalid character</html>', 'text/html')
    if (mode === 'gone') return send(404, '<html>Not found</html>', 'text/html')
    if (mode === 'forbidden') return send(403, '<html>Authentication required</html>', 'text/html')
    if (mode === 'broken') return send(502, '<html>Bad gateway</html>', 'text/html')
    if (mode === 'hidden') return send(200, {})
    if (mode === 'login') return send(200, '<html>Sign in</html>', 'text/html')
    if (mode === 'badjson') return send(200, '{"builds": [', 'application/json')
    if (mode === 'hang') return
    const isBranch = url.pathname.split('/')[5] === 'job'
    if (mode === 'multi' && !isBranch) return send(200, makeMultibranch())
    const [job, describe_] = answers(mode)
    if (url.pathname.endsWith('/wfapi/describe')) {
      return describe_ ? send(200, describe_) : send(404, '<html>Not found</html>', 'text/html')
    }
    send(200, job)
  })
  await new Promise((resolve) => state.server.listen(0, '127.0.0.1', resolve))
  state.url = `http://127.0.0.1:${state.server.address().port}`
  return state
}

/** A fake GitHub or GitLab that is either fine or rate limited. */
async function startOther(kind) {
  const state = { limited: false, red: false, requests: 0 }
  state.server = http.createServer((req, res) => {
    state.requests += 1
    const send = (status, body, headers = {}) => {
      res.writeHead(status, { 'content-type': 'application/json', ...headers })
      res.end(JSON.stringify(body))
    }
    if (state.limited) return send(429, { message: 'slow down' }, { 'retry-after': '600' })
    if (kind === 'gitlab') {
      const status = state.red ? 'failed' : 'success'
      return send(200, req.url.includes('/jobs') ? [makeGlJob({ status })] : [makeGlPipeline({ status })])
    }
    if (req.url.includes('/jobs')) return send(200, { jobs: [makeJob()] })
    send(200, { workflow_runs: [makeRun({ conclusion: state.red ? 'failure' : 'success', id: state.red ? 2 : 1, head_repository: { full_name: 'acme/api' } })] })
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
let jenkins
let api
let aggregator
let base
let logged
let clock

const services = [
  makeService({ id: 'hub', dataSourceId: 'acme/api' }),
  makeService({ id: 'lab', dataSource: 'gitlab', dataSourceId: 'acme/web' }),
  ...SITUATIONS.map((name) => makeService({ id: name, dataSource: 'jenkins', dataSourceId: `team/${name}`, repository: '' }))
]

beforeEach(async () => {
  github = await startOther('github')
  gitlab = await startOther('gitlab')
  jenkins = await startJenkins()
  logged = []
  clock = 0
  const record = (level) => (...args) => logged.push({ level, text: args.map(String).join(' ') })
  const registry = createServiceRegistry(services)
  aggregator = createPipelineAggregator({
    registry,
    adapters: createAdapterRegistry([
      createGithubAdapter({ apiUrl: github.url, token: 'gh-test' }),
      createGitlabAdapter({ apiUrl: `${gitlab.url}/api/v4`, token: 'gl-test' }),
      createJenkinsAdapter({ url: jenkins.url, user: USER, token: TOKEN, timeoutMs: 300 })
    ]),
    logger: { log: record('log'), info: record('info'), warn: record('warn'), error: record('error') },
    // real time plus whatever a test skips ahead by
    now: () => new Date(Date.now() + clock)
  })
  const app = createApp({ config: loadConfig({}), registry, aggregator, logger: silentLogger })
  await new Promise((resolve) => {
    api = app.listen(0, '127.0.0.1', resolve)
  })
  base = `http://127.0.0.1:${api.address().port}`
})

afterEach(async () => {
  await Promise.all([stop(api), stop(github.server), stop(gitlab.server), stop(jenkins.server).catch(() => {})])
})

const list = async () => (await fetch(`${base}/api/services?include=pipeline`)).json()
const health = async () => (await fetch(`${base}/api/health`)).json()
const byId = async () => Object.fromEntries((await list()).services.map((s) => [s.id, s]))

describe('every Jenkins situation over real HTTP', () => {
  test('is reported with the right colour, run state and reason', async () => {
    await aggregator.refreshAll()
    const s = await byId()
    assert.deepEqual(Object.fromEntries(SITUATIONS.map((id) => [id, s[id].status])), {
      ok: 'green', red: 'red', unstable: 'red', running: 'orange', approval: 'orange', queued: 'orange',
      empty: 'unknown', freestyle: 'green', multi: 'green',
      gone: 'unknown', forbidden: 'unknown', broken: 'unknown', hidden: 'unknown', login: 'unknown', badjson: 'unknown', hang: 'unknown'
    })
    assert.equal(s.running.pipeline.runState, 'running')
    assert.equal(s.approval.pipeline.runState, 'waiting')
    assert.equal(s.queued.pipeline.runState, 'queued')
    assert.equal(s.red.pipeline.stages.test.status, 'failed')
    assert.deepEqual(s.freestyle.pipeline.stages, {})
    assert.equal(s.multi.pipeline.branch, 'main')
    assert.equal(s.empty.unknownReason, 'no_runs')
    assert.match(s.gone.error, /Job not found \(404\)/)
    assert.match(s.forbidden.error, /Jenkins refused access \(403\)/)
    assert.match(s.broken.error, /Jenkins responded with 502/)
    assert.match(s.hidden.error, /without a list of builds/)
    assert.equal(s.hidden.unknownReason, 'error')
    assert.match(s.login.error, /not JSON/)
    assert.match(s.badjson.error, /not JSON/)
    assert.match(s.hang.error, /Jenkins request failed: timed out after 300ms/)
  })

  test('failures of single jobs are warnings, said once, and never pause Jenkins', async () => {
    await aggregator.refreshAll()
    const lines = logged.length
    await aggregator.refreshAll()
    assert.equal(logged.length, lines, 'nothing changed, nothing said')
    assert.equal(logged.filter((l) => l.level === 'error').length, 0)
    const h = await health()
    assert.equal(h.adapters.jenkins.rateLimitedUntil, null)
    assert.equal(h.auth.rejected, false)
  })

  test('a job that breaks after working keeps its last status, marked old', async () => {
    await aggregator.refreshAll()
    jenkins.modes.ok = 'broken'
    await aggregator.refreshAll()
    const s = await byId()
    assert.equal(s.ok.status, 'green')
    assert.equal(s.ok.stale, true)
    assert.match(s.ok.error, /502/)
    assert.equal(s.red.stale, undefined)
  })
})

describe('one system\'s trouble stays its own', () => {
  test('Jenkins credentials revoked: its planets go old, GitHub and GitLab keep moving, degraded not down', async () => {
    await aggregator.refreshAll()
    jenkins.tokenValid = false
    github.red = true
    gitlab.red = true
    await aggregator.refreshAll()
    const s = await byId()
    assert.equal(s.ok.status, 'green')
    assert.equal(s.ok.stale, true)
    assert.equal(s.hub.status, 'red')
    assert.equal(s.lab.status, 'red')
    assert.equal(s.hub.stale, undefined)
    assert.equal(s.lab.stale, undefined)
    const h = await health()
    assert.equal(h.status, 'degraded')
    assert.equal(h.auth.adapter, 'jenkins')
    assert.match(h.reasons.join(' '), /Jenkins rejected the credentials/)
    assert.doesNotMatch(h.reasons.join(' '), /GitHub|GitLab/)
  })

  test('after a rejection, Jenkins is left alone until the retry', async () => {
    jenkins.tokenValid = false
    await aggregator.refreshAll()
    const after = jenkins.requests
    assert.ok(after > 0, 'it was asked the first time')
    await aggregator.refreshAll()
    assert.equal(jenkins.requests, after)
  })

  test('credentials fixed: Jenkins resumes by itself at the next retry, said once', async () => {
    jenkins.tokenValid = false
    await aggregator.refreshAll()
    jenkins.tokenValid = true
    clock += 5 * 60_000 + 1
    await aggregator.refreshAll()
    const s = await byId()
    assert.equal(s.ok.status, 'green')
    assert.equal(s.ok.stale, undefined)
    assert.equal((await health()).auth.rejected, false)
    assert.equal(logged.filter((l) => /Jenkins token accepted again/.test(l.text)).length, 1)
    assert.equal(logged.filter((l) => l.level === 'error').length, 1, 'the rejection was said once')
  })

  test('GitHub and GitLab rate limited: Jenkins keeps changing on screen', async () => {
    await aggregator.refreshAll()
    github.limited = true
    gitlab.limited = true
    jenkins.modes.ok = 'red'
    await aggregator.refreshAll()
    const s = await byId()
    assert.equal(s.ok.status, 'red')
    assert.equal(s.ok.stale, undefined)
    assert.equal(s.hub.stale, true)
    assert.equal(s.lab.stale, true)
  })

  test('Jenkins switched off altogether: the others are still refreshed, and the words name Jenkins', async () => {
    await aggregator.refreshAll()
    await stop(jenkins.server)
    github.red = true
    await aggregator.refreshAll()
    const s = await byId()
    assert.equal(s.hub.status, 'red')
    assert.equal(s.ok.status, 'green')
    assert.equal(s.ok.stale, true)
    assert.match(s.ok.error, /Jenkins request failed/)
    assert.equal((await health()).status, 'degraded')
  })

  test('a Jenkins that never answers delays a cycle by its timeout but does not stop it', async () => {
    for (const name of SITUATIONS) jenkins.modes[name] = 'hang'
    const started = Date.now()
    await aggregator.refreshAll()
    const s = await byId()
    assert.equal(s.hub.status, 'green')
    assert.equal(s.lab.status, 'green')
    assert.match(s.ok.error, /timed out after 300ms/)
    assert.ok(Date.now() - started < 5_000, 'bounded by the timeout, not unbounded')
  })
})
