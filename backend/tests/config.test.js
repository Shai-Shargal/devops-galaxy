import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { loadConfig, isLoopbackHost } from '../src/config.js'

describe('loadConfig', () => {
  test('defaults for an empty environment', () => {
    const c = loadConfig({})
    assert.equal(c.port, 3000)
    assert.equal(c.githubToken, null)
    assert.equal(c.githubApiUrl, 'https://api.github.com')
    assert.deepEqual(c.corsOrigins, ['http://localhost:5173'])
    assert.equal(c.nodeEnv, 'development')
    assert.equal(c.servicesFiles.length, 1)
    assert.match(c.servicesFiles[0], /data\/services\.json$/)
  })

  test('listens on the loopback interface only by default (the API has no authentication)', () => {
    assert.equal(loadConfig({}).host, '127.0.0.1')
  })

  test('HOST can open the server to other machines, e.g. 0.0.0.0 inside a container', () => {
    assert.equal(loadConfig({ HOST: '0.0.0.0' }).host, '0.0.0.0')
    assert.equal(loadConfig({ HOST: ' ::1 ' }).host, '::1')
  })

  test('a blank HOST falls back to loopback rather than binding to every interface', () => {
    for (const HOST of ['', '   ']) assert.equal(loadConfig({ HOST }).host, '127.0.0.1', JSON.stringify(HOST))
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

  test('SERVICES_FILE can list several files, in order, ignoring spaces and blanks', () => {
    const c = loadConfig({ SERVICES_FILE: 'data/services.json, data/services.local.json ,' })
    assert.deepEqual(c.servicesFiles, ['data/services.json', 'data/services.local.json'])
  })

  test('a single SERVICES_FILE still works', () => {
    assert.deepEqual(loadConfig({ SERVICES_FILE: '/etc/galaxy/services.json' }).servicesFiles, [
      '/etc/galaxy/services.json'
    ])
  })

  test('a blank or comma-only SERVICES_FILE falls back to the default file', () => {
    for (const SERVICES_FILE of ['', '   ', ' , ,']) {
      const c = loadConfig({ SERVICES_FILE })
      assert.equal(c.servicesFiles.length, 1, JSON.stringify(SERVICES_FILE))
      assert.match(c.servicesFiles[0], /data\/services\.json$/)
    }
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

describe('isLoopbackHost', () => {
  test('recognises the addresses that only this machine can reach', () => {
    for (const host of ['127.0.0.1', '127.1.2.3', '::1', 'localhost', 'LOCALHOST']) assert.equal(isLoopbackHost(host), true, host)
  })

  test('treats every other address, including the "all interfaces" ones, as exposed', () => {
    for (const host of ['0.0.0.0', '::', '192.168.1.5', '10.0.0.1', 'example.com', '127.evil.com']) assert.equal(isLoopbackHost(host), false, host)
  })
})
