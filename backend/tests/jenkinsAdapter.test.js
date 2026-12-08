import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { createJenkinsAdapter } from '../src/adapters/jenkinsAdapter.js'
import { AdapterError, AuthError, RateLimitError } from '../src/errors.js'
import { makeService, jsonResponse } from './helpers.js'
import {
  T0,
  makeBuild,
  makeRunningBuild,
  makeJenkinsJob,
  makeMultibranch,
  makeStage,
  makeDescribe
} from './jenkinsFixtures.js'

const NOW = new Date('2026-09-04T10:45:00Z')
const URL_ = 'https://ci.example.com/jenkins'
const service = makeService({ id: 'api', dataSource: 'jenkins', dataSourceId: 'team/api' })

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

const isDescribe = (u) => u.pathname.endsWith('/wfapi/describe')

/** `state` can be changed between calls: { job, describe } (describe: null answers 404). */
const route = (state) => (u) => {
  if (!isDescribe(u)) return jsonResponse(state.job)
  return state.describe ? jsonResponse(state.describe) : jsonResponse('not found', { status: 404 })
}

const happy = () => ({ job: makeJenkinsJob(), describe: makeDescribe() })
const adapterWith = (fetchImpl, options = {}) => createJenkinsAdapter({ url: URL_, fetchImpl, now: () => NOW, ...options })
const describeCalls = (fetchImpl) => fetchImpl.calls.filter((c) => c.path.endsWith('/wfapi/describe')).length

const errorFrom = async (fetchImpl, options = {}, target = service) => {
  try {
    await adapterWith(fetchImpl, options).fetchPipeline(target)
  } catch (err) {
    return err
  }
  assert.fail('expected an error')
}
const failWith = (status, headers = {}, options = {}) =>
  errorFrom(fakeFetch(() => jsonResponse({ message: 'nope' }, { status, headers })), options)

describe('identity', () => {
  test('is the "jenkins" source and calls itself Jenkins', () => {
    const adapter = createJenkinsAdapter({ url: URL_ })
    assert.equal(adapter.id, 'jenkins')
    assert.equal(adapter.label, 'Jenkins')
  })
})

