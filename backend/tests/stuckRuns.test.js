import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { withActivity } from '../src/services/stuckRuns.js'

const NOW = Date.parse('2026-09-04T12:00:00Z')
const HOUR = 3_600_000
const ago = (ms) => new Date(NOW - ms).toISOString()
const pipelineOf = (runState, startedMsAgo, extra = {}) =>
  Object.freeze({ serviceId: 'api', status: 'orange', runState, triggeredAt: ago(startedMsAgo), ...extra })

describe('withActivity: how long a run has been going, and whether that is too long', () => {
  test('a run that has gone on for less than the limit is active, not stuck', () => {
    const out = withActivity(pipelineOf('running', 10 * 60_000), NOW, HOUR)
    assert.equal(out.activeForSeconds, 600)
    assert.equal(out.stuck, false)
  })

  test('a run past the limit is stuck, whether it is running, queued or waiting', () => {
    for (const state of ['running', 'queued', 'waiting']) {
      const out = withActivity(pipelineOf(state, 90 * 60_000), NOW, HOUR)
      assert.equal(out.stuck, true, state)
      assert.equal(out.activeForSeconds, 5400, state)
    }
  })

  test('exactly at the limit is not yet stuck; one second over is', () => {
    assert.equal(withActivity(pipelineOf('running', HOUR), NOW, HOUR).stuck, false)
    assert.equal(withActivity(pipelineOf('running', HOUR + 1000), NOW, HOUR).stuck, true)
  })

  test('the limit is the one given, not a built-in one', () => {
    assert.equal(withActivity(pipelineOf('running', 10 * 60_000), NOW, 5 * 60_000).stuck, true)
    assert.equal(withActivity(pipelineOf('running', 10 * 60_000), NOW, 2 * HOUR).stuck, false)
  })

  test('a finished run, no run at all and an empty value come back untouched', () => {
    const done = Object.freeze({ serviceId: 'api', status: 'green', runState: 'completed', triggeredAt: ago(5 * HOUR) })
    assert.equal(withActivity(done, NOW, HOUR), done)
    assert.equal(withActivity(null, NOW, HOUR), null)
    assert.equal(withActivity(undefined, NOW, HOUR), undefined)
  })

  test('does not change what it was given: the cached pipeline is shared by every request', () => {
    const input = pipelineOf('queued', 3 * HOUR)
    const out = withActivity(input, NOW, HOUR)
    assert.notEqual(out, input)
    assert.equal('stuck' in input, false)
    assert.equal('activeForSeconds' in input, false)
    assert.equal(out.serviceId, 'api', 'everything else is carried over')
  })

  test('data that may be out of date is never called stuck: the run could have finished since', () => {
    const out = withActivity(pipelineOf('running', 3 * HOUR), NOW, HOUR, { stale: true })
    assert.equal(out.stuck, false)
    assert.equal(out.activeForSeconds, 10_800, 'the age is still reported')
  })

  test('a start time in the future (clock skew) counts as just started, never a negative age', () => {
    const out = withActivity(pipelineOf('running', -5 * 60_000), NOW, HOUR)
    assert.equal(out.activeForSeconds, 0)
    assert.equal(out.stuck, false)
  })

  test('a missing or unreadable start time says nothing about how long: no age, not stuck', () => {
    for (const triggeredAt of [null, undefined, '', 'not a date']) {
      const out = withActivity({ serviceId: 'api', status: 'orange', runState: 'running', triggeredAt }, NOW, HOUR)
      assert.equal(out.stuck, false, String(triggeredAt))
      assert.equal('activeForSeconds' in out, false, String(triggeredAt))
    }
  })
})
