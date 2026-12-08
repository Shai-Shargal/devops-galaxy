/**
 * The real server process (src/server.js), started the way an operator starts it, against a fake
 * GitHub. Covers what unit tests cannot: that the pieces are wired together, which interface it
 * listens on, and what an operator sees in the output. The child gets a minimal environment, so
 * neither the real backend/.env nor a real token can ever reach it.
 */

import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { makeRun, makeJob } from './helpers.js'
import { makeGlPipeline, makeGlJob } from './gitlabFixtures.js'
import { makeJenkinsJob, makeDescribe } from './jenkinsFixtures.js'

const BACKEND = fileURLToPath(new URL('..', import.meta.url))
const TOKEN = 'ghp_FAKE_TOKEN_FOR_PROCESS_TEST_0123456789'

let fake
let tmp
let servicesFile
let dist
let tokenFile
const children = new Set()

before(async () => {
  tmp = mkdtempSync(path.join(os.tmpdir(), 'galaxy-process-'))
  servicesFile = path.join(tmp, 'services.json')
  writeFileSync(servicesFile, JSON.stringify({
    services: [{ id: 'api', name: 'API', team: 'T', dataSource: 'github', dataSourceId: 'acme/api', workflow: 'ci.yml' }]
  }))
  dist = path.join(tmp, 'dist')
  mkdirSync(path.join(dist, 'assets'), { recursive: true })
  writeFileSync(path.join(dist, 'index.html'), '<!doctype html><title>Galaxy</title><div id="root"></div>')
  writeFileSync(path.join(dist, 'assets', 'app-1a2b3c.js'), 'console.log(1)')
  tokenFile = path.join(tmp, 'github_token')
  writeFileSync(tokenFile, `${TOKEN}\n`, { mode: 0o600 })
  const state = { tokenValid: true, requests: 0, lastAuth: null, run: null, delayMs: 0 }
  state.server = http.createServer((req, res) => {
    state.requests += 1
    if (req.headers.authorization) state.lastAuth = req.headers.authorization
    const send = (status, body) => {
      const write = () => {
        res.writeHead(status, { 'content-type': 'application/json' })
        res.end(JSON.stringify(body))
      }
      if (state.delayMs > 0) setTimeout(write, state.delayMs)
      else write()
    }
    if (req.headers.authorization && !state.tokenValid) return send(401, { message: 'Bad credentials' })
    if (req.url.includes('/jobs')) return send(200, { jobs: [makeJob({ name: 'Build' })] })
    send(200, { workflow_runs: [state.run ?? makeRun({ head_repository: { full_name: 'acme/api' } })] })
  })
  await new Promise((resolve) => state.server.listen(0, '127.0.0.1', resolve))
  state.url = `http://127.0.0.1:${state.server.address().port}`
  fake = state
})

after(async () => {
  for (const child of children) child.kill('SIGKILL')
  fake.server.closeAllConnections()
  await new Promise((resolve) => fake.server.close(resolve))
  rmSync(tmp, { recursive: true, force: true })
})

const freePort = () =>
  new Promise((resolve) => {
    const probe = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address()
      probe.close(() => resolve(port))
    })
  })

const until = async (check, what, timeoutMs = 10_000) => {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    try {
      const value = await check()
      if (value) return value
    } catch {
      // not up yet
    }
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

/** An env object where `undefined` means "not set" (spawn would turn it into the string "undefined"). */
const withoutUnset = (env) => Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined))

