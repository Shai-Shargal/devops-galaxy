import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import {
  pipelineStatus,
  pipelineState,
  pickPipeline,
  gitlabJobStatus,
  buildGitlabStages,
  normalizeGitlabPipeline,
  gitlabServiceRules
} from '../src/adapters/gitlabMapping.js'
import { makeGlPipeline, makeGlJob } from './gitlabFixtures.js'
import { makeService } from './helpers.js'

describe('pipelineStatus: the colour', () => {
  const expected = {
    success: 'green',
    failed: 'red',
    running: 'orange',
    pending: 'orange',
    created: 'orange',
    preparing: 'orange',
    waiting_for_resource: 'orange',
    waiting_for_callback: 'orange',
    scheduled: 'orange',
    canceling: 'orange',
    manual: 'orange',
    canceled: null,
    skipped: null,
    some_status_gitlab_adds_later: 'orange'
  }
  for (const [status, colour] of Object.entries(expected)) {
    test(`${status} -> ${colour}`, () => {
      assert.equal(pipelineStatus({ status }), colour)
    })
  }
})

describe('pipelineState: what an unfinished pipeline is doing', () => {
  const expected = {
    success: 'completed',
    failed: 'completed',
    running: 'running',
    canceling: 'running',
    pending: 'queued',
    created: 'queued',
    preparing: 'queued',
    waiting_for_resource: 'queued',
    waiting_for_callback: 'queued',
    scheduled: 'queued',
    manual: 'waiting',
    some_status_gitlab_adds_later: 'running'
  }
  for (const [status, state] of Object.entries(expected)) {
    test(`${status} -> ${state}`, () => {
      assert.equal(pipelineState({ status }), state)
    })
  }
})

describe('pickPipeline', () => {
  test('takes the newest pipeline that says something about health', () => {
    const picked = pickPipeline([
      makeGlPipeline({ id: 3, status: 'canceled' }),
      makeGlPipeline({ id: 2, status: 'skipped' }),
      makeGlPipeline({ id: 1, status: 'failed' })
    ])
    assert.equal(picked.pipeline.id, 1)
    assert.equal(picked.status, 'red')
  })

  test('ignores merge-request, external pull-request and child pipelines: they are not the branch\'s health', () => {
    for (const source of ['merge_request_event', 'external_pull_request_event', 'parent_pipeline', 'ondemand_dast_scan']) {
      const picked = pickPipeline([makeGlPipeline({ id: 2, status: 'failed', source }), makeGlPipeline({ id: 1 })])
      assert.equal(picked.pipeline.id, 1, source)
    }
  })

  test('keeps pushes, schedules, web, api and trigger pipelines', () => {
    for (const source of ['push', 'schedule', 'web', 'api', 'trigger', 'pipeline']) {
      assert.equal(pickPipeline([makeGlPipeline({ source })])?.status, 'green', source)
    }
  })

  test('is null when nothing qualifies', () => {
    assert.equal(pickPipeline([]), null)
    assert.equal(pickPipeline([makeGlPipeline({ status: 'canceled' })]), null)
  })
})

describe('gitlabJobStatus', () => {
  const cases = [
    [{ status: 'success' }, 'passed'],
    [{ status: 'failed' }, 'failed'],
    [{ status: 'running' }, 'running'],
    [{ status: 'pending' }, 'running'],
    [{ status: 'created' }, 'running'],
    [{ status: 'canceled' }, 'skipped'],
    [{ status: 'skipped' }, 'skipped'],
    // A manual job nobody has to run did not run; one that blocks the pipeline is still to come
    [{ status: 'manual', allow_failure: true }, 'skipped'],
    [{ status: 'manual', allow_failure: false }, 'running']
  ]
  for (const [job, expected] of cases) {
    test(`${job.status}${job.allow_failure === undefined ? '' : ` (allow_failure ${job.allow_failure})`} -> ${expected}`, () => {
      assert.equal(gitlabJobStatus(job), expected)
    })
  }
})

