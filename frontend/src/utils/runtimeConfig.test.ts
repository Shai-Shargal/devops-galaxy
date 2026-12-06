/// <reference types="node" />
/**
 * Tests for the runtime configuration resolvers. Run with `npm test`.
 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { readRuntimeConfig, resolveApiBaseUrl, resolveDataSource, cleanApiUrl } from './runtimeConfig.ts'

describe('cleanApiUrl', () => {
  test('keeps an absolute http(s) URL, without trailing slashes', () => {
    assert.equal(cleanApiUrl('http://localhost:3000'), 'http://localhost:3000')
    assert.equal(cleanApiUrl('https://galaxy.example.com///'), 'https://galaxy.example.com')
    assert.equal(cleanApiUrl('  https://x.test/api/ '), 'https://x.test/api')
  })

  test('an empty string is valid and means "the page\'s own origin"', () => {
    assert.equal(cleanApiUrl(''), '')
    assert.equal(cleanApiUrl('   '), '')
    assert.equal(cleanApiUrl('/'), '')
  })

  test('a path means the same origin under that prefix (behind a reverse proxy)', () => {
    assert.equal(cleanApiUrl('/galaxy'), '/galaxy')
    assert.equal(cleanApiUrl('/galaxy/'), '/galaxy')
  })

  test('anything else is rejected (undefined), so it cannot become a broken or hostile base URL', () => {
    for (const bad of ['localhost:3000', 'ftp://x.test', 'javascript:alert(1)', '//evil.test', 'galaxy', 42, null, undefined, {}, ['http://x.test']]) {
      assert.equal(cleanApiUrl(bad), undefined, String(bad))
    }
  })
})

describe('readRuntimeConfig (what the page was handed by the server)', () => {
  test('reads a valid config', () => {
    assert.deepEqual(readRuntimeConfig({ apiUrl: 'https://api.test/', dataSource: 'mock' }), { apiUrl: 'https://api.test', dataSource: 'mock' })
    assert.deepEqual(readRuntimeConfig({ apiUrl: '' }), { apiUrl: '' })
  })

  test('nothing, or something that is not an object, is an empty config', () => {
    for (const raw of [undefined, null, 'x', 7, true, []]) assert.deepEqual(readRuntimeConfig(raw), {}, String(raw))
  })

  test('invalid fields are dropped one by one; valid ones survive', () => {
    assert.deepEqual(readRuntimeConfig({ apiUrl: 'nope', dataSource: 'real' }), { dataSource: 'real' })
    assert.deepEqual(readRuntimeConfig({ apiUrl: 'https://a.test', dataSource: 'fake' }), { apiUrl: 'https://a.test' })
    assert.deepEqual(readRuntimeConfig({ apiUrl: 5, dataSource: 5 }), {})
  })

  test('unknown fields are ignored', () => {
    assert.deepEqual(readRuntimeConfig({ evil: 'x', apiUrl: '' }), { apiUrl: '' })
  })
})

describe('resolveApiBaseUrl', () => {
  test('the runtime value wins over the build-time one: one image, any environment', () => {
    assert.equal(resolveApiBaseUrl({ runtime: { apiUrl: 'https://runtime.test' }, build: 'https://build.test', dev: false }), 'https://runtime.test')
  })

  test('a runtime empty string is a real choice (same origin) and beats the build-time value', () => {
    assert.equal(resolveApiBaseUrl({ runtime: { apiUrl: '' }, build: 'https://build.test', dev: false }), '')
  })

  test('without a runtime value, VITE_API_URL still works exactly as before', () => {
    assert.equal(resolveApiBaseUrl({ runtime: {}, build: 'https://build.test/', dev: true }), 'https://build.test')
    assert.equal(resolveApiBaseUrl({ runtime: {}, build: 'https://build.test', dev: false }), 'https://build.test')
  })

  test('local development default is unchanged: the backend on localhost:3000', () => {
    assert.equal(resolveApiBaseUrl({ runtime: {}, build: undefined, dev: true }), 'http://localhost:3000')
  })

  test('a production build with nothing configured talks to its own origin, not to localhost', () => {
    assert.equal(resolveApiBaseUrl({ runtime: {}, build: undefined, dev: false }), '')
  })

  test('an unusable build-time value falls back like an unset one', () => {
    assert.equal(resolveApiBaseUrl({ runtime: {}, build: 'garbage', dev: true }), 'http://localhost:3000')
    assert.equal(resolveApiBaseUrl({ runtime: {}, build: 'garbage', dev: false }), '')
  })
})

describe('resolveDataSource', () => {
  const none = { query: null, runtime: {}, build: undefined }

  test('?api= in the URL wins over everything, so demo mode is always one query away', () => {
    assert.equal(resolveDataSource({ ...none, query: 'mock', runtime: { dataSource: 'real' }, build: 'real', dev: false }), 'mock')
    assert.equal(resolveDataSource({ ...none, query: 'real', runtime: { dataSource: 'mock' }, build: 'mock', dev: true }), 'real')
  })

  test('then the server\'s runtime choice (e.g. a token-less demo container), then VITE_DATA_SOURCE', () => {
    assert.equal(resolveDataSource({ ...none, runtime: { dataSource: 'mock' }, build: 'real', dev: false }), 'mock')
    assert.equal(resolveDataSource({ ...none, build: 'real', dev: true }), 'real')
    assert.equal(resolveDataSource({ ...none, build: 'mock', dev: false }), 'mock')
  })

  test('defaults are unchanged: development is mock, a production build is real', () => {
    assert.equal(resolveDataSource({ ...none, dev: true }), 'mock')
    assert.equal(resolveDataSource({ ...none, dev: false }), 'real')
  })

  test('an invalid value at any level is skipped, not obeyed', () => {
    assert.equal(resolveDataSource({ query: 'demo', runtime: {}, build: 'live', dev: false }), 'real')
    assert.equal(resolveDataSource({ query: 'oops', runtime: { dataSource: 'mock' }, build: undefined, dev: false }), 'mock')
    assert.equal(resolveDataSource({ query: null, runtime: {}, build: 'nope', dev: true }), 'mock')
  })
})
