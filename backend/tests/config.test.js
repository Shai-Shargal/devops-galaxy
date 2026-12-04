import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { loadConfig } from '../src/config.js'

describe('loadConfig', () => {
  test('defaults for an empty environment', () => {
    const c = loadConfig({})
    assert.equal(c.port, 3000)
    assert.equal(c.githubToken, null)
    assert.equal(c.githubApiUrl, 'https://api.github.com')
    assert.deepEqual(c.corsOrigins, ['http://localhost:5173'])
    assert.equal(c.nodeEnv, 'development')
    assert.match(c.servicesFile, /data\/services\.json$/)
  })

  test('polls every 5 minutes without a token (60 requests/hour budget)', () => {
    assert.equal(loadConfig({}).refreshIntervalMs, 300_000)
  })

  test('polls every 30 seconds with a token', () => {
    assert.equal(loadConfig({ GITHUB_TOKEN: 'tok' }).refreshIntervalMs, 30_000)
  })

  test('an explicit REFRESH_INTERVAL wins either way', () => {
    assert.equal(loadConfig({ REFRESH_INTERVAL: '10000' }).refreshIntervalMs, 10_000)
    assert.equal(loadConfig({ GITHUB_TOKEN: 'tok', REFRESH_INTERVAL: '60000' }).refreshIntervalMs, 60_000)
  })

  test('treats a blank token as no token and trims it', () => {
    assert.equal(loadConfig({ GITHUB_TOKEN: '   ' }).githubToken, null)
    assert.equal(loadConfig({ GITHUB_TOKEN: ' tok ' }).githubToken, 'tok')
  })

  test('strips trailing slashes from the API URL', () => {
    assert.equal(loadConfig({ GITHUB_API_URL: 'https://ghe.test/api/v3//' }).githubApiUrl, 'https://ghe.test/api/v3')
  })

  test('parses comma-separated CORS origins', () => {
    const c = loadConfig({ CORS_ORIGINS: 'http://a.test, http://b.test ,' })
    assert.deepEqual(c.corsOrigins, ['http://a.test', 'http://b.test'])
  })

  test('rejects invalid PORT and REFRESH_INTERVAL values', () => {
    assert.throws(() => loadConfig({ PORT: 'abc' }), /PORT/)
    assert.throws(() => loadConfig({ PORT: '70000' }), /PORT/)
    assert.throws(() => loadConfig({ REFRESH_INTERVAL: '50' }), /REFRESH_INTERVAL/)
    assert.throws(() => loadConfig({ REFRESH_INTERVAL: 'soon' }), /REFRESH_INTERVAL/)
  })
})
