import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { createGithubAdapter } from '../src/adapters/githubAdapter.js'
import { AdapterError, AuthError, RateLimitError } from '../src/errors.js'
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

  describe('a re-run keeps the run id (GitHub only raises run_attempt)', () => {
    // "Re-run all jobs" on a finished run: same id, attempt 2. If it finishes between two of our
    // polls, nothing in the run list looks like a new run except the attempt.
    const attemptRun = (attempt, conclusion) =>
      makeRun({ id: 7, run_attempt: attempt, conclusion, updated_at: `2026-09-04T10:${attempt}0:00Z` })
    const jobsFor = (conclusion) => [makeJob({ name: 'Test', conclusion })]

    function rerunnable() {
      const state = { attempt: 1 }
      const fetchImpl = fakeFetch((u) => {
        const conclusion = state.attempt === 1 ? 'failure' : 'success'
        return u.pathname.endsWith('/jobs')
          ? jsonResponse({ jobs: jobsFor(conclusion) })
          : jsonResponse({ workflow_runs: [attemptRun(state.attempt, conclusion)] })
      })
      return { state, fetchImpl, adapter: adapterWith(fetchImpl) }
    }
    const jobsCalls = (fetchImpl) => fetchImpl.calls.filter((c) => c.path.endsWith('/jobs')).length

    test('a re-run that finished between two polls shows its own jobs, not the first attempt\'s', async () => {
      const { state, adapter } = rerunnable()
      const first = await adapter.fetchPipeline(makeService())
      assert.equal(first.status, 'red')
      assert.equal(first.stages.test.status, 'failed')

      state.attempt = 2
      const second = await adapter.fetchPipeline(makeService())
      assert.equal(second.status, 'green')
      assert.equal(second.stages.test.status, 'passed', 'the run is green, so its Test stage cannot still say failed')
      assert.equal(second.jobs[0].status, 'passed')
    })

    test('the same attempt is still served from the cache (no extra jobs request)', async () => {
      const { adapter, fetchImpl } = rerunnable()
      await adapter.fetchPipeline(makeService())
      await adapter.fetchPipeline(makeService())
      assert.equal(jobsCalls(fetchImpl), 1)
    })

    test('a run with no run_attempt at all (older payloads) is cached as before', async () => {
      const fetchImpl = fakeFetch(happyRoute({ runs: [makeRun({ id: 9 })] }))
      const adapter = adapterWith(fetchImpl)
      await adapter.fetchPipeline(makeService())
      await adapter.fetchPipeline(makeService())
      assert.equal(jobsCalls(fetchImpl), 1)
    })

    test('fetches the jobs once more after the re-run settles, then caches that attempt', async () => {
      const { state, adapter, fetchImpl } = rerunnable()
      await adapter.fetchPipeline(makeService())
      state.attempt = 2
      await adapter.fetchPipeline(makeService())
      await adapter.fetchPipeline(makeService())
      assert.equal(jobsCalls(fetchImpl), 2)
    })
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

  test('401 -> AuthError (an AdapterError), so the caller can tell a bad token from a bad repo', async () => {
    await assert.rejects(failWith(401).fetchPipeline(makeService()), (err) => {
      assert.ok(err instanceof AuthError)
      assert.ok(err instanceof AdapterError)
      assert.ok(!(err instanceof RateLimitError))
      return true
    })
  })

  test('401 never repeats the token in its message', async () => {
    const adapter = adapterWith(fakeFetch(() => jsonResponse({ message: 'Bad credentials' }, { status: 401 })), { token: 'ghp_SECRET123' })
    await assert.rejects(adapter.fetchPipeline(makeService()), (err) => {
      assert.ok(!err.message.includes('ghp_SECRET123'))
      return true
    })
  })

  test('404 and a plain 403 are about one repository, not the token: they are not AuthErrors', async () => {
    for (const status of [404, 403]) {
      await assert.rejects(failWith(status).fetchPipeline(makeService()), (err) => {
        assert.ok(!(err instanceof AuthError), String(status))
        return true
      })
    }
  })

  test('403 with no requests remaining -> RateLimitError with the reset time', async () => {
    const adapter = failWith(403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1788519000' })
    await assert.rejects(adapter.fetchPipeline(makeService()), (err) => {
      assert.ok(err instanceof RateLimitError)
      assert.equal(err.resetAt.getTime(), 1788519000 * 1000)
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

  test('429 with Retry-After as an HTTP date -> RateLimitError at that date (it used to be an Invalid Date)', async () => {
    const adapter = failWith(429, { 'retry-after': 'Fri, 04 Sep 2026 10:45:45 GMT' })
    await assert.rejects(adapter.fetchPipeline(makeService()), (err) => {
      assert.ok(err instanceof RateLimitError)
      assert.equal(err.resetAt.toISOString(), '2026-09-04T10:45:45.000Z')
      return true
    })
  })

  test('a rate limit with unusable reset headers still gives a valid resetAt (60 s from now)', async () => {
    const adapter = failWith(403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': 'tomorrow' })
    await assert.rejects(adapter.fetchPipeline(makeService()), (err) => {
      assert.ok(err instanceof RateLimitError)
      assert.equal(err.resetAt.toISOString(), '2026-09-04T10:36:45.000Z')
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

/**
 * A fake GitHub that behaves like the real one for conditional requests: every
 * response carries an ETag, and a request whose If-None-Match matches the
 * current ETag gets a bodiless 304. Bump `runsVersion` / `jobsVersion` (and
 * change `runs` / `jobs`) to simulate something changing upstream.
 */
function etagGithub(state) {
  state.remaining ??= 4990
  return (u, init) => {
    const isJobs = u.pathname.endsWith('/jobs')
    const etag = isJobs ? `"jobs-${state.jobsVersion}-${u.pathname}"` : `"runs-${state.runsVersion}-${u.pathname}"`
    const headers = {
      etag,
      'x-ratelimit-limit': '5000',
      'x-ratelimit-remaining': String(state.remaining--),
      'x-ratelimit-reset': '1788517200'
    }
    if (init.headers['If-None-Match'] === etag) return new Response(null, { status: 304, headers })
    const body = isJobs ? { jobs: state.jobs } : { workflow_runs: state.runs }
    if (state.freezeBodies) {
      // json() hands out a deep-frozen body, which is what the adapter will cache and
      // reuse: any later mutation of it throws. (Freezing the fixtures is useless: a
      // serialised Response gives the adapter a fresh, unfrozen copy every time.)
      return { ok: true, status: 200, headers: new Headers(headers), json: async () => deepFreeze(structuredClone(body)) }
    }
    return jsonResponse(body, { headers })
  }
}

const freshState = (over = {}) => ({
  runs: [makeRun()],
  jobs: [makeJob()],
  runsVersion: 1,
  jobsVersion: 1,
  ...over
})

/** Freeze recursively, so any code that mutates a cached response body throws. */
function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    Object.values(value).forEach(deepFreeze)
  }
  return value
}

const withoutFetchedAt = ({ fetchedAt, ...rest }) => rest

describe('fetchPipeline: conditional requests (ETag)', () => {
  test('the first request is unconditional', async () => {
    const fetchImpl = fakeFetch(etagGithub(freshState()))
    await adapterWith(fetchImpl).fetchPipeline(makeService())
    assert.equal(fetchImpl.calls[0].headers['If-None-Match'], undefined)
  })

  test('a repeat refresh sends the stored ETag; on 304 it reuses the data and makes no jobs request', async () => {
    const fetchImpl = fakeFetch(etagGithub(freshState()))
    const adapter = adapterWith(fetchImpl)
    const first = await adapter.fetchPipeline(makeService())
    const second = await adapter.fetchPipeline(makeService())

    assert.equal(fetchImpl.calls.length, 3, 'runs + jobs, then only runs')
    assert.equal(fetchImpl.calls[2].headers['If-None-Match'], '"runs-1-/repos/acme/api/actions/runs"')
    assert.deepEqual(withoutFetchedAt(second), withoutFetchedAt(first))
    assert.equal(adapter.stats().notModified, 1)
  })

  test('a 304 still moves fetchedAt forward, because the data was just confirmed current', async () => {
    let clock = new Date('2026-09-04T10:00:00Z')
    const adapter = adapterWith(fakeFetch(etagGithub(freshState())), { now: () => clock })
    const first = await adapter.fetchPipeline(makeService())
    clock = new Date('2026-09-04T10:00:30Z')
    const second = await adapter.fetchPipeline(makeService())
    assert.equal(adapter.stats().notModified, 1, 'the second refresh really was a 304')
    assert.equal(first.fetchedAt, '2026-09-04T10:00:00.000Z')
    assert.equal(second.fetchedAt, '2026-09-04T10:00:30.000Z')
  })

  test('a changed run list (200 with a new ETag) replaces the cached data, and the new ETag is used next', async () => {
    const state = freshState()
    const fetchImpl = fakeFetch(etagGithub(state))
    const adapter = adapterWith(fetchImpl)
    assert.equal((await adapter.fetchPipeline(makeService())).status, 'green')

    state.runs = [makeRun({ id: 2, conclusion: 'failure' })]
    state.runsVersion = 2
    const changed = await adapter.fetchPipeline(makeService())
    assert.equal(changed.status, 'red', 'a 304 must never mask a real change')
    assert.equal(changed.runId, 2)

    const callsBefore = fetchImpl.calls.length
    await adapter.fetchPipeline(makeService())
    const runsCall = fetchImpl.calls.slice(callsBefore).find((c) => !c.path.endsWith('/jobs'))
    assert.equal(runsCall.headers['If-None-Match'], '"runs-2-/repos/acme/api/actions/runs"')
  })

  test('each service keeps its own ETag', async () => {
    const fetchImpl = fakeFetch(etagGithub(freshState()))
    const adapter = adapterWith(fetchImpl)
    await adapter.fetchPipeline(makeService({ id: 'a', dataSourceId: 'acme/a' }))
    await adapter.fetchPipeline(makeService({ id: 'b', dataSourceId: 'acme/b' }))
    const firstCallForB = fetchImpl.calls.find((c) => c.path.startsWith('/repos/acme/b/'))
    assert.equal(firstCallForB.headers['If-None-Match'], undefined)
  })

  test('jobs of a run that is still going are re-fetched each time, but conditionally', async () => {
    const state = freshState({ runs: [makeRun({ id: 7, status: 'in_progress', conclusion: null })] })
    const fetchImpl = fakeFetch(etagGithub(state))
    const adapter = adapterWith(fetchImpl)
    const first = await adapter.fetchPipeline(makeService())
    const second = await adapter.fetchPipeline(makeService())

    assert.equal(fetchImpl.calls.length, 4, 'runs and jobs, twice')
    assert.equal(fetchImpl.calls[3].headers['If-None-Match'], '"jobs-1-/repos/acme/api/actions/runs/7/jobs"')
    assert.deepEqual(withoutFetchedAt(second), withoutFetchedAt(first))
    assert.equal(adapter.stats().notModified, 2)
  })

  test('a different run has a different jobs URL, so the old jobs ETag is not sent for it', async () => {
    const state = freshState({ runs: [makeRun({ id: 7, status: 'in_progress', conclusion: null })] })
    const fetchImpl = fakeFetch(etagGithub(state))
    const adapter = adapterWith(fetchImpl)
    await adapter.fetchPipeline(makeService())

    state.runs = [makeRun({ id: 8, status: 'in_progress', conclusion: null })]
    state.runsVersion = 2
    await adapter.fetchPipeline(makeService())

    const jobsFor8 = fetchImpl.calls.find((c) => c.path.endsWith('/runs/8/jobs'))
    assert.equal(jobsFor8.headers['If-None-Match'], undefined)
  })

  test('a 304 nobody asked for is an error, not a crash', async () => {
    const adapter = adapterWith(fakeFetch(() => new Response(null, { status: 304 })))
    await assert.rejects(adapter.fetchPipeline(makeService()), (err) => {
      assert.ok(err instanceof AdapterError)
      assert.match(err.message, /304/)
      return true
    })
  })

  test('an error response never stores an ETag', async () => {
    let calls = 0
    const fetchImpl = fakeFetch(() =>
      ++calls === 1 ? jsonResponse({}, { status: 404, headers: { etag: '"err-1"' } }) : jsonResponse({ workflow_runs: [] })
    )
    const adapter = adapterWith(fetchImpl)
    await assert.rejects(adapter.fetchPipeline(makeService()), /404|not found/i)
    await adapter.fetchPipeline(makeService())
    assert.equal(fetchImpl.calls[1].headers['If-None-Match'], undefined)
  })

  test('cached response bodies are never mutated by the mapping', async () => {
    // At least two runs and two jobs: reverse()/sort() on one element writes nothing, so would go unnoticed
    const state = freshState({
      runs: [makeRun({ id: 2 }), makeRun({ id: 1 })],
      jobs: [makeJob({ name: 'build' }), makeJob({ name: 'test' })],
      freezeBodies: true
    })
    const adapter = adapterWith(fakeFetch(etagGithub(state)))
    await adapter.fetchPipeline(makeService())
    await adapter.fetchPipeline(makeService()) // 304: maps the cached (frozen) body again
    await adapter.fetchPipeline(makeService())
    assert.equal(adapter.stats().notModified, 2)
  })
})

describe('adapter stats', () => {
  test('start empty', () => {
    const adapter = adapterWith(fakeFetch(etagGithub(freshState())))
    assert.deepEqual(adapter.stats(), { requests: 0, notModified: 0, rateLimit: null })
  })

  test('count every request, including 304s, and remember the latest rate-limit headers', async () => {
    const adapter = adapterWith(fakeFetch(etagGithub(freshState())))
    await adapter.fetchPipeline(makeService())
    await adapter.fetchPipeline(makeService())
    assert.deepEqual(adapter.stats(), {
      requests: 3,
      notModified: 1,
      rateLimit: { limit: 5000, remaining: 4988, resetAt: new Date(1788517200 * 1000).toISOString() }
    })
  })

  test('rateLimit stays null when GitHub sends no rate-limit headers', async () => {
    const adapter = adapterWith(fakeFetch(happyRoute()))
    await adapter.fetchPipeline(makeService())
    assert.equal(adapter.stats().rateLimit, null)
  })

  test('the returned object is a snapshot, not a live view', async () => {
    const adapter = adapterWith(fakeFetch(etagGithub(freshState())))
    const snapshot = adapter.stats()
    snapshot.requests = 999
    assert.equal(adapter.stats().requests, 0)
  })
})