/** Start the backend like `npm start` does (without loading a .env file). */
async function startBackend(env = {}) {
  const port = await freePort()
  const child = spawn(process.execPath, ['src/server.js'], {
    cwd: BACKEND,
    env: withoutUnset({
      PATH: process.env.PATH,
      PORT: String(port),
      SERVICES_FILE: servicesFile,
      GITHUB_API_URL: fake.url,
      GITHUB_TOKEN: TOKEN,
      REFRESH_INTERVAL: '1000',
      ...env
    })
  })
  children.add(child)
  let output = ''
  child.stdout.on('data', (d) => (output += d))
  child.stderr.on('data', (d) => (output += d))
  const exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })))
  await until(() => /DevOps Galaxy API on/.test(output), 'the server to start')
  return {
    port,
    output: () => output,
    exited,
    child,
    health: async (host = '127.0.0.1') => (await fetch(`http://${host}:${port}/api/health`)).json(),
    stop: async () => {
      child.kill('SIGTERM')
      return exited
    }
  }
}

/** Start the backend expecting it to refuse: resolves with its exit code and everything it printed. */
function startExpectingFailure(env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['src/server.js'], {
      cwd: BACKEND,
      env: withoutUnset({ PATH: process.env.PATH, PORT: '0', SERVICES_FILE: servicesFile, GITHUB_API_URL: fake.url, ...env })
    })
    children.add(child)
    let output = ''
    child.stdout.on('data', (d) => (output += d))
    child.stderr.on('data', (d) => (output += d))
    child.once('exit', (code) => resolve({ code, output }))
  })
}

describe('which interface it listens on', () => {
  test('by default only the loopback one: the log says so, and another interface of this machine is refused', async () => {
    const backend = await startBackend()
    try {
      assert.match(backend.output(), /API on http:\/\/127\.0\.0\.1:\d+/)
      assert.ok(!/NO authentication/.test(backend.output()), 'no warning needed when only this machine can connect')
      assert.equal((await backend.health()).githubAuthenticated, true)

      const external = Object.values(os.networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal)
      if (external) {
        await assert.rejects(backend.health(external.address), (err) => {
          assert.equal(err.cause?.code, 'ECONNREFUSED', 'connecting on a non-loopback address must be refused')
          return true
        })
      }
    } finally {
      await backend.stop()
    }
  })

  test('HOST=0.0.0.0 opens it up, and the output warns that the API has no authentication', async () => {
    const backend = await startBackend({ HOST: '0.0.0.0' })
    try {
      await until(() => /NO authentication/.test(backend.output()), 'the exposure warning')
      assert.match(backend.output(), /HOST=0\.0\.0\.0/)
      assert.equal((await backend.health()).services, 1)
    } finally {
      await backend.stop()
    }
  })
})

describe('what an operator sees', () => {
  test('a healthy start: health becomes ok, ready is 200, and SIGTERM exits cleanly (code 0)', async () => {
    fake.tokenValid = true
    const backend = await startBackend()
    const h = await until(async () => {
      const body = await backend.health()
      return body.status === 'ok' && body
    }, 'health to become ok')
    assert.equal(h.counts.fresh, 1)
    assert.equal((await fetch(`http://127.0.0.1:${backend.port}/api/health/ready`)).status, 200)
    assert.equal((await fetch(`http://127.0.0.1:${backend.port}/api/health/live`)).status, 200)
    const { code } = await backend.stop()
    assert.equal(code, 0)
  })

  test('a rejected token: health says down and why, ready is 503, the output has one clear error and never the token', async () => {
    fake.tokenValid = false
    const backend = await startBackend()
    try {
      const h = await until(async () => {
        const body = await backend.health()
        return body.status === 'down' && body
      }, 'health to become down')
      assert.equal(h.auth.rejected, true)
      assert.match(h.reasons[0], /GITHUB_TOKEN/)
      assert.equal((await fetch(`http://127.0.0.1:${backend.port}/api/health/ready`)).status, 503)
      assert.equal((await fetch(`http://127.0.0.1:${backend.port}/api/health/live`)).status, 200, 'the process itself is fine')

      // let several refresh intervals (1 s each) pass: the backoff must keep it to one line and few requests
      const requestsThen = fake.requests
      await new Promise((resolve) => setTimeout(resolve, 3_500))
      assert.equal(fake.requests, requestsThen, 'backing off: no requests in the following 3.5 seconds')
      // the whole episode is two lines (the cause, and the status change it led to), however long it lasts
      const lines = backend.output().split('\n')
      const cause = lines.filter((l) => l.startsWith('[aggregator]') && /GITHUB_TOKEN/.test(l))
      const status = lines.filter((l) => l.startsWith('[health]'))
      assert.equal(cause.length, 1, cause.join('\n'))
      assert.equal(status.length, 1, status.join('\n'))
      assert.match(status[0], /starting -> down/)
      assert.ok(!backend.output().includes(TOKEN), 'the token never appears in the output')
    } finally {
      await backend.stop()
      fake.tokenValid = true
    }
  })
})

