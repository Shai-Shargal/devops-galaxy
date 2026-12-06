/**
 * Serving the built frontend (and the runtime config it reads) from the same Express app as the API.
 * Uses a fixture directory shaped like Vite's output, with a secret file OUTSIDE it to try to reach.
 */

import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import vm from 'node:vm'
import os from 'node:os'
import path from 'node:path'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { createApp } from '../src/app.js'
import { createServiceRegistry } from '../src/services/serviceRegistry.js'
import { makeService, silentLogger } from './helpers.js'

let root
let dist
const servers = []

const aggregator = {
  view: () => ({ fetched: false, status: 'unknown', pipeline: null, noPipeline: false, fetchedAt: null, error: null, stale: false, unknownReason: 'not_fetched' }),
  warmingUp: () => true,
  health: () => ({ status: 'ok', reasons: [], counts: {}, auth: { rejected: false }, upstream: {} })
}

async function start(overrides = {}) {
  const config = { corsOrigins: [], githubToken: null, refreshIntervalMs: 30_000, staticDir: dist, publicApiUrl: '', dataSource: null, ...overrides }
  const app = createApp({ config, registry: createServiceRegistry([makeService()]), aggregator, logger: silentLogger })
  const server = app.listen(0, '127.0.0.1')
  await new Promise((resolve) => server.once('listening', resolve))
  servers.push(server)
  return `http://127.0.0.1:${server.address().port}`
}

/** A raw request, so the client does not tidy up ".." or "%2e" before the server sees them. */
const raw = (base, rawPath, method = 'GET') =>
  new Promise((resolve, reject) => {
    const { port } = new URL(base)
    const req = http.request({ host: '127.0.0.1', port, path: rawPath, method }, (res) => {
      let body = ''
      res.on('data', (d) => (body += d))
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }))
    })
    req.on('error', reject)
    req.end()
  })

before(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'galaxy-static-'))
  dist = path.join(root, 'dist')
  mkdirSync(path.join(dist, 'assets'), { recursive: true })
  writeFileSync(path.join(dist, 'index.html'), '<!doctype html><title>Galaxy</title><div id="root"></div>')
  writeFileSync(path.join(dist, 'assets', 'index-abc123.js'), 'console.log("app")')
  writeFileSync(path.join(dist, 'assets', 'index-def456.css'), 'body{margin:0}')
  writeFileSync(path.join(dist, 'config.js'), 'window.__GALAXY_CONFIG__ = {} // the build-time default')
  writeFileSync(path.join(dist, '.hidden'), 'dotfile')
  mkdirSync(path.join(dist, 'api'))
  writeFileSync(path.join(dist, 'api', 'leak.txt'), 'a file under /api')
  writeFileSync(path.join(root, 'secret.txt'), 'TOP SECRET OUTSIDE THE DIST DIRECTORY')
})

after(async () => {
  for (const server of servers) {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  }
  rmSync(root, { recursive: true, force: true })
})

describe('the frontend', () => {
  test('/ and /index.html serve the page, and the browser must revalidate it (a new deploy shows at once)', async () => {
    const base = await start()
    for (const p of ['/', '/index.html']) {
      const res = await raw(base, p)
      assert.equal(res.status, 200, p)
      assert.match(res.headers['content-type'], /text\/html/)
      assert.match(res.body, /id="root"/)
      assert.match(res.headers['cache-control'], /no-cache/)
    }
  })

  test('hashed assets are cached for a year as immutable (their name changes when their content does)', async () => {
    const base = await start()
    for (const [file, type] of [['index-abc123.js', /javascript/], ['index-def456.css', /css/]]) {
      const res = await raw(base, `/assets/${file}`)
      assert.equal(res.status, 200, file)
      assert.match(res.headers['content-type'], type)
      assert.match(res.headers['cache-control'], /max-age=31536000/)
      assert.match(res.headers['cache-control'], /immutable/)
    }
  })

  test('HEAD works, with no body', async () => {
    const base = await start()
    const res = await raw(base, '/', 'HEAD')
    assert.equal(res.status, 200)
    assert.equal(res.body, '')
  })

  test('a file that does not exist is a 404, and so is a directory (no listing)', async () => {
    const base = await start()
    for (const p of ['/nope.js', '/assets/', '/assets']) assert.equal((await raw(base, p)).status, 404, p)
  })

  test('only GET and HEAD are served: a POST to / is not the page', async () => {
    const base = await start()
    assert.equal((await raw(base, '/', 'POST')).status, 404)
  })

  test('without a static directory the backend is an API only (a 404 for /), as in development', async () => {
    const base = await start({ staticDir: null })
    const res = await raw(base, '/')
    assert.equal(res.status, 404)
    assert.equal(JSON.parse(res.body).error, 'Not found')
    assert.equal((await raw(base, '/config.js')).status, 404)
  })

  test('a static directory without index.html stops the start, naming the directory', () => {
    const empty = mkdtempSync(path.join(os.tmpdir(), 'galaxy-empty-'))
    try {
      assert.throws(
        () => createApp({ config: { corsOrigins: [], staticDir: empty, publicApiUrl: '' }, registry: createServiceRegistry([makeService()]), aggregator, logger: silentLogger }),
        (err) => {
          assert.match(err.message, /STATIC_DIR/)
          assert.ok(err.message.includes(empty))
          return true
        }
      )
    } finally {
      rmSync(empty, { recursive: true, force: true })
    }
  })
})

