/**
 * A CI system that hangs must not delay another's refreshes. Real adapters, aggregator, scheduler and app
 * over real HTTP: a fake GitHub that answers, and a fake GitLab that accepts requests and never replies.
 * The GitLab services are listed FIRST and are many more than one pool holds.
 */

import { test, describe, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { createApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import { createPipelineAggregator } from '../src/services/pipelineAggregator.js'
import { createServiceRegistry } from '../src/services/serviceRegistry.js'
import { createScheduler } from '../src/services/dataRefresh.js'
import { createAdapterRegistry } from '../src/adapters/adapterRegistry.js'
import { createGithubAdapter } from '../src/adapters/githubAdapter.js'
import { createGitlabAdapter } from '../src/adapters/gitlabAdapter.js'
import { makeService, makeRun, makeJob, silentLogger } from './helpers.js'
import { makeGlPipeline, makeGlJob } from './gitlabFixtures.js'

const HUNG = 20
const POOL = 5

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** Poll until `check` is true; fails with `what` after `ms`. */
async function until(check, what, ms = 2_000) {
  const deadline = Date.now() + ms
  while (!(await check())) {
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${what}`)
    await sleep(10)
  }
}

async function listen(handler) {
  const server = http.createServer(handler)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { server, url: `http://127.0.0.1:${server.address().port}` }
}

const stop = async (server) => {
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))
}

const json = (res, body) => {
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

/** A fake GitHub whose latest run is green or red; `refreshes` counts how often the run list was asked for. */
async function startGithub() {
  const state = { red: false, refreshes: 0 }
  const server = await listen((req, res) => {
    if (req.url.includes('/jobs')) return json(res, { jobs: [makeJob()] })
    state.refreshes += 1
    const run = makeRun({
      id: state.red ? 2 : 1,
      conclusion: state.red ? 'failure' : 'success',
      head_repository: { full_name: 'acme/api' }
    })
    json(res, { workflow_runs: [run] })
  })
  return Object.assign(state, server)
}

/** A fake GitLab that is fine until `hang` is set; then it takes the request and says nothing. */
async function startGitlab() {
  const state = { hang: true, requests: 0 }
  const server = await listen((req, res) => {
    state.requests += 1
    if (state.hang) return
    json(res, req.url.includes('/jobs') ? [makeGlJob({ status: 'success' })] : [makeGlPipeline({ status: 'success' })])
  })
  return Object.assign(state, server)
}

let github
let gitlab
let api
let base
let pending

beforeEach(async () => {
  github = await startGithub()
  gitlab = await startGitlab()
  pending = []
})

afterEach(async () => {
  // Cutting GitLab off ends the hung requests, so every refresh that was started can finish
  await Promise.all([stop(github.server), stop(gitlab.server)])
  await Promise.all(pending)
  if (api) await stop(api)
  api = undefined
})

async function build({ timeoutMs }) {
  const registry = createServiceRegistry([
    ...Array.from({ length: HUNG }, (_, i) =>
      makeService({ id: `lab${i}`, dataSource: 'gitlab', dataSourceId: `acme/platform/p${i}` })
    ),
    makeService({ id: 'hub', dataSourceId: 'acme/api' })
  ])
  const aggregator = createPipelineAggregator({
    registry,
    adapters: createAdapterRegistry([
      createGithubAdapter({ apiUrl: github.url, token: 'gh-test' }),
      createGitlabAdapter({ apiUrl: `${gitlab.url}/api/v4`, token: 'gl-test', timeoutMs })
    ]),
    logger: silentLogger
  })
  const app = createApp({ config: loadConfig({}), registry, aggregator, logger: silentLogger })
  await new Promise((resolve) => {
    api = app.listen(0, '127.0.0.1', resolve)
  })
  base = `http://127.0.0.1:${api.address().port}`
  const refresh = () => {
    const done = aggregator.refreshAll()
    pending.push(done)
    return done
  }
  return { aggregator, refresh }
}

const list = async () => (await fetch(`${base}/api/services?include=pipeline`)).json()
const health = async () => (await fetch(`${base}/api/health`)).json()
const hub = async () => (await list()).services.find((service) => service.id === 'hub')

describe('many services of one system hang', () => {
  test('GitHub is refreshed on schedule, cycle after cycle, and the hung system is not piled on', async () => {
    const { refresh } = await build({ timeoutMs: 30_000 })
    const scheduler = createScheduler({ refresh, intervalMs: 50, logger: silentLogger })
    scheduler.start()
    try {
      await until(() => github.refreshes >= 4, 'four GitHub refreshes')
    } finally {
      scheduler.stop()
    }
    assert.equal(gitlab.requests, POOL, 'one pool of hung requests, however many cycles went by')
    assert.equal((await hub()).status, 'green')

    // GitLab has not finished once: still warming up, though GitHub's planet already has its status
    assert.equal((await list()).warmingUp, true)
    assert.equal((await health()).status, 'starting')

    github.red = true
    refresh()
    await until(async () => (await hub()).status === 'red', 'the change at GitHub to show')
  })

  test('after a good start, the next cycles still reach GitHub while the hung refresh runs its timeouts', async () => {
    gitlab.hang = false
    const { refresh } = await build({ timeoutMs: 500 })
    await refresh()
    const warm = (await health()).lastRefreshAt
    assert.ok(warm)

    gitlab.hang = true
    let slowDone = false
    refresh().then(() => (slowDone = true)) // 20 hung projects, 5 at a time: four timeouts, about 2 s

    for (const red of [true, false, true]) {
      github.red = red
      refresh()
      await until(async () => (await hub()).status === (red ? 'red' : 'green'), `GitHub to turn ${red ? 'red' : 'green'}`, 500)
    }
    assert.equal(slowDone, false, 'all of that happened inside the one slow refresh')
    assert.equal((await health()).lastRefreshAt, warm, 'not every system has finished since')

    await until(() => slowDone, 'the hung refresh to give up', 5_000)
    const after = await health()
    assert.ok(after.lastRefreshAt > warm)
    assert.equal(after.status, 'degraded')
    const lab = (await list()).services.find((service) => service.id === 'lab19')
    assert.equal(lab.status, 'green', 'last known status is kept')
    assert.equal(lab.stale, true)
    assert.match(lab.error, /GitLab request failed: timed out after 500ms/)
  })
})