describe('buildGitlabStages: GitLab\'s own stage names, sorted into build / test / deploy', () => {
  test('the stage name decides, not the job name', () => {
    const stages = buildGitlabStages([
      makeGlJob({ name: 'unit-tests', stage: 'build' }),
      makeGlJob({ name: 'compile-all', stage: 'test' }),
      makeGlJob({ name: 'x', stage: 'release' })
    ])
    assert.deepEqual(Object.keys(stages).sort(), ['build', 'deploy', 'test'])
  })

  test('"checks" counts as build and "release" as deploy (real gitlab-org/cli stage names)', () => {
    assert.deepEqual(Object.keys(buildGitlabStages([makeGlJob({ stage: 'checks' })])), ['build'])
    assert.deepEqual(Object.keys(buildGitlabStages([makeGlJob({ stage: 'release' })])), ['deploy'])
  })

  test('a stage name that says nothing falls back to the job name; neither saying anything leaves it out', () => {
    assert.deepEqual(Object.keys(buildGitlabStages([makeGlJob({ stage: 'verify', name: 'unit tests' })])), ['test'])
    assert.deepEqual(buildGitlabStages([makeGlJob({ stage: 'verify', name: 'sast' })]), {})
  })

  test('the worst job wins, and the stage spans its jobs', () => {
    const stages = buildGitlabStages([
      makeGlJob({ stage: 'test', status: 'success', started_at: '2026-09-04T10:00:00Z', finished_at: '2026-09-04T10:01:00Z' }),
      makeGlJob({ stage: 'test', status: 'failed', started_at: '2026-09-04T10:00:30Z', finished_at: '2026-09-04T10:03:00Z' })
    ])
    assert.equal(stages.test.status, 'failed')
    assert.equal(stages.test.duration, 180)
    assert.equal(stages.test.completedAt, '2026-09-04T10:03:00Z')
  })

  test('a failure that is allowed to fail does not fail the stage (GitLab calls that "passed with warnings")', () => {
    const stages = buildGitlabStages([
      makeGlJob({ stage: 'test', status: 'success' }),
      makeGlJob({ stage: 'test', status: 'failed', allow_failure: true })
    ])
    assert.equal(stages.test.status, 'passed')
  })

  test('a stage nothing has started in yet is left out, not shown as running (GitLab lists such jobs as "created")', () => {
    const stages = buildGitlabStages([
      makeGlJob({ stage: 'test', status: 'running', finished_at: null }),
      makeGlJob({ stage: 'release', status: 'created', started_at: null, finished_at: null }),
      makeGlJob({ stage: 'release', status: 'created', started_at: null, finished_at: null })
    ])
    assert.deepEqual(Object.keys(stages), ['test'])
  })

  test('a stage partly done with jobs still to come is in progress', () => {
    const stages = buildGitlabStages([
      makeGlJob({ stage: 'release', status: 'success' }),
      makeGlJob({ stage: 'release', status: 'created', started_at: null, finished_at: null })
    ])
    assert.equal(stages.deploy.status, 'running')
    assert.equal(stages.deploy.completedAt, null)
  })

  test('a stage still running has no end or duration', () => {
    const stages = buildGitlabStages([makeGlJob({ stage: 'deploy', status: 'running', finished_at: null })])
    assert.equal(stages.deploy.status, 'running')
    assert.equal(stages.deploy.completedAt, null)
    assert.equal(stages.deploy.duration, null)
  })
})