describe('requests', () => {
  test('asks for the job, then the stages of the chosen build, under the configured URL', async () => {
    const fetchImpl = fakeFetch(route(happy()))
    const pipeline = await adapterWith(fetchImpl).fetchPipeline(service)
    assert.deepEqual(fetchImpl.calls.map((c) => c.path), [
      '/jenkins/job/team/job/api/api/json',
      '/jenkins/job/team/job/api/42/wfapi/describe'
    ])
    assert.equal(pipeline.status, 'green')
    assert.equal(pipeline.stages.build.status, 'passed')
    assert.equal(pipeline.runUrl, `${URL_}/job/team/job/api/42/`)
    assert.equal(pipeline.branch, null, 'not a multibranch job: no branch is claimed')
    assert.equal(pipeline.fetchedAt, NOW.toISOString())
  })

  test('the tree filter is percent-encoded (a Jenkins behind Tomcat answers 400 to raw brackets)', async () => {
    const fetchImpl = fakeFetch(route(happy()))
    await adapterWith(fetchImpl).fetchPipeline(service)
    const { href, params } = fetchImpl.calls[0]
    assert.doesNotMatch(href, /[[\]{}]/)
    assert.match(params.tree, /builds\[number,.*\]\{0,20\}/)
    assert.doesNotMatch(params.tree, /email|url/i, 'no addresses are asked for, nor links we would not follow')
  })

  test('sends user and API token as HTTP Basic', async () => {
    const fetchImpl = fakeFetch(route(happy()))
    await adapterWith(fetchImpl, { user: 'ci-reader', token: 'test-token' }).fetchPipeline(service)
    const expected = `Basic ${Buffer.from('ci-reader:test-token').toString('base64')}`
    assert.deepEqual(fetchImpl.calls.map((c) => c.headers.Authorization), [expected, expected])
  })

  test('sends no Authorization without credentials, and identifies itself', async () => {
    const fetchImpl = fakeFetch(route(happy()))
    await adapterWith(fetchImpl).fetchPipeline(service)
    assert.equal(fetchImpl.calls[0].headers.Authorization, undefined)
    assert.equal(fetchImpl.calls[0].headers['User-Agent'], 'devops-galaxy')
  })

  test('every request has a timeout signal', async () => {
    const fetchImpl = fakeFetch(route(happy()))
    await adapterWith(fetchImpl).fetchPipeline(service)
    assert.deepEqual(fetchImpl.calls.map((c) => c.signal instanceof AbortSignal), [true, true])
  })

  test('never follows a link Jenkins sends: the credentials go only to the configured URL', async () => {
    const hostile = makeBuild({ url: 'https://attacker.example/job/x/42/' })
    const fetchImpl = fakeFetch(route({ job: makeJenkinsJob([hostile]), describe: makeDescribe() }))
    const pipeline = await adapterWith(fetchImpl, { user: 'u', token: 't' }).fetchPipeline(service)
    assert.deepEqual(fetchImpl.calls.map((c) => c.href.startsWith(`${URL_}/`)), [true, true])
    assert.equal(pipeline.runUrl, `${URL_}/job/team/job/api/42/`)
    assert.doesNotMatch(JSON.stringify(pipeline), /attacker/)
  })

  test('a build number that is not a number is refused rather than put into a URL', async () => {
    const fetchImpl = fakeFetch(route({ job: makeJenkinsJob([makeBuild({ number: '../../x' })]), describe: makeDescribe() }))
    const err = await errorFrom(fetchImpl)
    assert.ok(err instanceof AdapterError)
    assert.equal(fetchImpl.calls.length, 1)
  })

  test('a job with no builds is null, and no stages are asked for', async () => {
    const fetchImpl = fakeFetch(route({ job: makeJenkinsJob([]), describe: null }))
    assert.equal(await adapterWith(fetchImpl).fetchPipeline(service), null)
    assert.equal(fetchImpl.calls.length, 1)
  })

  test('only aborted builds is null too', async () => {
    const fetchImpl = fakeFetch(route({ job: makeJenkinsJob([makeBuild({ result: 'ABORTED' })]), describe: null }))
    assert.equal(await adapterWith(fetchImpl).fetchPipeline(service), null)
    assert.equal(fetchImpl.calls.length, 1, 'it did ask')
  })
})

describe('multibranch', () => {
  const multibranch = (branchJob) => (u) => {
    if (isDescribe(u)) return jsonResponse(makeDescribe())
    if (u.pathname === '/jenkins/job/team/job/api/api/json') return jsonResponse(makeMultibranch())
    return branchJob(u)
  }

  test('the service\'s branch is the last step of the path', async () => {
    const fetchImpl = fakeFetch(multibranch(() => jsonResponse(makeJenkinsJob())))
    const pipeline = await adapterWith(fetchImpl).fetchPipeline({ ...service, branch: 'release/1.x' })
    assert.deepEqual(fetchImpl.calls.map((c) => c.path), [
      '/jenkins/job/team/job/api/api/json',
      '/jenkins/job/team/job/api/job/release%252F1.x/api/json',
      '/jenkins/job/team/job/api/job/release%252F1.x/42/wfapi/describe'
    ])
    assert.equal(pipeline.branch, 'release/1.x')
    assert.equal(pipeline.runUrl, `${URL_}/job/team/job/api/job/release%252F1.x/42/`)
  })

  test('a branch that is not there says which branch, and does not blame the whole system', async () => {
    const fetchImpl = fakeFetch(multibranch(() => jsonResponse('nope', { status: 404 })))
    const err = await errorFrom(fetchImpl)
    assert.ok(err instanceof AdapterError && !(err instanceof AuthError))
    assert.match(err.message, /"main".*\(404\)/)
  })

  test('a folder inside the branch step is refused, not followed further', async () => {
    const fetchImpl = fakeFetch(multibranch(() => jsonResponse(makeMultibranch())))
    const err = await errorFrom(fetchImpl)
    assert.match(err.message, /not a job/)
    assert.equal(fetchImpl.calls.length, 2)
  })
})

