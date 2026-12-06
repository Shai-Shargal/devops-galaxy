import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import {
  runStatus,
  runState,
  pickRun,
  isTrackedBranchRun,
  stageForJob,
  jobStageStatus,
  buildStages,
  normalizePipeline
} from '../src/adapters/githubMapping.js'
import { makeRun, makeJob, makeService } from './helpers.js'

describe('runStatus', () => {
  const cases = [
    [{ status: 'in_progress', conclusion: null }, 'orange'],
    [{ status: 'queued', conclusion: null }, 'orange'],
    [{ status: 'waiting', conclusion: null }, 'orange'],
    [{ status: 'completed', conclusion: 'success' }, 'green'],
    [{ status: 'completed', conclusion: 'failure' }, 'red'],
    [{ status: 'completed', conclusion: 'timed_out' }, 'red'],
    [{ status: 'completed', conclusion: 'startup_failure' }, 'red'],
    [{ status: 'completed', conclusion: 'action_required' }, 'red'],
    [{ status: 'completed', conclusion: 'cancelled' }, null],
    [{ status: 'completed', conclusion: 'skipped' }, null],
    [{ status: 'completed', conclusion: 'neutral' }, null],
    [{ status: 'completed', conclusion: 'stale' }, null]
  ]
  for (const [run, expected] of cases) {
    test(`${run.status}/${run.conclusion} -> ${expected}`, () => {
      assert.equal(runStatus(run), expected)
    })
  }
})

describe('isTrackedBranchRun', () => {
  test('accepts push, schedule and manual runs from the repo itself', () => {
    for (const event of ['push', 'schedule', 'workflow_dispatch']) {
      assert.equal(isTrackedBranchRun(makeRun({ event }), 'acme/api'), true, event)
    }
  })

  test('rejects pull request events', () => {
    for (const event of ['pull_request', 'pull_request_target', 'pull_request_review']) {
      assert.equal(isTrackedBranchRun(makeRun({ event }), 'acme/api'), false, event)
    }
  })

  test('rejects runs whose head repository is a fork', () => {
    const run = makeRun({ head_repository: { full_name: 'stranger/api' } })
    assert.equal(isTrackedBranchRun(run, 'acme/api'), false)
  })

  test('compares repository names case-insensitively', () => {
    const run = makeRun({ head_repository: { full_name: 'Acme/API' } })
    assert.equal(isTrackedBranchRun(run, 'acme/api'), true)
  })

  test('does not reject when head repository info is missing', () => {
    assert.equal(isTrackedBranchRun(makeRun({ head_repository: undefined }), 'acme/api'), true)
  })
})

describe('pickRun', () => {
  test('picks the newest run when it is decisive', () => {
    const picked = pickRun([makeRun({ id: 1 }), makeRun({ id: 2, conclusion: 'failure' })], 'acme/api')
    assert.equal(picked.run.id, 1)
    assert.equal(picked.status, 'green')
  })

  test('an in-progress run wins over older completed runs', () => {
    const runs = [makeRun({ id: 1, status: 'in_progress', conclusion: null }), makeRun({ id: 2 })]
    assert.deepEqual(
      { id: pickRun(runs, 'acme/api').run.id, status: pickRun(runs, 'acme/api').status },
      { id: 1, status: 'orange' }
    )
  })

  test('looks past cancelled and skipped runs to the last meaningful one', () => {
    const runs = [
      makeRun({ id: 1, conclusion: 'cancelled' }),
      makeRun({ id: 2, conclusion: 'skipped' }),
      makeRun({ id: 3, conclusion: 'failure' })
    ]
    const picked = pickRun(runs, 'acme/api')
    assert.equal(picked.run.id, 3)
    assert.equal(picked.status, 'red')
  })

  test('returns null when nothing is decisive or the list is empty', () => {
    assert.equal(pickRun([], 'acme/api'), null)
    assert.equal(pickRun([makeRun({ conclusion: 'cancelled' })], 'acme/api'), null)
  })

  test("a stranger's failing fork PR on a same-named branch does not turn the service red", () => {
    // Regression: seen live with expressjs/express — the newest run on "master"
    // was a failed pull_request run from a contributor's fork.
    const runs = [
      makeRun({
        id: 3,
        event: 'pull_request',
        conclusion: 'failure',
        head_branch: 'master',
        head_repository: { full_name: 'stranger/api' }
      }),
      makeRun({ id: 2, event: 'push', conclusion: 'success' })
    ]
    const picked = pickRun(runs, 'acme/api')
    assert.equal(picked.run.id, 2)
    assert.equal(picked.status, 'green')
  })

  test('returns null when every run is a pull request', () => {
    const runs = [makeRun({ event: 'pull_request' }), makeRun({ event: 'pull_request' })]
    assert.equal(pickRun(runs, 'acme/api'), null)
  })
})

