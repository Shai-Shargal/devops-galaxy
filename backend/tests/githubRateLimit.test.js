import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { rateLimitResetAt, FALLBACK_PAUSE_MS, MAX_PAUSE_MS } from '../src/adapters/githubRateLimit.js'

const NOW = new Date('2026-09-04T10:00:00Z')
const at = (ms) => new Date(NOW.getTime() + ms)
const reset = (headers) => rateLimitResetAt({ retryAfter: null, reset: null, now: NOW, ...headers })

describe('rateLimitResetAt: Retry-After', () => {
  test('seconds are added to now', () => {
    assert.deepEqual(reset({ retryAfter: '120' }), at(120_000))
  })

  test('an HTTP date is used as it is (RFC 9110 allows it, and it used to produce an Invalid Date)', () => {
    assert.deepEqual(reset({ retryAfter: 'Fri, 04 Sep 2026 10:05:00 GMT' }), at(5 * 60_000))
  })

  test('wins over x-ratelimit-reset when both are sent', () => {
    assert.deepEqual(reset({ retryAfter: '30', reset: String(NOW.getTime() / 1000 + 600) }), at(30_000))
  })

  test('garbage, zero and negative values are ignored (the next source is tried)', () => {
    for (const retryAfter of ['soon', '', '0', '-5', 'NaN', 'Infinity', '12abc']) {
      assert.deepEqual(reset({ retryAfter }), at(FALLBACK_PAUSE_MS), retryAfter)
      assert.deepEqual(
        reset({ retryAfter, reset: String(NOW.getTime() / 1000 + 600) }),
        at(600_000),
        `${retryAfter} falls through to the reset header`
      )
    }
  })
})

describe('rateLimitResetAt: x-ratelimit-reset (epoch seconds)', () => {
  test('is converted to a date', () => {
    assert.deepEqual(reset({ reset: String(NOW.getTime() / 1000 + 900) }), at(900_000))
  })

  test('garbage, blank and zero fall back instead of becoming an Invalid Date or 1970', () => {
    for (const value of ['abc', '', '0', '-1', 'NaN']) assert.deepEqual(reset({ reset: value }), at(FALLBACK_PAUSE_MS), value)
  })
})

describe('rateLimitResetAt: sanity limits', () => {
  test('nothing at all: pause for the fallback', () => {
    assert.deepEqual(reset({}), at(FALLBACK_PAUSE_MS))
  })

  test('a reset time that has already passed (clock skew) is not a pause of zero', () => {
    assert.deepEqual(reset({ reset: String(NOW.getTime() / 1000 - 30) }), at(FALLBACK_PAUSE_MS))
    assert.deepEqual(reset({ retryAfter: 'Fri, 04 Sep 2026 09:00:00 GMT' }), at(FALLBACK_PAUSE_MS))
  })

  test('a wildly distant time is capped, so one bad header cannot silence refreshing for years', () => {
    assert.equal(MAX_PAUSE_MS, 2 * 60 * 60_000)
    assert.deepEqual(reset({ retryAfter: '999999999' }), at(MAX_PAUSE_MS))
    assert.deepEqual(reset({ reset: '4102444800' }), at(MAX_PAUSE_MS))
  })

  test('the result is always a valid Date', () => {
    const inputs = [null, '', 'x', '0', '-1', 'NaN', '1e999', 'Fri, 99 Zzz 2026', '120']
    for (const retryAfter of inputs) {
      for (const resetHeader of inputs) {
        const result = reset({ retryAfter, reset: resetHeader })
        assert.ok(result instanceof Date && Number.isFinite(result.getTime()), `${retryAfter} / ${resetHeader}`)
        assert.doesNotThrow(() => result.toISOString())
      }
    }
  })
})