describe('an answer that says nothing', () => {
  test('{} is an error, never "no runs" (ci.jenkins.io answers that to every anonymous API call)', async () => {
    const err = await errorFrom(fakeFetch(() => jsonResponse({})))
    assert.ok(err instanceof AdapterError)
    assert.match(err.message, /without a list of builds/)
  })

  test('a page that is not JSON (a login page from a proxy) is an expected failure, not a bug', async () => {
    const html = () => new Response('<html>Sign in</html>', { status: 200, headers: { 'content-type': 'text/html' } })
    const err = await errorFrom(fakeFetch(html))
    assert.ok(err instanceof AdapterError)
    assert.match(err.message, /not JSON/)
  })

  test('stage data without a list of stages is an error', async () => {
    const err = await errorFrom(fakeFetch(route({ job: makeJenkinsJob(), describe: { status: 'SUCCESS' } })))
    assert.ok(err instanceof AdapterError)
  })
})

describe('stages', () => {
  test('no Pipeline plugin, or a freestyle job (404): the build\'s status, no stages', async () => {
    const fetchImpl = fakeFetch(route({ job: makeJenkinsJob([makeBuild({ result: 'FAILURE' })]), describe: null }))
    const pipeline = await adapterWith(fetchImpl).fetchPipeline(service)
    assert.equal(pipeline.status, 'red')
    assert.deepEqual(pipeline.stages, {})
    assert.deepEqual(pipeline.jobs, [])
  })

  test('any other failure of the stage request fails the refresh, so old data is not mixed with new', async () => {
    for (const status of [500, 403]) {
      const fetchImpl = fakeFetch((u) => (isDescribe(u) ? jsonResponse('x', { status }) : jsonResponse(makeJenkinsJob())))
      const err = await errorFrom(fetchImpl)
      assert.ok(err instanceof AdapterError, `status ${status}`)
    }
  })

  test('a finished build\'s stages are asked for once, also when there are none', async () => {
    for (const describe_ of [makeDescribe(), null]) {
      const state = { job: makeJenkinsJob(), describe: describe_ }
      const fetchImpl = fakeFetch(route(state))
      const adapter = adapterWith(fetchImpl)
      const first = await adapter.fetchPipeline(service)
      const second = await adapter.fetchPipeline(service)
      assert.equal(describeCalls(fetchImpl), 1)
      assert.deepEqual(second.stages, first.stages)
    }
  })

  test('a new build is asked about, and so is a re-created job reusing a number', async () => {
    const state = happy()
    const fetchImpl = fakeFetch(route(state))
    const adapter = adapterWith(fetchImpl)
    await adapter.fetchPipeline(service)
    state.job = makeJenkinsJob([makeBuild({ number: 43 })])
    await adapter.fetchPipeline(service)
    assert.equal(describeCalls(fetchImpl), 2)
    state.job = makeJenkinsJob([makeBuild({ number: 43, timestamp: T0 + 999_000 })])
    await adapter.fetchPipeline(service)
    assert.equal(describeCalls(fetchImpl), 3)
  })

  test('a running build is asked about every time', async () => {
    const state = { job: makeJenkinsJob([makeRunningBuild()]), describe: makeDescribe([makeStage({ status: 'IN_PROGRESS' })], { status: 'IN_PROGRESS' }) }
    const fetchImpl = fakeFetch(route(state))
    const adapter = adapterWith(fetchImpl)
    assert.equal((await adapter.fetchPipeline(service)).stages.build.status, 'running')
    state.describe = makeDescribe([makeStage({ status: 'FAILED' })], { status: 'IN_PROGRESS' })
    assert.equal((await adapter.fetchPipeline(service)).stages.build.status, 'failed')
    assert.equal(describeCalls(fetchImpl), 2)
  })
})