describe('wiring that no behaviour of the running process can show', () => {
  // With the adapter's request timeout, a stuck GitHub turns into an ERROR long before data is old enough
  // to be flagged by age alone, so a process test cannot tell whether server.js passed the refresh interval
  // on. Without it, health could not catch a refresh loop that stops with no error at all (the unit tests
  // prove the rule; this proves it is switched on). Same idea as the reduced-motion CSS guard: read the source.
  test('server.js tells the aggregator how often data is meant to be refreshed', () => {
    const source = readFileSync(path.join(BACKEND, 'src/server.js'), 'utf8')
    assert.match(source, /createPipelineAggregator\(\{[^}]*\brefreshIntervalMs:\s*config\.refreshIntervalMs\b[^}]*\}\)/)
  })
})

describe('serving the frontend', () => {
  test('STATIC_DIR serves the page and the runtime config from the same process as the API', async () => {
    const backend = await startBackend({ STATIC_DIR: dist, DATA_SOURCE: 'mock', PUBLIC_API_URL: '' })
    try {
      await until(() => /serving the frontend from/.test(backend.output()), 'the "serving the frontend" line')
      const page = await fetch(`http://127.0.0.1:${backend.port}/`)
      assert.equal(page.status, 200)
      assert.match(await page.text(), /id="root"/)
      const config = await (await fetch(`http://127.0.0.1:${backend.port}/config.js`)).text()
      assert.match(config, /"dataSource":"mock"/)
      assert.equal((await fetch(`http://127.0.0.1:${backend.port}/api/health/live`)).status, 200)
    } finally {
      await backend.stop()
    }
  })

  test('without STATIC_DIR it is an API only, as in development', async () => {
    const backend = await startBackend()
    try {
      assert.ok(!/serving the frontend/.test(backend.output()))
      assert.equal((await fetch(`http://127.0.0.1:${backend.port}/`)).status, 404)
    } finally {
      await backend.stop()
    }
  })

  test('a STATIC_DIR with no index.html stops the start, with a message that says what to do', async () => {
    const { code, output } = await startExpectingFailure({ STATIC_DIR: tmp })
    assert.notEqual(code, 0)
    assert.match(output, /STATIC_DIR/)
    assert.match(output, /index\.html/)
  })
})

