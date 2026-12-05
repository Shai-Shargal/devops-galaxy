import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { createGithubAdapter } from '../src/adapters/githubAdapter.js'
import { AdapterError, RateLimitError } from '../src/errors.js'
import { makeRun, makeJob, makeService, jsonResponse } from './helpers.js'

/** A fake fetch that records calls and answers from a routing function. */
function fakeFetch(route) {
  const calls = []
  const impl = async (url, init) => {
    const u = new URL(url)
    calls.push({ path: u.pathname, params: Object.fromEntries(u.searchParams), headers: init.headers })
    return route(u, init)
  }
  impl.calls = calls
  return impl
}

/** Routes: runs list -> `runs`, jobs -> `jobs`. */
function happyRoute({ runs = [makeRun()], jobs = [makeJob()] } = {}) {
  return (u) =>
    u.pathname.endsWith('/jobs') ? jsonResponse({ jobs }) : jsonResponse({ workflow_runs: runs })
}

const adapterWith = (fetchImpl, options = {}) =>
  createGithubAdapter({ fetchImpl, now: () => new Date('2026-09-04T10:35:45Z'), ...options })

describe('fetchPipeline: requests', () => {
  test('fetches the run list then the jobs of the chosen run', async () => {
    const fetchImpl = fakeFetch(happyRoute())
    const pipeline = await adapterWith(fetchImpl).fetchPipeline(makeService())

    assert.equal(fetchImpl.calls.length, 2)
    assert.equal(fetchImpl.calls[0].path, '/repos/acme/api/actions/runs')
    assert.equal(fetchImpl.calls[0].params.branch, 'main')
    assert.equal(fetchImpl.calls[0].params.exclude_pull_requests, 'true')
    assert.equal(fetchImpl.calls[1].path, '/repos/acme/api/actions/runs/1001/jobs')
    assert.equal(pipeline.status, 'green')
    assert.equal(pipeline.fetchedAt, '2026-09-04T10:35:45.000Z')
  })

  test('uses the per-workflow endpoint when the service names a workflow', async () => {
    const fetchImpl = fakeFetch(happyRoute())
    await adapterWith(fetchImpl).fetchPipeline(makeService({ workflow: 'ci.yml' }))
    assert.equal(fetchImpl.calls[0].path, '/repos/acme/api/actions/workflows/ci.yml/runs')
  })

  test('URL-encodes the workflow name', async () => {
    const fetchImpl = fakeFetch(happyRoute())
    await adapterWith(fetchImpl).fetchPipeline(makeService({ workflow: 'a b.yml' }))
    assert.equal(fetchImpl.calls[0].path, '/repos/acme/api/actions/workflows/a%20b.yml/runs')
  })

  test('sends no Authorization header without a token', async () => {
    const fetchImpl = fakeFetch(happyRoute())
    await adapterWith(fetchImpl).fetchPipeline(makeService())
    assert.equal(fetchImpl.calls[0].headers.Authorization, undefined)
    assert.equal(fetchImpl.calls[0].headers['User-Agent'], 'devops-galaxy')
  })

  test('sends a bearer token when configured', async () => {
    const fetchImpl = fakeFetch(happyRoute())
    await adapterWith(fetchImpl, { token: 'tok_123' }).fetchPipeline(makeService())
    assert.equal(fetchImpl.calls[0].headers.Authorization, 'Bearer tok_123')
  })

  test('honours a custom API URL (GitHub Enterprise)', async () => {
    const fetchImpl = fakeFetch(happyRoute())
    await adapterWith(fetchImpl, { apiUrl: 'https://ghe.example.com/api/v3' }).fetchPipeline(makeService())
    assert.equal(fetchImpl.calls[0].path, '/api/v3/repos/acme/api/actions/runs')
  })
})

describe('fetchPipeline: results', () => {
  test('returns null when the repository has no runs', async () => {
    const fetchImpl = fakeFetch(happyRoute({ runs: [] }))
    assert.equal(await adapterWith(fetchImpl).fetchPipeline(makeService()), null)
    assert.equal(fetchImpl.calls.length, 1, 'no jobs request without a run')
  })

  test('returns null when every run is a pull request', async () => {
    const fetchImpl = fakeFetch(happyRoute({ runs: [makeRun({ event: 'pull_request' })] }))
    assert.equal(await adapterWith(fetchImpl).fetchPipeline(makeService()), null)
  })

  test('skips fork pull-request runs and reports the real branch health', async () => {
    const runs = [
      makeRun({ id: 9, event: 'pull_request', conclusion: 'failure', head_repository: { full_name: 'x/api' } }),
      makeRun({ id: 8 })
    ]
    const pipeline = await adapterWith(fakeFetch(happyRoute({ runs }))).fetchPipeline(makeService())
    assert.equal(pipeline.runId, 8)
    assert.equal(pipeline.status, 'green')
  })
})

