import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { createGitlabAdapter } from '../src/adapters/gitlabAdapter.js'
import { AdapterError, AuthError, RateLimitError } from '../src/errors.js'
import { makeService, jsonResponse } from './helpers.js'
import { makeGlPipeline, makeGlJob } from './gitlabFixtures.js'

const NOW = new Date('2026-09-04T10:35:45Z')
const service = makeService({ id: 'api', dataSource: 'gitlab', dataSourceId: 'acme/platform/api' })

function fakeFetch(route) {
  const calls = []
  const impl = async (url, init) => {
    const u = new URL(url)
    calls.push({ href: u.href, path: u.pathname, params: Object.fromEntries(u.searchParams), headers: init.headers, signal: init.signal })
    return route(u, init)
  }
  impl.calls = calls
  return impl
}

/** `state` can be changed between calls. */
function route(state) {
  return (u) => (u.pathname.endsWith('/jobs') ? jsonResponse(state.jobs) : jsonResponse(state.pipelines))
}

const happy = () => ({ pipelines: [makeGlPipeline()], jobs: [makeGlJob()] })
const adapterWith = (fetchImpl, options = {}) => createGitlabAdapter({ fetchImpl, now: () => NOW, ...options })
const jobCalls = (fetchImpl) => fetchImpl.calls.filter((c) => c.path.endsWith('/jobs')).length

const failWith = async (status, headers = {}, options = {}) => {
  const fetchImpl = fakeFetch(() => jsonResponse({ message: 'nope' }, { status, headers }))
  try {
    await adapterWith(fetchImpl, options).fetchPipeline(service)
  } catch (err) {
    return err
  }
  assert.fail('expected an error')
}

describe('identity', () => {
  test('is the "gitlab" source and calls itself GitLab', () => {
    const adapter = createGitlabAdapter()
    assert.equal(adapter.id, 'gitlab')
    assert.equal(adapter.label, 'GitLab')
  })
})

