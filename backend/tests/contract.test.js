/**
 * The contract between the backend and the frontend, pinned in a file.
 *
 * The REAL path produces the response (a fake GitHub, GitLab and Jenkins behind the real adapters,
 * aggregator and Express app, on a fixed clock) and it is compared with the checked-in golden file in /contract. The
 * frontend test (frontend/src/services/contract.test.ts) reads the same file and maps it. So a change
 * to what the API sends fails here until the golden file is regenerated, and the regenerated diff is
 * what the frontend then has to cope with: the two sides cannot drift apart unnoticed.
 *
 * Regenerate on purpose:  npm run contract:update   (then review the diff of /contract)
 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { createApp } from '../src/app.js'
import { createGithubAdapter } from '../src/adapters/githubAdapter.js'
import { createGitlabAdapter } from '../src/adapters/gitlabAdapter.js'
import { createJenkinsAdapter } from '../src/adapters/jenkinsAdapter.js'
import { createAdapterRegistry } from '../src/adapters/adapterRegistry.js'
import { createPipelineAggregator } from '../src/services/pipelineAggregator.js'
import { createServiceRegistry } from '../src/services/serviceRegistry.js'
import { makeRun, makeJob, makeService, jsonResponse, silentLogger } from './helpers.js'
import { makeGlPipeline, makeGlJob } from './gitlabFixtures.js'
import { makeBuild, makeJenkinsJob, makeMultibranch, makeStage, makeDescribe, T0 } from './jenkinsFixtures.js'

const CONTRACT_DIR = fileURLToPath(new URL('../../contract/', import.meta.url))
const NOW = Date.parse('2026-09-04T12:00:00Z')
const REFRESH_MS = 30_000
const ago = (minutes) => new Date(NOW - minutes * 60_000).toISOString()

const jobsFor = (conclusion = 'success') => [
  makeJob({ name: 'Build' }),
  makeJob({ name: 'Test', conclusion }),
  makeJob({ name: 'Deploy', conclusion: conclusion === 'success' ? 'success' : 'skipped' })
]

/** One entry per situation a planet can be in. `runs` -> the run list; `jobs` -> its jobs; 404 and 502 are errors. */
const SCENARIOS = {
  ok: { runs: () => [makeRun({ id: 11 })], jobs: () => jobsFor() },
  failing: { runs: () => [makeRun({ id: 12, conclusion: 'failure' })], jobs: () => jobsFor('failure') },
  running: {
    runs: () => [makeRun({ id: 13, status: 'in_progress', conclusion: null, run_started_at: ago(2), created_at: ago(2) })],
    jobs: () => [makeJob({ name: 'Build' }), makeJob({ name: 'Test', status: 'in_progress', conclusion: null, completed_at: null })]
  },
  'queued-stuck': {
    runs: () => [makeRun({ id: 14, status: 'queued', conclusion: null, run_started_at: ago(180), created_at: ago(180) })],
    jobs: () => []
  },
  waiting: {
    runs: () => [makeRun({ id: 15, status: 'waiting', conclusion: null, run_started_at: ago(10), created_at: ago(10) })],
    jobs: () => []
  },
  'no-runs': { runs: () => [], jobs: () => [] },
  gone: { status: 404 },
  flaky: { runs: () => [makeRun({ id: 16, conclusion: 'failure' })], jobs: () => jobsFor('failure'), failAfter: 1 }
}

const DEPENDENCIES = { ok: ['failing'], 'queued-stuck': ['ok'], waiting: ['ok', 'failing'] }

/** A failed GitLab pipeline: the same situation as "failing", from the other system. */
const gitlabFetch = async (url) =>
  new URL(url).pathname.endsWith('/jobs')
    ? jsonResponse([
        makeGlJob({ name: 'compile', stage: 'build' }),
        makeGlJob({ id: 2, name: 'unit', stage: 'test', status: 'failed' }),
        makeGlJob({ id: 3, name: 'ship', stage: 'deploy', status: 'skipped', started_at: null, finished_at: null })
      ])
    : jsonResponse([makeGlPipeline({ status: 'failed' })])

/**
 * A fake Jenkins with two jobs: "api", a multibranch Pipeline whose main branch failed at its tests,
 * and "nightly", a freestyle job with no stage view.
 */
const jenkinsFetch = async (url) => {
  const { pathname } = new URL(url)
  if (pathname === '/job/team/job/api/api/json') return jsonResponse(makeMultibranch())
  if (pathname === '/job/team/job/nightly/api/json') return jsonResponse(makeJenkinsJob([makeBuild({ number: 7 })]))
  if (pathname === '/job/team/job/api/job/main/api/json') return jsonResponse(makeJenkinsJob([makeBuild({ result: 'FAILURE' })]))
  if (pathname === '/job/team/job/api/job/main/42/wfapi/describe') {
    return jsonResponse(makeDescribe([
      makeStage({ name: 'Build', start: T0 }),
      makeStage({ name: 'Test', status: 'FAILED', start: T0 + 60_000 }),
      makeStage({ name: 'Deploy', status: 'NOT_EXECUTED', start: 0, duration: 0 })
    ]))
  }
  return jsonResponse('not found', { status: 404 })
}