describe('the token from a file (Docker secrets)', () => {
  test('GITHUB_TOKEN_FILE is read and used, the output says where it came from, and never the token itself', async () => {
    fake.tokenValid = true
    fake.lastAuth = null
    const backend = await startBackend({ GITHUB_TOKEN: undefined, GITHUB_TOKEN_FILE: tokenFile })
    try {
      await until(() => fake.lastAuth, 'the first request to GitHub')
      assert.equal(fake.lastAuth, `Bearer ${TOKEN}`, 'the token from the file is what GitHub received')
      assert.match(backend.output(), /GitHub token loaded from GITHUB_TOKEN_FILE/)
      assert.equal((await backend.health()).githubAuthenticated, true)
      assert.ok(!backend.output().includes(TOKEN), 'the token never appears in the output')
    } finally {
      await backend.stop()
    }
  })

  test('with GITHUB_TOKEN the output says that instead; with neither, it warns about the 60 requests/hour', async () => {
    const withEnv = await startBackend()
    try {
      assert.match(withEnv.output(), /GitHub token loaded from GITHUB_TOKEN\b(?!_FILE)/)
      assert.ok(!withEnv.output().includes(TOKEN))
    } finally {
      await withEnv.stop()
    }
    const without = await startBackend({ GITHUB_TOKEN: undefined })
    try {
      assert.match(without.output(), /60 requests\/hour/)
      assert.equal((await without.health()).githubAuthenticated, false)
    } finally {
      await without.stop()
    }
  })

  test('a token file that cannot be read stops the start, naming the setting, and prints no secret', async () => {
    const { code, output } = await startExpectingFailure({ GITHUB_TOKEN: TOKEN, GITHUB_TOKEN_FILE: path.join(tmp, 'missing') })
    assert.notEqual(code, 0)
    assert.match(output, /GITHUB_TOKEN_FILE/)
    assert.ok(!output.includes(TOKEN), 'not even the (unused) environment token is echoed')
  })
})

describe('what the list tells the browser about warming up and stuck runs (the real process)', () => {
  const listOf = async (backend) =>
    (await fetch(`http://127.0.0.1:${backend.port}/api/services?include=pipeline`)).json()

  test('says warmingUp until the first refresh has finished, then stops', async () => {
    fake.delayMs = 700
    const backend = await startBackend()
    try {
      const early = await listOf(backend)
      assert.equal(early.warmingUp, true)
      assert.equal(early.services[0].unknownReason, 'not_fetched')
      const late = await until(async () => {
        const body = await listOf(backend)
        return body.warmingUp === false && body
      }, 'the first refresh to finish')
      assert.equal(late.services[0].status, 'green')
      assert.equal('unknownReason' in late.services[0], false)
    } finally {
      fake.delayMs = 0
      await backend.stop()
    }
  })

  test('STUCK_AFTER_MINUTES decides when a queued run is stuck', async () => {
    const tenMinutesAgo = new Date(Date.now() - 10 * 60_000).toISOString()
    fake.run = makeRun({
      status: 'queued',
      conclusion: null,
      run_started_at: tenMinutesAgo,
      created_at: tenMinutesAgo,
      head_repository: { full_name: 'acme/api' }
    })
    const strict = await startBackend({ STUCK_AFTER_MINUTES: '5' })
    const lenient = await startBackend()
    try {
      const stuck = await until(async () => {
        const body = await listOf(strict)
        return body.services[0].pipeline && body
      }, 'a pipeline from the strict backend')
      const p = stuck.services[0].pipeline
      assert.equal(p.runState, 'queued')
      assert.equal(p.stuck, true)
      assert.ok(p.activeForSeconds >= 600 && p.activeForSeconds < 700, `activeForSeconds ${p.activeForSeconds}`)

      const calm = await until(async () => {
        const body = await listOf(lenient)
        return body.services[0].pipeline && body
      }, 'a pipeline from the default backend')
      assert.equal(calm.services[0].pipeline.stuck, false, 'ten minutes is well inside the 60-minute default')
    } finally {
      fake.run = null
      await strict.stop()
      await lenient.stop()
    }
  })

  test('a bad STUCK_AFTER_MINUTES stops the server with a message that names it', async () => {
    const port = await freePort()
    const child = spawn(process.execPath, ['src/server.js'], {
      cwd: BACKEND,
      env: { PATH: process.env.PATH, PORT: String(port), SERVICES_FILE: servicesFile, STUCK_AFTER_MINUTES: '2' }
    })
    let output = ''
    child.stderr.on('data', (d) => (output += d))
    // A server that wrongly STARTS never exits: fail after a few seconds, and do not leave it running
    const code = await Promise.race([
      new Promise((resolve) => child.once('exit', resolve)),
      new Promise((resolve) => setTimeout(() => resolve('still running'), 5000))
    ])
    child.kill('SIGKILL')
    assert.notEqual(code, 'still running', 'the server started with STUCK_AFTER_MINUTES=2')
    assert.notEqual(code, 0)
    assert.match(output, /STUCK_AFTER_MINUTES/)
  })
})