describe('requests', () => {
  test('lists the branch\'s pipelines, then the jobs of the chosen one, with the project path URL-encoded', async () => {
    const fetchImpl = fakeFetch(route(happy()))
    const pipeline = await adapterWith(fetchImpl).fetchPipeline({ ...service, branch: 'release/1.x' })
    assert.equal(fetchImpl.calls.length, 2)
    assert.equal(fetchImpl.calls[0].path, '/api/v4/projects/acme%2Fplatform%2Fapi/pipelines')
    assert.deepEqual(fetchImpl.calls[0].params, { ref: 'release/1.x', per_page: '20' })
    assert.equal(fetchImpl.calls[1].path, '/api/v4/projects/acme%2Fplatform%2Fapi/pipelines/5001/jobs')
    assert.equal(pipeline.status, 'green')
    assert.equal(pipeline.fetchedAt, NOW.toISOString())
  })

  test('uses gitlab.com by default and a self-hosted API URL when given', async () => {
    const fetchImpl = fakeFetch(route(happy()))
    await adapterWith(fetchImpl).fetchPipeline(service)
    assert.match(fetchImpl.calls[0].href, /^https:\/\/gitlab\.com\/api\/v4\//)
    const own = fakeFetch(route(happy()))
    await adapterWith(own, { apiUrl: 'https://git.example.com/gitlab/api/v4' }).fetchPipeline(service)
    assert.match(own.calls[0].href, /^https:\/\/git\.example\.com\/gitlab\/api\/v4\/projects\//)
  })

  test('sends the token as Authorization: Bearer (fetch drops that on a redirect to another host; a custom header it would not)', async () => {
    const fetchImpl = fakeFetch(route(happy()))
    await adapterWith(fetchImpl, { token: 'test-token' }).fetchPipeline(service)
    assert.equal(fetchImpl.calls[0].headers.Authorization, 'Bearer test-token')
    assert.equal(fetchImpl.calls[0].headers['PRIVATE-TOKEN'], undefined)
  })

  test('sends no Authorization without a token, and identifies itself', async () => {
    const fetchImpl = fakeFetch(route(happy()))
    await adapterWith(fetchImpl).fetchPipeline(service)
    assert.equal(fetchImpl.calls[0].headers.Authorization, undefined)
    assert.equal(fetchImpl.calls[0].headers['User-Agent'], 'devops-galaxy')
  })

  test('every request has a timeout signal', async () => {
    const fetchImpl = fakeFetch(route(happy()))
    await adapterWith(fetchImpl).fetchPipeline(service)
    assert.ok(fetchImpl.calls.every((c) => c.signal instanceof AbortSignal))
  })

  test('a project with no usable pipeline is null, and no jobs are asked for', async () => {
    const fetchImpl = fakeFetch(route({ pipelines: [makeGlPipeline({ status: 'skipped' })], jobs: [] }))
    assert.equal(await adapterWith(fetchImpl).fetchPipeline(service), null)
    assert.equal(fetchImpl.calls.length, 1)
  })
})

describe('jobs cache', () => {
  test('the jobs of a finished pipeline are fetched once', async () => {
    const fetchImpl = fakeFetch(route(happy()))
    const adapter = adapterWith(fetchImpl)
    await adapter.fetchPipeline(service)
    await adapter.fetchPipeline(service)
    assert.equal(jobCalls(fetchImpl), 1)
  })

  test('a retried pipeline keeps its id: a new updated_at fetches the jobs again', async () => {
    const state = { pipelines: [makeGlPipeline({ status: 'failed' })], jobs: [makeGlJob({ stage: 'test', status: 'failed' })] }
    const fetchImpl = fakeFetch(route(state))
    const adapter = adapterWith(fetchImpl)
    assert.equal((await adapter.fetchPipeline(service)).stages.test.status, 'failed')

    state.pipelines = [makeGlPipeline({ status: 'success', updated_at: '2026-09-04T11:00:00.000Z' })]
    state.jobs = [makeGlJob({ id: 2, stage: 'test', status: 'success' })]
    const after = await adapter.fetchPipeline(service)
    assert.equal(after.status, 'green')
    assert.equal(after.stages.test.status, 'passed', 'not the first attempt\'s failed job under a green pipeline')
    assert.equal(jobCalls(fetchImpl), 2)
  })

  test('a running pipeline\'s jobs are fetched every time', async () => {
    const fetchImpl = fakeFetch(route({ pipelines: [makeGlPipeline({ status: 'running' })], jobs: [makeGlJob({ status: 'running' })] }))
    const adapter = adapterWith(fetchImpl)
    await adapter.fetchPipeline(service)
    await adapter.fetchPipeline(service)
    assert.equal(jobCalls(fetchImpl), 2)
  })
})

describe('conditional requests', () => {
  test('sends If-None-Match with the last ETag and reuses the body on a 304', async () => {
    let first = true
    const fetchImpl = fakeFetch((u) => {
      if (u.pathname.endsWith('/jobs')) return jsonResponse([makeGlJob()])
      if (first) {
        first = false
        return jsonResponse([makeGlPipeline()], { headers: { etag: 'W/"abc"' } })
      }
      return new Response(null, { status: 304 })
    })
    const adapter = adapterWith(fetchImpl)
    await adapter.fetchPipeline(service)
    const again = await adapter.fetchPipeline(service)
    assert.equal(again.status, 'green')
    const lists = fetchImpl.calls.filter((c) => c.path.endsWith('/pipelines'))
    assert.equal(lists[1].headers['If-None-Match'], 'W/"abc"')
    assert.equal(adapter.stats().notModified, 1)
  })
})

describe('errors', () => {
  test('401 with a token: an AuthError that names the setting', async () => {
    const err = await failWith(401, {}, { token: 'test-token' })
    assert.ok(err instanceof AuthError)
    assert.match(err.message, /^GitLab rejected the token \(401\).*GITLAB_TOKEN/)
    assert.doesNotMatch(err.message, /test-token/)
  })

  test('401 without a token (an instance that requires one): says to set it', async () => {
    const err = await failWith(401)
    assert.ok(err instanceof AuthError)
    assert.match(err.message, /GitLab.*401.*Set GITLAB_TOKEN/)
  })

  test('404 is about this project only (a plain AdapterError)', async () => {
    const err = await failWith(404)
    assert.ok(err instanceof AdapterError && !(err instanceof AuthError) && !(err instanceof RateLimitError))
    assert.match(err.message, /Project not found \(404\)/)
  })

  test('403 is about this project only too (pipelines can be hidden)', async () => {
    const err = await failWith(403)
    assert.ok(!(err instanceof AuthError) && !(err instanceof RateLimitError))
    assert.match(err.message, /403/)
  })

  test('429 pauses until Retry-After', async () => {
    const err = await failWith(429, { 'retry-after': '120' })
    assert.ok(err instanceof RateLimitError)
    assert.equal(err.resetAt.toISOString(), new Date(NOW.getTime() + 120_000).toISOString())
  })

  test('429 pauses until RateLimit-Reset when there is no Retry-After', async () => {
    const at = Math.floor(NOW.getTime() / 1000) + 300
    const err = await failWith(429, { 'ratelimit-reset': String(at) })
    assert.equal(err.resetAt.getTime(), at * 1000)
  })

  test('a 5xx is an AdapterError with the status', async () => {
    const err = await failWith(502)
    assert.match(err.message, /GitLab API responded with 502/)
  })

  test('a network failure and a timeout say so', async () => {
    const boom = adapterWith(async () => {
      throw new Error('getaddrinfo ENOTFOUND')
    })
    await assert.rejects(boom.fetchPipeline(service), /GitLab request failed: getaddrinfo ENOTFOUND/)
    const slow = adapterWith(async () => {
      throw Object.assign(new Error('x'), { name: 'TimeoutError' })
    }, { timeoutMs: 25 })
    await assert.rejects(slow.fetchPipeline(service), /GitLab request failed: timed out after 25ms/)
  })

  test('a 200 that is not a list is an error, not an empty galaxy', async () => {
    const fetchImpl = fakeFetch(() => jsonResponse({ message: 'maintenance' }))
    await assert.rejects(adapterWith(fetchImpl).fetchPipeline(service), AdapterError)
  })

  test('a 200 that is not JSON is treated as it is for GitHub: not a quiet upstream failure but one logged with a stack', async () => {
    const fetchImpl = fakeFetch(() => new Response('<html>sign in</html>', { status: 200 }))
    await assert.rejects(adapterWith(fetchImpl).fetchPipeline(service), (err) => !(err instanceof AdapterError))
  })
})

describe('stats', () => {
  test('counts requests and keeps GitLab\'s rate-limit headers', async () => {
    const headers = { 'ratelimit-limit': '500', 'ratelimit-remaining': '499', 'ratelimit-reset': '1788777600' }
    const fetchImpl = fakeFetch((u) => jsonResponse(u.pathname.endsWith('/jobs') ? [makeGlJob()] : [makeGlPipeline()], { headers }))
    const adapter = adapterWith(fetchImpl)
    await adapter.fetchPipeline(service)
    assert.deepEqual(adapter.stats(), {
      requests: 2,
      notModified: 0,
      rateLimit: { limit: 500, remaining: 499, resetAt: new Date(1788777600 * 1000).toISOString() }
    })
  })
})