/** A fake GitHub as a `fetch`: answers by repository, so the real adapter does all the talking. */
function fakeGithub() {
  const calls = {}
  return async (url) => {
    const u = new URL(url)
    const repo = u.pathname.split('/')[3]
    const scenario = SCENARIOS[repo]
    if (!scenario) return jsonResponse({ message: 'Not Found' }, { status: 404 })
    if (u.pathname.endsWith('/jobs')) return jsonResponse({ jobs: scenario.jobs() })
    calls[repo] = (calls[repo] ?? 0) + 1
    if (scenario.status) return jsonResponse({ message: 'Not Found' }, { status: scenario.status })
    if (scenario.failAfter !== undefined && calls[repo] > scenario.failAfter) {
      return jsonResponse({ message: 'Bad gateway' }, { status: 502 })
    }
    return jsonResponse({ workflow_runs: scenario.runs().map((run) => ({ ...run, head_repository: { full_name: `acme/${repo}` } })) })
  }
}

function build() {
  const now = () => new Date(NOW)
  const registry = createServiceRegistry([
    ...Object.keys(SCENARIOS).map((id) =>
      makeService({ id, name: id, dataSourceId: `acme/${id}`, dependsOn: DEPENDENCIES[id] ?? [] })
    ),
    makeService({
      id: 'on-gitlab',
      name: 'on-gitlab',
      dataSource: 'gitlab',
      dataSourceId: 'acme/platform/api',
      repository: 'https://gitlab.com/acme/platform/api'
    }),
    makeService({ id: 'on-jenkins', name: 'on-jenkins', dataSource: 'jenkins', dataSourceId: 'team/api', repository: 'https://example.com/acme/api' }),
    makeService({ id: 'jenkins-freestyle', name: 'jenkins-freestyle', dataSource: 'jenkins', dataSourceId: 'team/nightly', repository: '' })
  ])
  const adapters = createAdapterRegistry([
    createGithubAdapter({ token: 'ghp_FAKE', apiUrl: 'http://github.test', fetchImpl: fakeGithub(), now }),
    createGitlabAdapter({ token: 'glpat-FAKE', apiUrl: 'http://gitlab.test/api/v4', fetchImpl: gitlabFetch, now }),
    createJenkinsAdapter({ url: 'http://jenkins.test', user: 'ci', token: 'FAKE', fetchImpl: jenkinsFetch, now })
  ])
  const aggregator = createPipelineAggregator({ registry, adapters, now, logger: silentLogger, refreshIntervalMs: REFRESH_MS })
  const app = createApp({ config: { corsOrigins: [], githubToken: 'ghp_FAKE', refreshIntervalMs: REFRESH_MS, stuckAfterMs: 60 * 60_000 }, registry, aggregator, logger: silentLogger, now: () => NOW })
  return { app, aggregator }
}

async function listOf(app) {
  const server = app.listen(0, '127.0.0.1')
  await new Promise((resolve) => server.once('listening', resolve))
  try {
    return await (await fetch(`http://127.0.0.1:${server.address().port}/api/services?include=pipeline`)).json()
  } finally {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  }
}

function checkAgainstGolden(file, actual) {
  const target = path.join(CONTRACT_DIR, file)
  const text = `${JSON.stringify(actual, null, 2)}\n`
  if (process.env.UPDATE_GOLDEN === '1') {
    mkdirSync(CONTRACT_DIR, { recursive: true })
    writeFileSync(target, text)
    return
  }
  let golden
  try {
    golden = readFileSync(target, 'utf8')
  } catch {
    assert.fail(`contract/${file} does not exist: run "npm run contract:update" and review it`)
  }
  assert.deepEqual(
    JSON.parse(text),
    JSON.parse(golden),
    `what the API sends has changed. If that is intended, run "npm run contract:update" in backend/, review the diff of contract/, and make sure the frontend still copes (frontend/src/services/contract.test.ts)`
  )
}

describe('the API response, as the frontend receives it', () => {
  test('before the first refresh (warming up) matches contract/services.warming.golden.json', async () => {
    const { app } = build()
    checkAgainstGolden('services.warming.golden.json', await listOf(app))
  })

  test('after refreshes, in every situation a planet can be in, matches contract/services.golden.json', async () => {
    const { app, aggregator } = build()
    await aggregator.refreshAll()
    await aggregator.refreshAll() // the second one fails for "flaky": its data is now stale
    checkAgainstGolden('services.golden.json', await listOf(app))
  })

  test('GitLab and Jenkins services are sent in exactly the shape of a GitHub one (the frontend needs no second path)', () => {
    const { services } = JSON.parse(readFileSync(path.join(CONTRACT_DIR, 'services.golden.json'), 'utf8'))
    const github = services.find((s) => s.id === 'failing')
    const others = ['on-gitlab', 'on-jenkins'].map((id) => services.find((s) => s.id === id))
    const shape = (value) =>
      value && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(Object.keys(value).sort().map((k) => [k, shape(value[k])]))
        : Array.isArray(value)
          ? value.slice(0, 1).map(shape)
          : typeof value
    // A step that never ran has no times on GitLab; GitHub's fake gives every job some
    const ran = (s) => ({ ...s, pipeline: { ...s.pipeline, stages: { build: s.pipeline.stages.build }, jobs: s.pipeline.jobs.slice(0, 1) } })
    for (const other of others) assert.deepEqual(shape(ran(other)), shape(ran(github)), other.id)
  })

  test('no commit author email anywhere in the golden file (the API is unauthenticated)', () => {
    for (const file of ['services.golden.json', 'services.warming.golden.json']) {
      const text = readFileSync(path.join(CONTRACT_DIR, file), 'utf8')
      assert.ok(!/email/i.test(text), `${file} mentions an email`)
      assert.ok(!text.includes('@example.com'), `${file} contains an address`)
    }
  })
})