describe('GitHub and GitLab in one server', () => {
  const GITLAB_TOKEN = 'glpat-FAKE_TOKEN_FOR_PROCESS_TEST'
  let gitlab
  let both
  let gitlabOnly

  before(async () => {
    gitlab = { seen: [], tokenValid: true }
    gitlab.server = http.createServer((req, res) => {
      gitlab.seen.push({ url: req.url, auth: req.headers.authorization ?? null })
      const send = (status, body) => {
        res.writeHead(status, { 'content-type': 'application/json' })
        res.end(JSON.stringify(body))
      }
      if (!gitlab.tokenValid) return send(401, { message: '401 Unauthorized' })
      if (req.url.includes('/jobs')) return send(200, [makeGlJob()])
      send(200, [makeGlPipeline()])
    })
    await new Promise((resolve) => gitlab.server.listen(0, '127.0.0.1', resolve))
    gitlab.url = `http://127.0.0.1:${gitlab.server.address().port}/api/v4`

    const gitlabService = { id: 'web', name: 'Web', team: 'T', dataSource: 'gitlab', dataSourceId: 'acme/platform/web' }
    both = path.join(tmp, 'both.json')
    writeFileSync(both, JSON.stringify({
      services: [{ id: 'api', name: 'API', team: 'T', dataSource: 'github', dataSourceId: 'acme/api', workflow: 'ci.yml' }, gitlabService]
    }))
    gitlabOnly = path.join(tmp, 'gitlab-only.json')
    writeFileSync(gitlabOnly, JSON.stringify({ services: [gitlabService] }))
  })

  after(async () => {
    gitlab.server.closeAllConnections()
    await new Promise((resolve) => gitlab.server.close(resolve))
  })

  const list = async (backend) => (await fetch(`http://127.0.0.1:${backend.port}/api/services`)).json()
  const allGreen = (backend, count) => () =>
    list(backend).then((body) => body.services.filter((s) => s.status === 'green').length === count && body)

  test('both are served, and each token goes only to its own system', async () => {
    gitlab.seen = []
    fake.lastAuth = null
    const backend = await startBackend({ SERVICES_FILE: both, GITLAB_API_URL: gitlab.url, GITLAB_TOKEN })
    try {
      const body = await until(allGreen(backend, 2), 'both services green')
      assert.equal(body.services.find((s) => s.id === 'web').repository, `${gitlab.url.replace('/api/v4', '')}/acme/platform/web`)
      assert.ok(gitlab.seen.length > 0)
      assert.ok(gitlab.seen.every((r) => r.auth === `Bearer ${GITLAB_TOKEN}`), 'GitLab gets the GitLab token')
      assert.equal(fake.lastAuth, `Bearer ${TOKEN}`, 'GitHub gets the GitHub token')
      assert.match(backend.output(), /GitLab token loaded from GITLAB_TOKEN/)
      assert.ok(!backend.output().includes(GITLAB_TOKEN), 'and the token itself is never printed')
      const health = await backend.health()
      assert.deepEqual(Object.keys(health.adapters).sort(), ['github', 'gitlab'])
      assert.deepEqual(Object.keys(health.upstream).sort(), ['github', 'gitlab'])
    } finally {
      await backend.stop()
    }
  })

  test('a rejected GitLab token leaves GitHub live: degraded, naming GitLab and its setting', async () => {
    gitlab.tokenValid = false
    const backend = await startBackend({ SERVICES_FILE: both, GITLAB_API_URL: gitlab.url, GITLAB_TOKEN })
    try {
      const health = await until(async () => {
        const h = await backend.health()
        return h.status !== 'starting' && h
      }, 'the first refresh')
      assert.equal(health.status, 'degraded')
      assert.equal(health.auth.adapter, 'gitlab')
      assert.match(health.reasons.join(' '), /GitLab rejected the token.*GITLAB_TOKEN/)
      const body = await list(backend)
      assert.equal(body.services.find((s) => s.id === 'api').status, 'green')
      assert.equal(body.services.find((s) => s.id === 'web').status, 'unknown')
    } finally {
      gitlab.tokenValid = true
      await backend.stop()
    }
  })

  test('GitLab only, no tokens: refreshes every 30 s, with no warning about GitHub', async () => {
    gitlab.seen = []
    const backend = await startBackend({
      SERVICES_FILE: gitlabOnly,
      GITLAB_API_URL: gitlab.url,
      GITHUB_TOKEN: undefined,
      REFRESH_INTERVAL: undefined
    })
    try {
      await until(allGreen(backend, 1), 'the GitLab service green')
      assert.match(backend.output(), /refresh every 30s/)
      assert.doesNotMatch(backend.output(), /No GitHub token/)
      assert.match(backend.output(), /No GitLab token.*public projects/)
      assert.ok(gitlab.seen.every((r) => r.auth === null), 'nothing to send, nothing sent')
    } finally {
      await backend.stop()
    }
  })

  test('with no GitLab services and no GitLab token, GitLab does not appear in health at all', async () => {
    const backend = await startBackend()
    try {
      const health = await until(async () => {
        const h = await backend.health()
        return h.status === 'ok' && h
      }, 'ok')
      assert.deepEqual(Object.keys(health.upstream), ['github'])
      assert.deepEqual(Object.keys(health.adapters), ['github'])
      assert.doesNotMatch(backend.output(), /GitLab/)
    } finally {
      await backend.stop()
    }
  })
})

