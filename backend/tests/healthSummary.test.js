import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { summarizeHealth, serviceCondition, OVERDUE_GRACE_MS } from '../src/services/healthSummary.js'

const NOW = Date.parse('2026-09-04T10:00:00Z')
const INTERVAL = 30_000
const iso = (msAgo) => new Date(NOW - msAgo).toISOString()

/** The view the aggregator gives for one service. */
const view = (overrides = {}) => ({
  fetched: true,
  status: 'green',
  pipeline: { status: 'green' },
  noPipeline: false,
  fetchedAt: iso(5_000),
  error: null,
  stale: false,
  ...overrides
})
const failing = (overrides = {}) =>
  view({ status: 'unknown', pipeline: null, fetchedAt: null, error: { message: 'boom' }, ...overrides })
const stale = (overrides = {}) => view({ error: { message: 'boom' }, stale: true, ...overrides })
const pending = () => view({ fetched: false, status: 'unknown', pipeline: null, fetchedAt: null })

// One CI system by default (GitHub); `limited` and `auth` change ITS state, `upstreams` replaces the lot
const github = (state = {}) => ({ id: 'github', label: 'GitHub', rateLimitedUntil: null, auth: { rejected: false }, ...state })
const gitlab = (state = {}) => ({ id: 'gitlab', label: 'GitLab', rateLimitedUntil: null, auth: { rejected: false }, ...state })
const base = { nowMs: NOW, refreshIntervalMs: INTERVAL, lastRefreshAt: iso(5_000) }
const summarize = (views, { rateLimitedUntil, auth, upstreams, ...overrides } = {}) =>
  summarizeHealth({
    ...base,
    views,
    upstreams: upstreams ?? [github({ ...(rateLimitedUntil && { rateLimitedUntil }), ...(auth && { auth }) })],
    ...overrides
  })

describe('serviceCondition', () => {
  test('current data without an error is fresh', () => {
    assert.equal(serviceCondition(view(), NOW, INTERVAL), 'fresh')
  })

  test('a repo with no runs is fresh too: knowing there is nothing is an answer', () => {
    assert.equal(serviceCondition(view({ pipeline: null, noPipeline: true, status: 'unknown' }), NOW, INTERVAL), 'fresh')
  })

  test('old data kept after a failed refresh is stale; no data and a failure is failing; nothing yet is pending', () => {
    assert.equal(serviceCondition(stale(), NOW, INTERVAL), 'stale')
    assert.equal(serviceCondition(failing(), NOW, INTERVAL), 'failing')
    assert.equal(serviceCondition(pending(), NOW, INTERVAL), 'pending')
  })

  test('data nobody has refreshed for too long is stale even without an error: overdue is age > 2 x interval + 10 s (same rule as the UI)', () => {
    const limit = 2 * INTERVAL + OVERDUE_GRACE_MS
    assert.equal(OVERDUE_GRACE_MS, 10_000)
    assert.equal(serviceCondition(view({ fetchedAt: iso(limit) }), NOW, INTERVAL), 'fresh', 'exactly at the limit')
    assert.equal(serviceCondition(view({ fetchedAt: iso(limit + 1) }), NOW, INTERVAL), 'stale', 'one ms past it')
  })

  test('without a known interval, age alone never makes data stale', () => {
    assert.equal(serviceCondition(view({ fetchedAt: iso(86_400_000) }), NOW, null), 'fresh')
  })
})