describe('stageForJob', () => {
  const cases = [
    ['build', 'build'],
    ['Lint', 'build'],
    ['test (ubuntu-latest, node 20)', 'test'],
    ['e2e', 'test'],
    ['deploy-production', 'deploy'],
    ['Publish to npm', 'deploy'],
    ['Build and deploy', 'deploy'],
    ['test-build', 'test'],
    ['Label PR', null],
    ['ci', null]
  ]
  for (const [name, expected] of cases) {
    test(`"${name}" -> ${expected}`, () => assert.equal(stageForJob(name), expected))
  }
})

describe('jobStageStatus', () => {
  test('maps GitHub job states to the stage vocabulary', () => {
    assert.equal(jobStageStatus(makeJob({ status: 'in_progress', conclusion: null })), 'running')
    assert.equal(jobStageStatus(makeJob({ status: 'queued', conclusion: null })), 'running')
    assert.equal(jobStageStatus(makeJob({ conclusion: 'success' })), 'passed')
    assert.equal(jobStageStatus(makeJob({ conclusion: 'neutral' })), 'passed')
    assert.equal(jobStageStatus(makeJob({ conclusion: 'failure' })), 'failed')
    assert.equal(jobStageStatus(makeJob({ conclusion: 'timed_out' })), 'failed')
    assert.equal(jobStageStatus(makeJob({ conclusion: 'skipped' })), 'skipped')
    assert.equal(jobStageStatus(makeJob({ conclusion: 'cancelled' })), 'skipped')
  })
})

describe('buildStages', () => {
  test('groups jobs by stage and omits stages with no jobs', () => {
    const stages = buildStages([makeJob({ name: 'build' }), makeJob({ name: 'test' })])
    assert.deepEqual(Object.keys(stages).sort(), ['build', 'test'])
    assert.equal(stages.build.status, 'passed')
    assert.equal(stages.build.duration, 330)
  })

  test('a matrix of jobs in one stage: worst status wins, duration is the wall-clock span', () => {
    const stages = buildStages([
      makeJob({ name: 'test (node 18)', started_at: '2026-09-04T10:00:00Z', completed_at: '2026-09-04T10:04:00Z' }),
      makeJob({
        name: 'test (node 20)',
        conclusion: 'failure',
        started_at: '2026-09-04T10:01:00Z',
        completed_at: '2026-09-04T10:06:00Z'
      })
    ])
    assert.equal(stages.test.status, 'failed')
    assert.equal(stages.test.startedAt, '2026-09-04T10:00:00Z')
    assert.equal(stages.test.completedAt, '2026-09-04T10:06:00Z')
    assert.equal(stages.test.duration, 360)
  })

  test('a stage with an unfinished job is running with no completion time', () => {
    const stages = buildStages([
      makeJob({ name: 'test (a)' }),
      makeJob({ name: 'test (b)', status: 'in_progress', conclusion: null, completed_at: null })
    ])
    assert.equal(stages.test.status, 'running')
    assert.equal(stages.test.completedAt, null)
    assert.equal(stages.test.duration, null)
  })

  test('returns an empty object when no job matches a stage', () => {
    assert.deepEqual(buildStages([makeJob({ name: 'Label PR' })]), {})
    assert.deepEqual(buildStages([]), {})
  })
})