describe('Jenkins in the same server', () => {
  const USER = 'ci-reader'
  const JENKINS_TOKEN = 'jenkins-FAKE_TOKEN_FOR_PROCESS_TEST'
  const BASIC = Buffer.from(`${USER}:${JENKINS_TOKEN}`).toString('base64')
  let jenkins
  let both
  let jenkinsOnly

  before(async () => {
    jenkins = { seen: [], tokenValid: true }
    jenkins.server = http.createServer((req, res) => {
      jenkins.seen.push({ url: req.url, auth: req.headers.authorization ?? null })
      const send = (status, body) => {
        res.writeHead(status, { 'content-type': 'application/json' })
        res.end(JSON.stringify(body))
      }
      if (!jenkins.tokenValid) return send(401, 'no')
      send(200, req.url.endsWith('/wfapi/describe') ? makeDescribe() : makeJenkinsJob())
    })
    await new Promise((resolve) => jenkins.server.listen(0, '127.0.0.1', resolve))
    jenkins.url = `http://127.0.0.1:${jenkins.server.address().port}`

    const jenkinsService = { id: 'batch', name: 'Batch', team: 'T', dataSource: 'jenkins', dataSourceId: 'team/batch' }
    both = path.join(tmp, 'with-jenkins.json')
    writeFileSync(both, JSON.stringify({
      services: [{ id: 'api', name: 'API', team: 'T', dataSource: 'github', dataSourceId: 'acme/api', workflow: 'ci.yml' }, jenkinsService]
    }))
    jenkinsOnly = path.join(tmp, 'jenkins-only.json')
    writeFileSync(jenkinsOnly, JSON.stringify({ services: [jenkinsService] }))
  })

  after(async () => {
    jenkins.server.closeAllConnections()
    await new Promise((resolve) => jenkins.server.close(resolve))
  })

  const list = async (backend) => (await fetch(`http://127.0.0.1:${backend.port}/api/services`)).json()
  const allGreen = (backend, count) => () =>
    list(backend).then((body) => body.services.filter((s) => s.status === 'green').length === count && body)
  const credentials = { JENKINS_USER: USER, JENKINS_TOKEN }

  test('is served next to GitHub; credentials go only to Jenkins and are never printed', async () => {
    jenkins.seen = []
    fake.lastAuth = null
    const backend = await startBackend({ SERVICES_FILE: both, JENKINS_URL: jenkins.url, ...credentials })
    try {
      await until(allGreen(backend, 2), 'both services green')
      assert.ok(jenkins.seen.length > 0)
      assert.ok(jenkins.seen.every((r) => r.auth === `Basic ${BASIC}`), 'Jenkins gets the Jenkins credentials')
      assert.equal(fake.lastAuth, `Bearer ${TOKEN}`, 'GitHub gets the GitHub token')
      assert.match(backend.output(), /Jenkins credentials loaded from JENKINS_TOKEN/)
      assert.ok(!backend.output().includes(JENKINS_TOKEN) && !backend.output().includes(BASIC), 'never printed, plain or encoded')
      const health = await backend.health()
      assert.deepEqual(Object.keys(health.adapters).sort(), ['github', 'jenkins'])
      assert.deepEqual(Object.keys(health.upstream).sort(), ['github', 'jenkins'])
    } finally {
      await backend.stop()
    }
  })

  test('rejected credentials leave GitHub live: degraded, naming Jenkins and its settings', async () => {
    jenkins.tokenValid = false
    const backend = await startBackend({ SERVICES_FILE: both, JENKINS_URL: jenkins.url, ...credentials })
    try {
      const health = await until(async () => {
        const h = await backend.health()
        return h.status !== 'starting' && h
      }, 'the first refresh')
      assert.equal(health.status, 'degraded')
      assert.equal(health.auth.adapter, 'jenkins')
      assert.match(health.reasons.join(' '), /Jenkins rejected the credentials.*JENKINS_TOKEN/)
      const body = await list(backend)
      assert.equal(body.services.find((s) => s.id === 'api').status, 'green')
      assert.equal(body.services.find((s) => s.id === 'batch').status, 'unknown')
    } finally {
      jenkins.tokenValid = true
      await backend.stop()
    }
  })

  test('Jenkins only, no credentials: refreshes every 30 s and says it is reading anonymously', async () => {
    jenkins.seen = []
    const backend = await startBackend({
      SERVICES_FILE: jenkinsOnly,
      JENKINS_URL: jenkins.url,
      GITHUB_TOKEN: undefined,
      REFRESH_INTERVAL: undefined
    })
    try {
      await until(allGreen(backend, 1), 'the Jenkins service green')
      assert.match(backend.output(), /refresh every 30s/)
      assert.doesNotMatch(backend.output(), /No GitHub token/)
      assert.match(backend.output(), /No Jenkins credentials.*anonymous/)
      assert.ok(jenkins.seen.every((r) => r.auth === null))
    } finally {
      await backend.stop()
    }
  })

  test('a Jenkins service without JENKINS_URL refuses to start, saying what to set', async () => {
    const { code, output } = await startExpectingFailure({ SERVICES_FILE: jenkinsOnly })
    assert.notEqual(code, 0)
    assert.match(output, /service "batch".*JENKINS_URL/)
  })

  test('with no Jenkins services, Jenkins does not appear at all, even when it is configured', async () => {
    jenkins.seen = []
    const backend = await startBackend({ JENKINS_URL: jenkins.url, ...credentials })
    try {
      const health = await until(async () => {
        const h = await backend.health()
        return h.status === 'ok' && h
      }, 'ok')
      assert.deepEqual(Object.keys(health.adapters), ['github'])
      assert.doesNotMatch(backend.output(), /Jenkins/)
      assert.equal(jenkins.seen.length, 0)
    } finally {
      await backend.stop()
    }
  })
})
