/// <reference types="node" />
/**
 * The frontend's half of the contract test. It maps the JSON the REAL backend produced (the
 * checked-in golden files in /contract, compared against the backend's actual output by
 * backend/tests/contract.test.js) and asserts what each planet ends up saying. Hand-built fixtures
 * only prove the mapper against what someone remembered the API looks like; this proves it against
 * what the API sends.
 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { mapApiServices, computeFreshness } from './apiMapper.ts'
import { planetStateFor } from '../utils/planetState.ts'
import { pickPollInterval, WARMING_POLL_MS } from '../utils/pollInterval.ts'
import { stageNote, isBlankForJenkins } from '../utils/detailRows.ts'

const load = (file: string): unknown =>
  JSON.parse(readFileSync(fileURLToPath(new URL(`../../../contract/${file}`, import.meta.url)), 'utf8'))

const layout = { initialTheta: 0.5, thetaStep: 1.4 }

describe('the backend response, mapped', () => {
  const body = load('services.golden.json')
  const services = mapApiServices(body, layout)
  const byId = Object.fromEntries(services.map((s) => [s.id, s]))
  const stateOf = (id: string) => planetStateFor(byId[id], { warmingUp: false, overdue: false })

  test('every service maps, in the backend\'s order, with the dependencies the backend sent', () => {
    assert.deepEqual(services.map((s) => s.id), ['ok', 'failing', 'running', 'queued-stuck', 'waiting', 'no-runs', 'gone', 'flaky', 'on-gitlab', 'on-jenkins', 'jenkins-freestyle'])
    assert.deepEqual(byId.ok.dependencies, ['failing'])
    assert.deepEqual(byId.waiting.dependencies, ['ok', 'failing'])
  })

  test('colours: what the backend calls green, red, orange or unknown is what the planet shows', () => {
    const colours = Object.fromEntries(services.map((s) => [s.id, s.status]))
    assert.deepEqual(colours, {
      ok: 'green', failing: 'red', running: 'orange', 'queued-stuck': 'orange', waiting: 'orange',
      'no-runs': 'unknown', gone: 'unknown', flaky: 'red', 'on-gitlab': 'red', 'on-jenkins': 'red', 'jenkins-freestyle': 'green'
    })
  })

  test('healthy, failing and running planets say nothing beyond their colour', () => {
    for (const id of ['ok', 'failing', 'running']) assert.equal(stateOf(id).kind, 'normal', id)
  })

  test('a queued run past the limit is stuck, and says for how long', () => {
    assert.equal(stateOf('queued-stuck').kind, 'stuck')
    assert.equal(stateOf('queued-stuck').label, 'stuck: queued for 3 h')
  })

  test('a run waiting for approval says so', () => {
    assert.equal(stateOf('waiting').kind, 'waiting')
  })

  test('a repository with no runs is not an error, and an error is not "no runs"', () => {
    assert.equal(stateOf('no-runs').kind, 'no_runs')
    assert.equal(stateOf('gone').kind, 'unreachable')
    assert.match(stateOf('gone').detail, /not found \(404\)/i)
  })

  test('data kept after a failed refresh keeps its colour and says it may be out of date', () => {
    assert.equal(byId.flaky.status, 'red')
    assert.equal(stateOf('flaky').kind, 'stale')
    assert.match(stateOf('flaky').detail, /502/)
  })

  test('the pipeline details the panel shows survive the mapping', () => {
    const run = byId.ok.pipeline!.latestRun
    assert.equal(run.status, 'passed')
    assert.deepEqual(Object.keys(run.stages), ['build', 'test', 'deploy'])
    assert.equal(byId.ok.pipeline!.lastCommit.message, 'Fix API response parsing')
    assert.equal('authorEmail' in byId.ok.pipeline!.lastCommit, false, 'the backend serves no email, and the frontend has no field for one')
  })

  test('a GitLab service maps through the same path: source, stages, commit link', () => {
    const service = byId['on-gitlab']
    assert.equal(service.dataSource, 'gitlab')
    assert.equal(stateOf('on-gitlab').kind, 'normal')
    const run = service.pipeline!.latestRun
    assert.equal(run.status, 'failed')
    assert.equal(run.stages.test?.status, 'failed')
    assert.equal(run.stages.deploy?.status, 'skipped')
    assert.match(service.pipeline!.lastCommit.url, /^https:\/\/gitlab\.com\/.*\/-\/commit\//)
  })

  test('a Jenkins Pipeline maps through the same path: source, branch, stages, commit without a link', () => {
    const service = byId['on-jenkins']
    assert.equal(service.dataSource, 'jenkins')
    assert.equal(stateOf('on-jenkins').kind, 'normal')
    const run = service.pipeline!.latestRun
    assert.equal(run.status, 'failed')
    assert.equal(run.number, 42)
    assert.equal(run.branch, 'main')
    assert.equal(run.stages.test?.status, 'failed')
    assert.equal(run.stages.deploy?.status, 'skipped')
    assert.equal(service.pipeline!.lastCommit.message, 'fix: retry the payment')
    assert.equal(service.pipeline!.lastCommit.url, '')
    assert.equal(stageNote('jenkins', Object.keys(run.stages).length), null)
  })

  test('a Jenkins freestyle job: no stages (and says so), no branch, no repository link', () => {
    const service = byId['jenkins-freestyle']
    const run = service.pipeline!.latestRun
    assert.equal(run.status, 'passed')
    assert.deepEqual(run.stages, {})
    assert.ok(stageNote(service.dataSource, 0))
    assert.equal(isBlankForJenkins(service.dataSource, run.branch), true)
    assert.equal(service.repository, '')
  })

  test('freshness is measured on the response\'s own clock, and says it is not warming up', () => {
    const freshness = computeFreshness(body)
    assert.equal(freshness.warmingUp, false)
    assert.equal(freshness.refreshIntervalMs, 30_000)
    assert.equal(freshness.dataAgeMs, 0)
    assert.equal(Object.keys(freshness.serviceAgesMs ?? {}).length, 10, 'every service that was fetched; "gone" never was')
  })
})

describe('the backend response while it is still warming up', () => {
  const body = load('services.warming.golden.json')
  const services = mapApiServices(body, layout)
  const freshness = computeFreshness(body)

  test('it says so, and there is no data age yet', () => {
    assert.equal(freshness.warmingUp, true)
    assert.equal(freshness.dataAgeMs, null)
  })

  test('every planet is loading, not unknown', () => {
    for (const service of services) {
      const state = planetStateFor(service, { warmingUp: freshness.warmingUp === true, overdue: false })
      assert.equal(state.kind, 'warming', service.id)
    }
  })

  test('the browser asks again in seconds, not after a whole refresh interval', () => {
    assert.equal(pickPollInterval(freshness.refreshIntervalMs, 30_000, freshness.warmingUp === true), WARMING_POLL_MS)
  })
})