describe('fetchPipeline: jobs cache', () => {
  test('does not refetch jobs for the same completed run', async () => {
    const fetchImpl = fakeFetch(happyRoute())
    const adapter = adapterWith(fetchImpl)
    const service = makeService()

    const first = await adapter.fetchPipeline(service)
    const second = await adapter.fetchPipeline(service)

    assert.equal(fetchImpl.calls.filter((c) => c.path.endsWith('/jobs')).length, 1)
    assert.deepEqual(second.stages, first.stages)
  })

  test('refetches jobs when a new run appears', async () => {
    let runs = [makeRun({ id: 1 })]
    const fetchImpl = fakeFetch((u) =>
      u.pathname.endsWith('/jobs') ? jsonResponse({ jobs: [makeJob()] }) : jsonResponse({ workflow_runs: runs })
    )
    const adapter = adapterWith(fetchImpl)
    await adapter.fetchPipeline(makeService())
    runs = [makeRun({ id: 2 })]
    await adapter.fetchPipeline(makeService())
    assert.equal(fetchImpl.calls.filter((c) => c.path.endsWith('/jobs')).length, 2)
  })

  test('always refetches jobs for a run that is still in progress', async () => {
    const runs = [makeRun({ status: 'in_progress', conclusion: null })]
    const fetchImpl = fakeFetch(happyRoute({ runs }))
    const adapter = adapterWith(fetchImpl)
    await adapter.fetchPipeline(makeService())
    await adapter.fetchPipeline(makeService())
    assert.equal(fetchImpl.calls.filter((c) => c.path.endsWith('/jobs')).length, 2)
  })

  test('keeps separate caches per service', async () => {
    const fetchImpl = fakeFetch(happyRoute())
    const adapter = adapterWith(fetchImpl)
    await adapter.fetchPipeline(makeService({ id: 'a' }))
    await adapter.fetchPipeline(makeService({ id: 'b' }))
    assert.equal(fetchImpl.calls.filter((c) => c.path.endsWith('/jobs')).length, 2)
  })
})

describe('fetchPipeline: errors', () => {
  const failWith = (status, headers = {}) =>
    adapterWith(fakeFetch(() => jsonResponse({ message: 'nope' }, { status, headers })))

  test('404 -> AdapterError explaining the repo may be private', async () => {
    await assert.rejects(failWith(404).fetchPipeline(makeService()), (err) => {
      assert.ok(err instanceof AdapterError)
      assert.match(err.message, /not found/i)
      return true
    })
  })

  test('401 -> AdapterError mentioning the token', async () => {
    await assert.rejects(failWith(401).fetchPipeline(makeService()), /GITHUB_TOKEN/)
  })

  test('403 with no requests remaining -> RateLimitError with the reset time', async () => {
    const adapter = failWith(403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1788517200' })
    await assert.rejects(adapter.fetchPipeline(makeService()), (err) => {
      assert.ok(err instanceof RateLimitError)
      assert.equal(err.resetAt.getTime(), 1788517200 * 1000)
      return true
    })
  })

  test('429 with Retry-After -> RateLimitError that long from now', async () => {
    await assert.rejects(failWith(429, { 'retry-after': '120' }).fetchPipeline(makeService()), (err) => {
      assert.ok(err instanceof RateLimitError)
      assert.equal(err.resetAt.toISOString(), '2026-09-04T10:37:45.000Z')
      return true
    })
  })

  test('a plain 403 (permissions) is not treated as a rate limit', async () => {
    await assert.rejects(failWith(403, { 'x-ratelimit-remaining': '4999' }).fetchPipeline(makeService()), (err) => {
      assert.ok(err instanceof AdapterError)
      assert.ok(!(err instanceof RateLimitError))
      return true
    })
  })

  test('500 -> AdapterError with the status', async () => {
    await assert.rejects(failWith(500).fetchPipeline(makeService()), /500/)
  })

  test('network failure -> AdapterError', async () => {
    const adapter = adapterWith(async () => {
      throw new TypeError('fetch failed')
    })
    await assert.rejects(adapter.fetchPipeline(makeService()), (err) => {
      assert.ok(err instanceof AdapterError)
      assert.match(err.message, /fetch failed/)
      return true
    })
  })

  test('a request that times out -> AdapterError mentioning the timeout', async () => {
    // This fake fetch never settles by itself; only AbortSignal.timeout() wakes it,
    // and that timer does not keep the event loop alive. With nothing else pending,
    // Node 22 sees an empty loop and cancels the test ("Promise resolution is still
    // pending"). The real server always has an open socket, so production is fine.
    // Hold the loop open ourselves so the test behaves the same on every Node version.
    const keepAlive = setTimeout(() => {}, 5_000)
    try {
      const adapter = adapterWith(
        (url, { signal }) =>
          new Promise((resolve, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason))
          }),
        { timeoutMs: 20 }
      )
      await assert.rejects(adapter.fetchPipeline(makeService()), /timed out after 20ms/)
    } finally {
      clearTimeout(keepAlive)
    }
  })

  test('a failure while fetching jobs surfaces as an error (no half-built pipeline)', async () => {
    const fetchImpl = fakeFetch((u) =>
      u.pathname.endsWith('/jobs') ? jsonResponse({}, { status: 502 }) : jsonResponse({ workflow_runs: [makeRun()] })
    )
    await assert.rejects(adapterWith(fetchImpl).fetchPipeline(makeService()), /502/)
  })
})