describe('normalizeGitlabPipeline', () => {
  const normalize = (pipeline = makeGlPipeline(), jobs = [makeGlJob()]) =>
    normalizeGitlabPipeline({
      service: makeService({ id: 'api', dataSource: 'gitlab', dataSourceId: 'acme/platform/api' }),
      pipeline,
      status: pipelineStatus(pipeline),
      jobs,
      fetchedAt: '2026-09-04T10:35:45.000Z'
    })

  test('has exactly the fields a GitHub pipeline has', async () => {
    const { normalizePipeline } = await import('../src/adapters/githubMapping.js')
    const { makeRun, makeJob } = await import('./helpers.js')
    const github = normalizePipeline({ service: makeService(), run: makeRun(), status: 'green', jobs: [makeJob()], fetchedAt: 'x' })
    const gitlab = normalize()
    assert.deepEqual(Object.keys(gitlab).sort(), Object.keys(github).sort())
    assert.deepEqual(Object.keys(gitlab.lastCommit).sort(), Object.keys(github.lastCommit).sort())
    assert.deepEqual(Object.keys(gitlab.jobs[0]).sort(), Object.keys(github.jobs[0]).sort())
    assert.deepEqual(Object.keys(gitlab.stages.build).sort(), Object.keys(github.stages.build).sort())
  })

  test('maps the commit from the job payload, first line only, and never the email', () => {
    const p = normalize()
    assert.deepEqual(p.lastCommit, {
      hash: 'abc123def456',
      message: 'Fix API response parsing',
      author: 'Alice Chen',
      url: 'https://gitlab.com/acme/platform/api/-/commit/abc123def456',
      pushedAt: '2026-09-04T09:55:00.000Z'
    })
    assert.doesNotMatch(JSON.stringify(p), /alice@example\.com/)
  })

  test('run ids, links, branch and who started it', () => {
    const p = normalize()
    assert.equal(p.runId, 5001)
    assert.equal(p.runNumber, 42)
    assert.equal(p.runUrl, 'https://gitlab.com/acme/platform/api/-/pipelines/5001')
    assert.equal(p.branch, 'main')
    assert.equal(p.triggeredBy, 'alice')
    assert.equal(p.triggeredAt, '2026-09-04T10:00:00.000Z')
  })

  test('a retried job restarts the clock: a day-old pipeline retried just now has not been "active for a day"', () => {
    const pipeline = makeGlPipeline({ status: 'running', created_at: '2026-09-03T10:00:00.000Z' })
    const p = normalize(pipeline, [
      makeGlJob({ status: 'success', created_at: '2026-09-03T10:00:00.000Z' }),
      makeGlJob({ id: 2, stage: 'test', status: 'running', created_at: '2026-09-04T10:30:00.000Z', finished_at: null }),
      // Brought back by the retry, but not active yet: its old creation time must not count
      makeGlJob({ id: 3, stage: 'deploy', status: 'created', created_at: '2026-09-03T10:00:00.000Z', started_at: null, finished_at: null })
    ])
    assert.equal(p.triggeredAt, '2026-09-04T10:30:00.000Z')
  })

  test('otherwise the clock starts when the pipeline was created', () => {
    const created_at = '2026-09-04T10:00:00.000Z'
    const running = normalize(makeGlPipeline({ status: 'running', created_at }), [
      makeGlJob({ status: 'running', created_at, finished_at: null }),
      makeGlJob({ id: 2, status: 'pending', created_at: '2026-09-04T10:05:00.000Z', started_at: null, finished_at: null })
    ])
    assert.equal(running.triggeredAt, created_at, 'the earliest active job')
    const manual = normalize(makeGlPipeline({ status: 'manual', created_at }), [makeGlJob({ status: 'manual', created_at: '2026-09-04T11:00:00.000Z' })])
    assert.equal(manual.triggeredAt, created_at, 'nothing running or queued: the pipeline itself')
    const finished = normalize(makeGlPipeline({ created_at }), [makeGlJob({ created_at: '2026-09-04T11:00:00.000Z' })])
    assert.equal(finished.triggeredAt, created_at)
  })

  test('a finished pipeline has an end and a duration taken from its jobs', () => {
    const p = normalize(makeGlPipeline(), [
      makeGlJob({ started_at: '2026-09-04T10:01:00.000Z', finished_at: '2026-09-04T10:02:00.000Z' }),
      makeGlJob({ stage: 'test', started_at: '2026-09-04T10:02:00.000Z', finished_at: '2026-09-04T10:06:00.000Z' })
    ])
    assert.equal(p.completedAt, '2026-09-04T10:06:00.000Z')
    assert.equal(p.totalDuration, 300)
  })

  test('an unfinished pipeline has neither', () => {
    const p = normalize(makeGlPipeline({ status: 'running' }), [makeGlJob({ status: 'running', finished_at: null })])
    assert.equal(p.runState, 'running')
    assert.equal(p.completedAt, null)
    assert.equal(p.totalDuration, null)
  })

  test('with no visible jobs the commit hash still comes from the pipeline', () => {
    const p = normalize(makeGlPipeline(), [])
    assert.equal(p.lastCommit.hash, 'abc123def456')
    assert.equal(p.lastCommit.message, '')
    assert.equal(p.lastCommit.url, '')
    assert.equal(p.triggeredBy, null)
    assert.deepEqual(p.stages, {})
  })
})

describe('gitlabServiceRules: what a GitLab entry in services.json must look like', () => {
  const rules = gitlabServiceRules()
  const check = (entry) => rules.validate({ dataSourceId: 'acme/api', workflow: undefined, where: 'service "x"', ...entry })

  test('a project path, with or without subgroups', () => {
    for (const dataSourceId of ['acme/api', 'acme/platform/team/api', 'a.b/c_d-e']) {
      assert.doesNotThrow(() => check({ dataSourceId }), dataSourceId)
    }
  })

  test('anything else is refused with the shape expected', () => {
    for (const dataSourceId of ['api', '/acme/api', 'acme/api/', 'acme//api', 'acme/../api', 'acme/./api', 'a b/c', 'https://gitlab.com/a/b', 'a/b?x=1']) {
      assert.throws(() => check({ dataSourceId }), /group\/project/, dataSourceId)
    }
  })

  test('"workflow" is a GitHub setting and is refused, not silently ignored', () => {
    assert.throws(() => check({ workflow: 'ci.yml' }), /workflow.*GitHub/i)
  })

  test('the default repository link points at the configured GitLab', () => {
    assert.equal(rules.repositoryUrl('acme/api'), 'https://gitlab.com/acme/api')
    assert.equal(gitlabServiceRules('https://git.example.com/gitlab').repositoryUrl('a/b'), 'https://git.example.com/gitlab/a/b')
  })
})
