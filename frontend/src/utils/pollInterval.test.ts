/// <reference types="node" />
/**
 * Tests for choosing how often the browser polls. Run with `npm test`.
 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { pickPollInterval, MIN_POLL_MS, MAX_POLL_MS } from './pollInterval.ts'

const SECOND = 1000
const MINUTE = 60 * SECOND
const FALLBACK = 30 * SECOND

describe('pickPollInterval: follows the backend', () => {
  const cases: Array<[number, number]> = [
    [10 * SECOND, 10 * SECOND],
    [30 * SECOND, 30 * SECOND],
    [45 * SECOND, 45 * SECOND],
    [2 * MINUTE, 2 * MINUTE],
    [5 * MINUTE, 5 * MINUTE]
  ]
  for (const [advertised, expected] of cases) {
    test(`${advertised}ms -> ${expected}ms`, () => {
      assert.equal(pickPollInterval(advertised, FALLBACK), expected)
    })
  }

  test('does not just return the fallback', () => {
    assert.notEqual(pickPollInterval(10 * SECOND, FALLBACK), FALLBACK)
  })
})

describe('pickPollInterval: bounds', () => {
  test('never polls faster than the minimum', () => {
    assert.equal(pickPollInterval(1, FALLBACK), MIN_POLL_MS)
    assert.equal(pickPollInterval(MIN_POLL_MS - 1, FALLBACK), MIN_POLL_MS)
  })

  test('the minimum itself is allowed', () => {
    assert.equal(pickPollInterval(MIN_POLL_MS, FALLBACK), MIN_POLL_MS)
  })

  test('never polls slower than the maximum, even if the backend refreshes daily', () => {
    assert.equal(pickPollInterval(24 * 60 * MINUTE, FALLBACK), MAX_POLL_MS)
    assert.equal(pickPollInterval(MAX_POLL_MS + 1, FALLBACK), MAX_POLL_MS)
  })

  test('the maximum itself is allowed', () => {
    assert.equal(pickPollInterval(MAX_POLL_MS, FALLBACK), MAX_POLL_MS)
  })

  test('the minimum is a real floor and the maximum a real ceiling', () => {
    assert.ok(MIN_POLL_MS >= 1000)
    assert.ok(MAX_POLL_MS > MIN_POLL_MS)
  })
})

describe('pickPollInterval: falls back when the backend says nothing usable', () => {
  const bad: Array<[string, number | null | undefined]> = [
    ['null', null],
    ['undefined', undefined],
    ['zero', 0],
    ['negative', -5000],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['-Infinity', Number.NEGATIVE_INFINITY]
  ]
  for (const [label, value] of bad) {
    test(label, () => {
      assert.equal(pickPollInterval(value, FALLBACK), FALLBACK)
    })
  }

  test('a non-number that slipped through is ignored', () => {
    assert.equal(pickPollInterval('30000' as unknown as number, FALLBACK), FALLBACK)
  })

  test('the fallback itself is bounded too', () => {
    assert.equal(pickPollInterval(null, 1), MIN_POLL_MS)
    assert.equal(pickPollInterval(null, 60 * MINUTE), MAX_POLL_MS)
  })
})
