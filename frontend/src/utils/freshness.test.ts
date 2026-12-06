/// <reference types="node" />
/**
 * Tests for the freshness display rules. Run with `npm test`.
 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { formatAge, formatInterval, isOverdue, currentAge, describeFreshness, overdueServiceIds } from './freshness.ts'

const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE

describe('formatAge', () => {
  const cases: Array<[number, string]> = [
    [0, 'just now'],
    [4_999, 'just now'],
    [5 * SECOND, '5s ago'],
    [12_400, '12s ago'],
    [59_999, '59s ago'],
    [MINUTE, '1m ago'],
    [3 * MINUTE + 59 * SECOND, '3m ago'],
    [59 * MINUTE + 59 * SECOND, '59m ago'],
    [HOUR, '1h ago'],
    [23 * HOUR + 59 * MINUTE, '23h ago'],
    [24 * HOUR, '1d ago'],
    [3 * 24 * HOUR, '3d ago']
  ]
  for (const [ms, expected] of cases) {
    test(`${ms} ms -> "${expected}"`, () => assert.equal(formatAge(ms), expected))
  }

  test('a negative age (clock jitter) reads as "just now", never as a negative number', () => {
    assert.equal(formatAge(-5_000), 'just now')
  })
})

describe('isOverdue', () => {
  const interval = 30 * SECOND // overdue after 2 intervals + 10s grace = 70s

  test('fresh data is not overdue', () => {
    assert.equal(isOverdue(0, interval), false)
    assert.equal(isOverdue(29 * SECOND, interval), false)
  })

  test('one missed cycle is normal and not overdue', () => {
    assert.equal(isOverdue(45 * SECOND, interval), false)
    assert.equal(isOverdue(70 * SECOND, interval), false)
  })

  test('more than two intervals (plus grace) is overdue', () => {
    assert.equal(isOverdue(70 * SECOND + 1, interval), true)
    assert.equal(isOverdue(10 * MINUTE, interval), true)
  })

  test('the threshold scales with the interval: 4 minutes is normal at a 5-minute refresh', () => {
    assert.equal(isOverdue(4 * MINUTE, 5 * MINUTE), false)
    assert.equal(isOverdue(11 * MINUTE, 5 * MINUTE), true)
  })

  test('without a known interval nothing is called overdue (no guessing)', () => {
    assert.equal(isOverdue(10 * 60 * MINUTE, null), false)
  })
})

describe('currentAge', () => {
  test('is the age at receipt plus the time elapsed since', () => {
    assert.equal(currentAge({ dataAgeMs: 5_000, refreshIntervalMs: 30_000 }, 2_500), 7_500)
  })

  test('stays null when no service has data yet', () => {
    assert.equal(currentAge({ dataAgeMs: null, refreshIntervalMs: 30_000 }, 9_999), null)
  })

  test('negative elapsed time (a clock that went backwards) never makes the data younger', () => {
    assert.equal(currentAge({ dataAgeMs: 5_000, refreshIntervalMs: null }, -3_000), 5_000)
  })
})

describe('describeFreshness', () => {
  test('shows nothing when the data source does not report freshness (mock mode)', () => {
    assert.equal(describeFreshness(null, 0), null)
  })

  test('says the status is loading while the backend is still warming up', () => {
    assert.deepEqual(describeFreshness({ dataAgeMs: null, refreshIntervalMs: 30_000, warmingUp: true }, 0), {
      text: 'Loading status…',
      overdue: false
    })
  })

  test('after warming up, "no service has data" is not "loading": every refresh failed, and it says so', () => {
    assert.deepEqual(describeFreshness({ dataAgeMs: null, refreshIntervalMs: 30_000, warmingUp: false }, 0), {
      text: 'No status received yet',
      overdue: false
    })
    assert.deepEqual(describeFreshness({ dataAgeMs: null, refreshIntervalMs: 30_000 }, 0), {
      text: 'No status received yet',
      overdue: false
    })
  })

  test('warming up with an age already known shows the age (the flag only matters when there is none)', () => {
    assert.deepEqual(describeFreshness({ dataAgeMs: 3_000, refreshIntervalMs: 30_000, warmingUp: true }, 0), {
      text: 'Updated just now',
      overdue: false
    })
  })

  test('shows how old the data is, counting up as time passes', () => {
    const freshness = { dataAgeMs: 3_000, refreshIntervalMs: 30_000 }
    assert.deepEqual(describeFreshness(freshness, 0), { text: 'Updated just now', overdue: false })
    assert.deepEqual(describeFreshness(freshness, 17_000), { text: 'Updated 20s ago', overdue: false })
  })

  test('flags data that is overdue, including data that was already old when it arrived', () => {
    const old = { dataAgeMs: 10 * MINUTE, refreshIntervalMs: 30_000 }
    assert.deepEqual(describeFreshness(old, 0), { text: 'Updated 10m ago', overdue: true })
    const ageing = { dataAgeMs: 1_000, refreshIntervalMs: 30_000 }
    assert.equal(describeFreshness(ageing, 0)?.overdue, false)
    assert.equal(describeFreshness(ageing, 2 * MINUTE)?.overdue, true)
  })
})

describe('formatInterval', () => {
  test('seconds below a minute, minutes above', () => {
    assert.equal(formatInterval(30_000), '30s')
    assert.equal(formatInterval(1_000), '1s')
    assert.equal(formatInterval(60_000), '1m')
    assert.equal(formatInterval(300_000), '5m')
  })

  test('never says "0s"', () => {
    assert.equal(formatInterval(100), '1s')
  })
})


describe('overdueServiceIds', () => {
  const base = { dataAgeMs: 0, refreshIntervalMs: 30_000 }
  // Overdue when older than 2 intervals + 10s grace = 70s for a 30s interval

  test('nothing is overdue when the data source reports no freshness (mock mode)', () => {
    assert.deepEqual(overdueServiceIds(null, 10 * MINUTE), [])
  })

  test('only the services whose own data is old are overdue, not all of them', () => {
    const f = { ...base, serviceAgesMs: { fresh: 5_000, stale: 10 * MINUTE, alsoFresh: 20_000 } }
    assert.deepEqual(overdueServiceIds(f, 0), ['stale'])
  })

  test('services become overdue as time passes since the data arrived', () => {
    const f = { ...base, serviceAgesMs: { a: 1_000 } }
    assert.deepEqual(overdueServiceIds(f, 0), [])
    assert.deepEqual(overdueServiceIds(f, 60_000), [])
    assert.deepEqual(overdueServiceIds(f, 2 * MINUTE), ['a'])
  })

  test('uses the same threshold as the header: exactly two intervals plus grace is not yet overdue', () => {
    const limit = 2 * 30_000 + 10_000
    assert.deepEqual(overdueServiceIds({ ...base, serviceAgesMs: { a: limit } }, 0), [])
    assert.deepEqual(overdueServiceIds({ ...base, serviceAgesMs: { a: limit + 1 } }, 0), ['a'])
  })

  test('with an unknown refresh interval nothing is overdue, however old', () => {
    const f = { dataAgeMs: 0, refreshIntervalMs: null, serviceAgesMs: { a: 10 * MINUTE } }
    assert.deepEqual(overdueServiceIds(f, 0), [])
  })

  test('a snapshot without per-service ages (older shape) has nothing overdue', () => {
    assert.deepEqual(overdueServiceIds({ dataAgeMs: 10 * MINUTE, refreshIntervalMs: 30_000 }, 0), [])
  })

  test('ids come back sorted, so callers can compare two results cheaply', () => {
    const f = { ...base, serviceAgesMs: { b: 10 * MINUTE, c: 10 * MINUTE, a: 10 * MINUTE } }
    assert.deepEqual(overdueServiceIds(f, 0), ['a', 'b', 'c'])
  })

  test('negative elapsed time (clock jitter) never makes data look younger', () => {
    const f = { ...base, serviceAgesMs: { a: 80_000 } }
    assert.deepEqual(overdueServiceIds(f, -60_000), ['a'])
  })
})