describe('summarizeHealth: status', () => {
  test('ok: every service is fresh, nothing is paused', () => {
    const h = summarize([view(), view(), view()])
    assert.equal(h.status, 'ok')
    assert.deepEqual(h.reasons, [])
    assert.deepEqual(h.counts, { total: 3, fresh: 3, stale: 0, failing: 0, pending: 0 })
  })

  test('starting: the first refresh has not finished, whatever the views say', () => {
    const h = summarize([pending(), pending()], { lastRefreshAt: null })
    assert.equal(h.status, 'starting')
    assert.equal(h.counts.pending, 2)
  })

  test('degraded: one service fails while others are fine, and the reason names the count', () => {
    const h = summarize([view(), view(), failing()])
    assert.equal(h.status, 'degraded')
    assert.match(h.reasons.join(' '), /1 of 3 services cannot be fetched/)
  })

  test('degraded: some services serve old data, and the reason says how old the oldest is', () => {
    const h = summarize([view(), stale({ fetchedAt: iso(12 * 60_000) })])
    assert.equal(h.status, 'degraded')
    assert.match(h.reasons.join(' '), /1 of 2 services show old data \(oldest 12m\)/)
    assert.equal(h.oldestDataAgeMs, 12 * 60_000)
  })

  test('degraded: services still waiting for their first fetch after the first refresh', () => {
    const h = summarize([view(), pending()])
    assert.equal(h.status, 'degraded')
    assert.match(h.reasons.join(' '), /1 of 2 services not fetched yet/)
  })

  test('degraded: rate limited but the data is still current', () => {
    const h = summarize([view(), view()], { rateLimitedUntil: '2026-09-04T10:40:00.000Z' })
    assert.equal(h.status, 'degraded')
    assert.match(h.reasons.join(' '), /rate limit.*10:40:00/i)
  })

  test('down: no service has current data', () => {
    for (const views of [[failing(), failing()], [stale(), stale()], [failing(), stale(), pending()]]) {
      assert.equal(summarize(views).status, 'down', JSON.stringify(views.map((v) => serviceCondition(v, NOW, INTERVAL))))
    }
  })

  test('down: the token was rejected, even while the data is still current (it cannot refresh and will not recover alone)', () => {
    const auth = { rejected: true, since: iso(10_000), retryAt: '2026-09-04T10:05:00.000Z', message: 'GitHub rejected the token (401). Check GITHUB_TOKEN.' }
    const h = summarize([view(), view()], { auth })
    assert.equal(h.status, 'down')
    assert.match(h.reasons[0], /token/i, 'the cause comes first')
    assert.match(h.reasons[0], /GITHUB_TOKEN/)
    assert.match(h.reasons[0], /10:05:00/, 'and when it will be retried')
    assert.match(h.reasons[0], /Refreshing GitHub is paused/, 'and which system is paused')
  })

  test('two systems: one rejected token, the other fresh, is degraded and names the system that is broken', () => {
    const auth = { rejected: true, since: iso(10_000), retryAt: '2026-09-04T10:05:00.000Z', message: 'GitLab rejected the token (401). Check GITLAB_TOKEN.' }
    const h = summarize([view(), view()], { upstreams: [github(), gitlab({ auth })] })
    assert.equal(h.status, 'degraded')
    assert.match(h.reasons[0], /GitLab rejected the token/)
    assert.match(h.reasons[0], /Refreshing GitLab is paused/)
    assert.doesNotMatch(h.reasons.join(' '), /GitHub/)
  })

  test('two systems: down when both tokens are rejected', () => {
    const rejected = (m) => ({ rejected: true, since: iso(10_000), retryAt: '2026-09-04T10:05:00.000Z', message: m })
    const h = summarize([view(), view()], {
      upstreams: [github({ auth: rejected('GitHub rejected the token (401).') }), gitlab({ auth: rejected('GitLab rejected the token (401).') })]
    })
    assert.equal(h.status, 'down')
    assert.equal(h.reasons.filter((r) => /rejected the token/.test(r)).length, 2, 'each system is named')
  })

  test('two systems: a rate limit names its own system', () => {
    const h = summarize([view(), view()], { upstreams: [github(), gitlab({ rateLimitedUntil: '2026-09-04T10:40:00.000Z' })] })
    assert.equal(h.status, 'degraded')
    assert.match(h.reasons.join(' '), /GitLab rate limit reached; refreshing resumes at 2026-09-04T10:40:00/)
  })

  test('down while a rate limit has left everything old (the dashboard shows nothing current)', () => {
    const h = summarize([stale({ fetchedAt: iso(20 * 60_000) })], { rateLimitedUntil: '2026-09-04T10:40:00.000Z' })
    assert.equal(h.status, 'down')
  })

  test('no services configured: nothing to be wrong about', () => {
    const h = summarize([])
    assert.equal(h.status, 'ok')
    assert.equal(h.oldestDataAgeMs, null)
  })

  test('recovers: the same set of services is ok again once they are fresh', () => {
    assert.equal(summarize([failing(), failing()]).status, 'down')
    assert.equal(summarize([view(), view()]).status, 'ok')
  })
})

describe('summarizeHealth: numbers', () => {
  test('counts add up to the total, each service counted once', () => {
    const h = summarize([view(), view(), stale(), failing(), pending()])
    assert.deepEqual(h.counts, { total: 5, fresh: 2, stale: 1, failing: 1, pending: 1 })
    const { total, ...parts } = h.counts
    assert.equal(Object.values(parts).reduce((a, b) => a + b, 0), total)
  })

  test('oldestDataAgeMs is the oldest data anyone is showing, or null when nothing was ever fetched', () => {
    assert.equal(summarize([view({ fetchedAt: iso(5_000) }), view({ fetchedAt: iso(20_000) })]).oldestDataAgeMs, 20_000)
    assert.equal(summarize([pending(), failing()]).oldestDataAgeMs, null)
  })

  test('ages are written the way an operator reads them', () => {
    const reason = (ms) => summarize([view(), stale({ fetchedAt: iso(ms) })]).reasons.join(' ')
    assert.match(reason(45_000), /oldest 45s/)
    assert.match(reason(10 * 60_000), /oldest 10m/)
    assert.match(reason(3 * 3_600_000), /oldest 3h/)
  })
})