describe('normalizePipeline', () => {
  const service = makeService()
  const fetchedAt = '2026-09-04T10:35:45Z'

  test('maps a completed run to the API shape', () => {
    const p = normalizePipeline({ service, run: makeRun(), status: 'green', jobs: [makeJob()], fetchedAt })
    assert.equal(p.serviceId, 'api')
    assert.equal(p.status, 'green')
    assert.equal(p.runId, 1001)
    assert.equal(p.runNumber, 42)
    assert.equal(p.branch, 'main')
    assert.equal(p.triggeredBy, 'alice-bot')
    assert.equal(p.triggeredAt, '2026-09-04T10:00:00Z')
    assert.equal(p.completedAt, '2026-09-04T10:25:00Z')
    assert.equal(p.totalDuration, 1500)
    assert.equal(p.fetchedAt, fetchedAt)
    assert.deepEqual(p.lastCommit, {
      hash: 'abc123def456',
      message: 'Fix API response parsing',
      author: 'Alice Chen',
      url: 'https://github.com/acme/api/commit/abc123def456',
      pushedAt: '2026-09-04T09:55:00Z'
    })
  })

  test('never carries a commit author email (the API is unauthenticated, so it would be public)', () => {
    const p = normalizePipeline({ service, run: makeRun(), status: 'green', jobs: [makeJob()], fetchedAt })
    assert.equal('authorEmail' in p.lastCommit, false)
    assert.ok(!JSON.stringify(p).includes('alice@example.com'), 'the address appears nowhere in the pipeline')
  })

  test('an in-progress run has no completedAt or totalDuration', () => {
    const run = makeRun({ status: 'in_progress', conclusion: null })
    const p = normalizePipeline({ service, run, status: 'orange', jobs: [], fetchedAt })
    assert.equal(p.completedAt, null)
    assert.equal(p.totalDuration, null)
  })

  test('tolerates a run with no head_commit', () => {
    const run = makeRun({ head_commit: null })
    const p = normalizePipeline({ service, run, status: 'green', jobs: [], fetchedAt })
    assert.equal(p.lastCommit.message, '')
    assert.equal(p.lastCommit.author, 'alice')
    assert.equal(p.lastCommit.pushedAt, null)
  })

  test('falls back to the actor when there is no triggering actor', () => {
    const run = makeRun({ triggering_actor: undefined })
    assert.equal(normalizePipeline({ service, run, status: 'green', jobs: [], fetchedAt }).triggeredBy, 'alice')
  })
})

describe('runState', () => {
  // Orange alone cannot say whether a run is working, queued behind a busy runner or waiting for a person
  const cases = [
    [{ status: 'in_progress' }, 'running'],
    [{ status: 'queued' }, 'queued'],
    [{ status: 'requested' }, 'queued'],
    [{ status: 'pending' }, 'queued'],
    [{ status: 'waiting' }, 'waiting'],
    [{ status: 'completed', conclusion: 'success' }, 'completed'],
    [{ status: 'completed', conclusion: 'failure' }, 'completed'],
    // a status GitHub adds one day: still "orange = in progress", never a crash or a guess of "completed"
    [{ status: 'something_new' }, 'running'],
    [{}, 'running']
  ]
  for (const [run, expected] of cases) {
    test(`${run.status ?? '(no status)'} -> ${expected}`, () => {
      assert.equal(runState(run), expected)
    })
  }
})

describe('normalizePipeline runState', () => {
  const service = makeService()
  const fetchedAt = '2026-09-04T10:35:45Z'
  for (const [status, expected] of [['in_progress', 'running'], ['queued', 'queued'], ['waiting', 'waiting']]) {
    test(`a ${status} run is reported as "${expected}"`, () => {
      const run = makeRun({ status, conclusion: null })
      assert.equal(normalizePipeline({ service, run, status: 'orange', jobs: [], fetchedAt }).runState, expected)
    })
  }
  test('a finished run is "completed"', () => {
    assert.equal(normalizePipeline({ service, run: makeRun(), status: 'green', jobs: [], fetchedAt }).runState, 'completed')
  })
})
