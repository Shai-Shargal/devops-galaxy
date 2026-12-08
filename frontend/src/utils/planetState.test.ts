/// <reference types="node" />
/**
 * Tests for what a planet says about itself beyond its colour. Run with `npm test`.
 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { planetState, planetStateFor, formatActiveFor } from './planetState.ts'
import type { PlanetStateInput } from './planetState.ts'

const base: PlanetStateInput = { status: 'green', overdue: false, warmingUp: false }
const state = (over: Partial<PlanetStateInput>) => planetState({ ...base, ...over })

describe('formatActiveFor', () => {
  const cases: Array<[number, string]> = [
    [0, 'under a minute'],
    [59, 'under a minute'],
    [60, '1 min'],
    [3600 - 1, '59 min'],
    [3600, '1 h'],
    [90 * 60, '1 h 30 min'],
    [2 * 3600, '2 h'],
    [23 * 3600 + 59 * 60, '23 h 59 min'],
    [24 * 3600, '1 day'],
    [30 * 86400, '30 days']
  ]
  for (const [seconds, text] of cases) {
    test(`${seconds}s -> ${text}`, () => assert.equal(formatActiveFor(seconds), text))
  }
})

describe('planetState: a planet that is simply fine says nothing extra', () => {
  for (const status of ['green', 'red', 'orange'] as const) {
    test(`${status} with nothing special is normal`, () => {
      const s = state({ status })
      assert.equal(s.kind, 'normal')
      assert.equal(s.label, '')
      assert.equal(s.detail, '')
    })
  }
})

describe('planetState: no status yet', () => {
  test('while the backend is warming up it is loading, not unknown', () => {
    const s = state({ status: 'unknown', unknownReason: 'not_fetched', warmingUp: true })
    assert.equal(s.kind, 'warming')
    assert.equal(s.label, 'loading status')
  })

  test('warming up wins over any reason while nothing is known', () => {
    assert.equal(state({ status: 'unknown', unknownReason: 'error', warmingUp: true }).kind, 'warming')
  })

  test('not fetched after warming up is "not checked yet"', () => {
    const s = state({ status: 'unknown', unknownReason: 'not_fetched' })
    assert.equal(s.kind, 'warming')
    assert.equal(s.label, 'not checked yet')
  })

  test('a repository with no runs says so', () => {
    const s = state({ status: 'unknown', unknownReason: 'no_runs' })
    assert.equal(s.kind, 'no_runs')
    assert.equal(s.label, 'no runs yet')
  })

  test('a failed read says unreachable and carries the reason into the detail', () => {
    const s = state({ status: 'unknown', unknownReason: 'error', error: 'GitHub returned 404 for acme/api' })
    assert.equal(s.kind, 'unreachable')
    assert.equal(s.label, 'unreachable')
    assert.match(s.detail, /GitHub returned 404 for acme\/api/)
  })

  test('a message that already ends in a full stop does not get a second one', () => {
    const unreachable = state({ status: 'unknown', unknownReason: 'error', error: 'Repository not found (404). It may be private.' })
    assert.ok(!unreachable.detail.includes('..'), unreachable.detail)
    assert.ok(unreachable.detail.endsWith('private.'), unreachable.detail)
    const stale = state({ status: 'red', stale: true, error: 'GitHub is down.' })
    assert.ok(!stale.detail.includes('..') && !stale.detail.includes('.)'), stale.detail)
  })

  test('an unreachable service with no message still explains itself', () => {
    const s = state({ status: 'unknown', unknownReason: 'error' })
    assert.equal(s.kind, 'unreachable')
    assert.ok(s.detail.length > 10)
  })

  test('unknown with no reason at all (an older backend) is a plain unknown', () => {
    const s = state({ status: 'unknown' })
    assert.equal(s.kind, 'unknown')
    assert.equal(s.label, 'status unknown')
  })

  test('"no runs" and "unreachable" are not the same thing', () => {
    assert.notEqual(
      state({ status: 'unknown', unknownReason: 'no_runs' }).label,
      state({ status: 'unknown', unknownReason: 'error' }).label
    )
  })
})

describe('planetState: stale data', () => {
  test('keeps its colour but says the last refresh failed, with why', () => {
    const s = state({ status: 'red', stale: true, error: 'upstream down' })
    assert.equal(s.kind, 'stale')
    assert.match(s.label, /out of date/)
    assert.match(s.detail, /upstream down/)
    assert.match(s.detail, /last known/i)
  })

  test('stale wins over a run state: nothing says the run is still going', () => {
    assert.equal(state({ status: 'orange', stale: true, runState: 'running', stuck: false }).kind, 'stale')
  })
})

describe('planetState: unfinished runs', () => {
  test('a queued run is labelled queued, with how long', () => {
    const s = state({ status: 'orange', runState: 'queued', activeForSeconds: 600 })
    assert.equal(s.kind, 'queued')
    assert.equal(s.label, 'queued')
    assert.match(s.detail, /10 min/)
  })

  test('a run waiting for approval says so', () => {
    const s = state({ status: 'orange', runState: 'waiting', activeForSeconds: 300 })
    assert.equal(s.kind, 'waiting')
    assert.equal(s.label, 'waiting for approval')
  })

  test('a run that is just running is normal (the pulse says it)', () => {
    assert.equal(state({ status: 'orange', runState: 'running', activeForSeconds: 120 }).kind, 'normal')
  })

  test('a stuck run says which state it is stuck in and for how long', () => {
    const queued = state({ status: 'orange', runState: 'queued', stuck: true, activeForSeconds: 30 * 86400 })
    assert.equal(queued.kind, 'stuck')
    assert.equal(queued.label, 'stuck: queued for 30 days')
    const approval = state({ status: 'orange', runState: 'waiting', stuck: true, activeForSeconds: 2 * 86400 })
    assert.equal(approval.label, 'stuck: waiting for approval for 2 days')
    const running = state({ status: 'orange', runState: 'running', stuck: true, activeForSeconds: 3 * 3600 })
    assert.equal(running.label, 'stuck: running for 3 h')
  })

  test('stuck wins over queued and waiting', () => {
    assert.equal(state({ status: 'orange', runState: 'waiting', stuck: true, activeForSeconds: 99999 }).kind, 'stuck')
  })

  test('without a known duration the labels still read well', () => {
    assert.equal(state({ status: 'orange', runState: 'queued' }).label, 'queued')
    assert.equal(state({ status: 'orange', runState: 'queued', stuck: true }).label, 'stuck: queued')
  })

  test('run fields on a planet that is not orange are ignored (a finished run is not queued)', () => {
    assert.equal(state({ status: 'green', runState: 'queued', stuck: true }).kind, 'normal')
    assert.equal(state({ status: 'red', runState: 'waiting' }).kind, 'normal')
  })
})

describe('planetState: overdue is separate', () => {
  test('an overdue planet is still normal here: overdue is its own, existing signal', () => {
    assert.equal(state({ overdue: true }).kind, 'normal')
  })
})

describe('planetStateFor: reads the right fields off a service', () => {
  const svc = (over: Record<string, unknown>) =>
    ({
      id: 'a', name: 'A', description: '', team: 't', repository: '', dataSource: 'github',
      position: { theta: 0 }, dependencies: [], status: 'green', lastUpdate: null, pipeline: null, ...over
    }) as never
  const run = (over: Record<string, unknown>) => ({
    latestRun: { number: 1, branch: 'main', status: 'running', triggeredBy: '', triggeredAt: '', completedAt: null, duration: null, stages: {}, ...over },
    lastCommit: { hash: '', message: '', author: '', url: '', pushedAt: '' }
  })

  test('stale and the error message', () => {
    const s = planetStateFor(svc({ status: 'red', stale: true, error: 'upstream down' }), { warmingUp: false, overdue: false })
    assert.equal(s.kind, 'stale')
    assert.match(s.detail, /upstream down/)
  })

  test('unknownReason and the error message', () => {
    const s = planetStateFor(svc({ status: 'unknown', unknownReason: 'error', error: 'boom' }), { warmingUp: false, overdue: false })
    assert.equal(s.kind, 'unreachable')
    assert.match(s.detail, /boom/)
  })

  test('the run state, stuck flag and age come from the latest run', () => {
    const s = planetStateFor(
      svc({ status: 'orange', pipeline: run({ runState: 'queued', stuck: true, activeForSeconds: 7200 }) }),
      { warmingUp: false, overdue: false }
    )
    assert.equal(s.label, 'stuck: queued for 2 h')
  })

  test('warmingUp comes from the caller', () => {
    assert.equal(planetStateFor(svc({ status: 'unknown' }), { warmingUp: true, overdue: false }).kind, 'warming')
    assert.equal(planetStateFor(svc({ status: 'unknown' }), { warmingUp: false, overdue: false }).kind, 'unknown')
  })

  test('a service with no pipeline and a status is normal', () => {
    assert.equal(planetStateFor(svc({}), { warmingUp: false, overdue: false }).kind, 'normal')
  })
})

test('"waiting" is worded for both systems: GitHub holds a run for a reviewer, GitLab for someone to start a job', () => {
  const waiting = state({ status: 'orange', runState: 'waiting' })
  assert.match(waiting.detail, /approve or start a step/)
  assert.doesNotMatch(waiting.detail, /required reviewer/)
})