describe('what must never be reachable', () => {
  test('path traversal, however it is spelled, does not leave the directory', async () => {
    const base = await start()
    for (const p of ['/../secret.txt', '/..%2fsecret.txt', '/%2e%2e/secret.txt', '/%2e%2e%2fsecret.txt', '/assets/../../secret.txt', '/..%5csecret.txt', '/%00']) {
      const res = await raw(base, p)
      assert.ok(!res.body.includes('TOP SECRET'), `${p} leaked the file`)
      assert.notEqual(res.status, 200, p)
    }
  })

  test('dotfiles are not served', async () => {
    const base = await start()
    const res = await raw(base, '/.hidden')
    assert.notEqual(res.status, 200)
    assert.ok(!res.body.includes('dotfile'))
  })

  test('/api/* never falls through to the page: an unknown API path is a JSON 404', async () => {
    const base = await start()
    const res = await raw(base, '/api/nope')
    assert.equal(res.status, 404)
    assert.match(res.headers['content-type'], /json/)
    assert.equal(JSON.parse(res.body).error, 'Not found')
    // even a real file in the directory, at an /api path, is not served: /api belongs to the API
    const file = await raw(base, '/api/leak.txt')
    assert.equal(file.status, 404)
    assert.ok(!file.body.includes('a file under /api'))
  })

  test('the API still works next to the page', async () => {
    const base = await start()
    assert.equal((await raw(base, '/api/health/live')).status, 200)
    assert.equal(JSON.parse((await raw(base, '/api/services')).body).count, 1)
  })

  test('every response says "do not sniff my type" and "do not frame me" (page, assets, config and API)', async () => {
    const base = await start()
    for (const p of ['/', '/assets/index-abc123.js', '/config.js', '/api/health/live', '/nope']) {
      const res = await raw(base, p)
      assert.equal(res.headers['x-content-type-options'], 'nosniff', p)
      assert.equal(res.headers['x-frame-options'], 'DENY', p)
    }
  })
})

describe('GET /config.js: what the page is told at load time', () => {
  /** Run the script the way a browser would, and return what it put on window. */
  const run = (script) => {
    const window = {}
    vm.runInNewContext(script, { window })
    // a clone: an object made inside the vm has another prototype, which strict deep-equal rejects
    return JSON.parse(JSON.stringify(window.__GALAXY_CONFIG__))
  }

  test('it is generated from the settings, and wins over the build-time default file in the directory', async () => {
    const base = await start({ publicApiUrl: 'https://api.example.com', dataSource: 'mock' })
    const res = await raw(base, '/config.js')
    assert.equal(res.status, 200)
    assert.match(res.headers['content-type'], /javascript/)
    assert.deepEqual(run(res.body), { apiUrl: 'https://api.example.com', dataSource: 'mock' })
    assert.ok(!res.body.includes('build-time default'))
  })

  test('the defaults say: same origin, and no opinion about the data source', async () => {
    const base = await start()
    assert.deepEqual(run((await raw(base, '/config.js')).body), { apiUrl: '' })
  })

  test('it is never cached: changing the container\'s settings must take effect on the next load', async () => {
    const base = await start()
    assert.match((await raw(base, '/config.js')).headers['cache-control'], /no-store/)
  })

  test('a value can never break out of the script, whatever it holds', async () => {
    for (const nasty of ['</script><script>alert(1)</script>', '"; window.pwned = 1; "', 'a b c', "'; evil(); '"]) {
      const base = await start({ publicApiUrl: nasty })
      const { body } = await raw(base, '/config.js')
      assert.ok(!/<\/script/i.test(body), `a closing script tag survived in: ${body}`)
      const window = {}
      vm.runInNewContext(body, { window })
      assert.equal(window.pwned, undefined, 'injected code ran')
      assert.equal(window.__GALAXY_CONFIG__.apiUrl, nasty, 'and the value arrives intact')
    }
  })

  test('it holds nothing but the two settings: no token, no paths, no environment', async () => {
    const base = await start({ githubToken: 'ghp_SHOULD_NEVER_APPEAR', publicApiUrl: '/galaxy', dataSource: 'real' })
    const { body } = await raw(base, '/config.js')
    assert.ok(!body.includes('ghp_SHOULD_NEVER_APPEAR'))
    assert.deepEqual(Object.keys(run(body)).sort(), ['apiUrl', 'dataSource'])
  })
})