describe('the queue', () => {
  const queued = { inQueue: true, queueItem: { inQueueSince: T0 + 400_000 } }

  test('a build waiting in the queue is shown as queued, with no stage request', async () => {
    const fetchImpl = fakeFetch(route({ job: makeJenkinsJob([makeBuild()], queued), describe: makeDescribe() }))
    const pipeline = await adapterWith(fetchImpl).fetchPipeline(service)
    assert.equal(pipeline.runState, 'queued')
    assert.equal(pipeline.status, 'orange')
    assert.equal(pipeline.runUrl, `${URL_}/job/team/job/api/`)
    assert.equal(describeCalls(fetchImpl), 0)
  })

  test('a first build that has not started yet is queued, not "no runs"', async () => {
    const fetchImpl = fakeFetch(route({ job: makeJenkinsJob([], queued), describe: null }))
    assert.equal((await adapterWith(fetchImpl).fetchPipeline(service)).runState, 'queued')
  })

  test('while one is running, the running one is shown, not the next in line', async () => {
    const state = { job: makeJenkinsJob([makeRunningBuild(), makeBuild()], queued), describe: makeDescribe([], { status: 'IN_PROGRESS' }) }
    const pipeline = await adapterWith(fakeFetch(route(state))).fetchPipeline(service)
    assert.equal(pipeline.runState, 'running')
    assert.equal(pipeline.runNumber, 43)
  })
})

describe('errors', () => {
  test('401 with credentials: the whole system\'s problem, naming the settings', async () => {
    const err = await failWith(401, {}, { user: 'u', token: 'secret-token' })
    assert.ok(err instanceof AuthError)
    assert.match(err.message, /Jenkins rejected the credentials \(401\).*JENKINS_USER.*JENKINS_TOKEN/)
    assert.doesNotMatch(err.message, /secret-token/)
  })

  test('401 without credentials says to set them', async () => {
    const err = await failWith(401)
    assert.ok(err instanceof AuthError)
    assert.match(err.message, /requires credentials \(401\)/)
  })

  test('403 is about one job: it must not pause every Jenkins service', async () => {
    const err = await failWith(403, {}, { user: 'u', token: 't' })
    assert.ok(err instanceof AdapterError && !(err instanceof AuthError))
    assert.match(err.message, /refused access \(403\)/)
  })

  test('404, a server error, and a rate limit from a proxy', async () => {
    assert.match((await failWith(404)).message, /Job not found \(404\)/)
    assert.match((await failWith(503)).message, /Jenkins responded with 503/)
    const limited = await failWith(429, { 'retry-after': '120' })
    assert.ok(limited instanceof RateLimitError)
    assert.equal(limited.resetAt.toISOString(), new Date(NOW.getTime() + 120_000).toISOString())
  })

  test('a connection failure and a timeout are AdapterErrors', async () => {
    const refused = await errorFrom(async () => {
      throw new TypeError('fetch failed')
    })
    assert.ok(refused instanceof AdapterError)
    assert.match(refused.message, /Jenkins request failed: fetch failed/)
    const slow = await errorFrom(
      (url, { signal }) =>
        new Promise((_, reject) => {
          const keepAlive = setTimeout(() => {}, 5_000)
          signal.addEventListener('abort', () => {
            clearTimeout(keepAlive)
            reject(signal.reason)
          })
        }),
      { timeoutMs: 20 }
    )
    assert.match(slow.message, /Jenkins request failed: timed out after 20ms/)
  })

  test('a timeout while the answer is still arriving is the same expected failure, not a bug', async () => {
    const stalled = {
      ok: true,
      status: 200,
      headers: new Headers(),
      json: () => Promise.reject(new DOMException('aborted', 'TimeoutError'))
    }
    const err = await errorFrom(async () => stalled, { timeoutMs: 20 })
    assert.ok(err instanceof AdapterError)
    assert.match(err.message, /Jenkins request failed: timed out after 20ms/)
  })

  test('counts its requests', async () => {
    const fetchImpl = fakeFetch(route(happy()))
    const adapter = adapterWith(fetchImpl)
    await adapter.fetchPipeline(service)
    assert.equal(adapter.stats().requests, 2)
  })
})
