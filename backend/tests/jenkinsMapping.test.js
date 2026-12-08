import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import {
  jobPath,
  branchPath,
  buildStatus,
  pickBuild,
  jenkinsStageStatus,
  buildJenkinsStages,
  buildCommit,
  normalizeJenkinsBuild,
  normalizeQueuedBuild,
  jenkinsServiceRules
} from '../src/adapters/jenkinsMapping.js'
import { normalizeGitlabPipeline } from '../src/adapters/gitlabMapping.js'
import { makeService } from './helpers.js'
import { makeGlPipeline, makeGlJob } from './gitlabFixtures.js'
import { T0, SHA, SHA_OLD, makeBuild, makeRunningBuild, makeChange, makeActions, makeStage, makeDescribe } from './jenkinsFixtures.js'

const service = makeService({ id: 'api', dataSource: 'jenkins', dataSourceId: 'team/api' })
const RUN_URL = 'https://ci.example.com/job/team/job/api/42/'
const iso = (ms) => new Date(ms).toISOString()

const normalize = (overrides = {}) =>
  normalizeJenkinsBuild({
    service,
    build: makeBuild(),
    status: 'green',
    describe: makeDescribe(),
    runUrl: RUN_URL,
    branch: null,
    fetchedAt: iso(T0 + 600_000),
    ...overrides
  })

describe('job paths', () => {
  test('every folder becomes a /job/ step, each name encoded', () => {
    assert.equal(jobPath('api'), '/job/api')
    assert.equal(jobPath('team/api'), '/job/team/job/api')
    assert.equal(jobPath('My Team/Ant (EA JDK)'), '/job/My%20Team/job/Ant%20(EA%20JDK)')
  })

  test('a branch with a slash is encoded twice, as a real multibranch job names it', () => {
    // seen on ci-builds.apache.org: job name "dependabot%2Fmaven%2Fx", URL ".../dependabot%252Fmaven%252Fx/"
    assert.equal(branchPath('dependabot/maven/x'), '/job/dependabot%252Fmaven%252Fx')
    assert.equal(branchPath('main'), '/job/main')
  })

  test('characters Jenkins keeps in a job name are only URL-encoded once', () => {
    assert.equal(branchPath('v1+hotfix'), '/job/v1%2Bhotfix')
  })
})

describe('build status', () => {
  test('follows the result; a build still running is orange whatever its result says so far', () => {
    const status = (result, building = false) => buildStatus({ result, building })
    assert.equal(status('SUCCESS'), 'green')
    assert.equal(status('FAILURE'), 'red')
    assert.equal(status('UNSTABLE'), 'red', 'a finished build with failing tests is not "in progress"')
    assert.equal(status('ABORTED'), null)
    assert.equal(status('NOT_BUILT'), null)
    assert.equal(status(null, true), 'orange')
    assert.equal(status('UNSTABLE', true), 'orange')
    assert.equal(status(null, false), 'orange', 'being finalised')
  })

  test('aborted and not-built builds are passed over; nothing else counting is null', () => {
    const builds = [makeBuild({ number: 3, result: 'ABORTED' }), makeBuild({ number: 2, result: 'NOT_BUILT' }), makeBuild({ number: 1, result: 'FAILURE' })]
    assert.deepEqual({ number: pickBuild(builds).build.number, status: pickBuild(builds).status }, { number: 1, status: 'red' })
    assert.equal(pickBuild([makeBuild({ result: 'ABORTED' })]), null)
    assert.equal(pickBuild([]), null)
  })

  test('the newest build that counts wins', () => {
    assert.equal(pickBuild([makeRunningBuild(), makeBuild()]).build.number, 43)
  })
})

describe('stages', () => {
  test('stage statuses are put into the model\'s words', () => {
    const map = (status) => jenkinsStageStatus({ status })
    assert.equal(map('SUCCESS'), 'passed')
    assert.equal(map('FAILED'), 'failed')
    assert.equal(map('UNSTABLE'), 'failed')
    assert.equal(map('IN_PROGRESS'), 'running')
    assert.equal(map('PAUSED_PENDING_INPUT'), 'running')
    assert.equal(map('ABORTED'), 'skipped')
    assert.equal(map('NOT_EXECUTED'), 'skipped')
  })

  test('are grouped by name into build, test and deploy; the worst state wins', () => {
    const stages = buildJenkinsStages(
      [
        makeStage({ name: 'Build', start: T0, duration: 10_000 }),
        makeStage({ name: 'Stable Tests', start: T0 + 10_000, duration: 20_000 }),
        makeStage({ name: 'Unstable Tests', status: 'FAILED', start: T0 + 30_000, duration: 30_000 }),
        makeStage({ name: 'Initialization' })
      ],
      RUN_URL
    )
    assert.deepEqual(Object.keys(stages).sort(), ['build', 'test'])
    assert.equal(stages.test.status, 'failed')
    assert.equal(stages.test.startedAt, iso(T0 + 10_000))
    assert.equal(stages.test.completedAt, iso(T0 + 60_000), 'start plus duration of the last one')
    assert.equal(stages.test.duration, 50)
    assert.equal(stages.build.url, RUN_URL)
  })

  test('a running stage has no end and no duration', () => {
    const { test: stage } = buildJenkinsStages([makeStage({ name: 'Test', status: 'IN_PROGRESS' })], RUN_URL)
    assert.equal(stage.status, 'running')
    assert.equal(stage.completedAt, null)
    assert.equal(stage.duration, null)
  })

  test('a stage that never started has no times rather than 1970', () => {
    const { deploy } = buildJenkinsStages([makeStage({ name: 'Deploy', status: 'NOT_EXECUTED', start: 0, duration: 0 })], RUN_URL)
    assert.equal(deploy.startedAt, null)
    assert.equal(deploy.completedAt, null)
  })
})

// As a real Declarative Pipeline reports a failure: every stage after it is "FAILED" too, with the
// same error and a few milliseconds, although none of them ran (seen on ci-builds.apache.org)
describe('stages a Declarative Pipeline never ran', () => {
  const error = { type: 'hudson.AbortException', message: 'script returned exit code 1' }
  const failed = (name, duration = 5, over = {}) => makeStage({ name, status: 'FAILED', duration, error, ...over })
  const statuses = (stages) => Object.fromEntries(Object.entries(buildJenkinsStages(stages, RUN_URL)).map(([k, v]) => [k, v.status]))

  test('are "skipped", not "failed": no deploy failed if none was attempted', () => {
    const stages = [failed('Initialization', 2923), failed('Build'), failed('Stable Tests'), failed('Deploy')]
    assert.deepEqual(statuses(stages), { build: 'skipped', test: 'skipped', deploy: 'skipped' })
    const { deploy } = buildJenkinsStages(stages, RUN_URL)
    assert.deepEqual([deploy.startedAt, deploy.completedAt, deploy.duration], [null, null, null])
    const jobs = normalize({ build: makeBuild({ result: 'FAILURE' }), status: 'red', describe: makeDescribe(stages) }).jobs
    assert.deepEqual(jobs.map((j) => j.status), ['failed', 'skipped', 'skipped', 'skipped'])
  })

  test('the stage that did fail stays failed, even if it failed at once', () => {
    assert.deepEqual(statuses([failed('Build', 400_000), failed('Deploy')]), { build: 'failed', deploy: 'skipped' })
    assert.deepEqual(statuses([failed('Build', 5), failed('Deploy')]), { build: 'failed', deploy: 'skipped' })
  })

  test('a later stage that really ran and failed stays failed (catchError keeps going)', () => {
    assert.deepEqual(statuses([failed('Test', 60_000), failed('Deploy', 60_000)]), { test: 'failed', deploy: 'failed' })
  })

  test('a quick failure of its own stays failed', () => {
    const own = failed('Deploy', 5, { error: { type: error.type, message: 'no credentials' } })
    assert.deepEqual(statuses([failed('Test', 60_000), own]), { test: 'failed', deploy: 'failed' })
    const silent = makeStage({ name: 'Deploy', status: 'FAILED', duration: 5 })
    assert.equal(statuses([makeStage({ name: 'Test', status: 'FAILED' }), silent]).deploy, 'failed')
  })
})

describe('Jenkins\' own housekeeping stages', () => {
  test('do not count as building: a checkout that passed says nothing was built', () => {
    for (const name of ['Declarative: Tool Install', 'Declarative: Checkout SCM', 'Checkout', 'Check out', 'Declarative: Post Actions']) {
      assert.deepEqual(buildJenkinsStages([makeStage({ name })], RUN_URL), {}, name)
    }
    assert.equal(normalize({ describe: makeDescribe([makeStage({ name: 'Checkout' })]) }).jobs[0].stage, null)
  })

  test('stages that do more than check out still count', () => {
    for (const name of ['Check style', 'Checkout and build']) assert.ok(buildJenkinsStages([makeStage({ name })], RUN_URL).build, name)
  })
})

describe('the commit', () => {
  test('is the change the build was made from, not the first (oldest) in the list', () => {
    assert.deepEqual(buildCommit(makeBuild()), {
      hash: SHA,
      message: 'fix: retry the payment',
      author: 'Dana Developer',
      url: '',
      pushedAt: iso(T0 - 60_000)
    })
  })

  test('a freestyle build has `changeSet` instead of `changeSets`', () => {
    const build = makeBuild({ changeSets: undefined, changeSet: { items: [makeChange({ msg: 'one line\n\nbody' })] } })
    assert.equal(buildCommit(build).message, 'one line')
  })

  test('without a matching revision, the newest change', () => {
    const build = makeBuild({ actions: makeActions({ shas: [] }) })
    assert.equal(buildCommit(build).hash, SHA)
    const reversed = makeBuild({
      actions: makeActions({ shas: [] }),
      changeSets: [{ items: [makeChange({ timestamp: T0 }), makeChange({ commitId: SHA_OLD, timestamp: T0 - 1 })] }]
    })
    assert.equal(buildCommit(reversed).hash, SHA, 'by time, not by position')
  })

  test('with no changes (a rebuild) only the hash is known', () => {
    assert.deepEqual(buildCommit(makeBuild({ changeSets: [] })), { hash: SHA, message: '', author: '', url: '', pushedAt: null })
  })

  test('with two repositories and no changes, no hash is claimed', () => {
    const build = makeBuild({ changeSets: [], actions: makeActions({ shas: [SHA, SHA_OLD] }) })
    assert.equal(buildCommit(build).hash, '')
  })

  test('an author name that is an email address is dropped (the API has no authentication)', () => {
    const build = makeBuild({ changeSets: [{ items: [makeChange({ author: { fullName: 'dana@example.com' } })] }] })
    assert.equal(buildCommit(build).author, '')
  })
})

describe('the normalized pipeline', () => {
  test('has the same fields as a GitLab one', () => {
    const gitlab = normalizeGitlabPipeline({
      service,
      pipeline: makeGlPipeline(),
      status: 'green',
      jobs: [makeGlJob()],
      fetchedAt: iso(T0)
    })
    const jenkins = normalize()
    assert.deepEqual(Object.keys(jenkins).sort(), Object.keys(gitlab).sort())
    assert.deepEqual(Object.keys(jenkins.lastCommit).sort(), Object.keys(gitlab.lastCommit).sort())
    assert.deepEqual(Object.keys(jenkins.jobs[0]).sort(), Object.keys(gitlab.jobs[0]).sort())
  })

  test('a finished build: times from timestamp and duration, the link as given', () => {
    const p = normalize({ branch: 'main' })
    assert.equal(p.serviceId, 'api')
    assert.equal(p.status, 'green')
    assert.equal(p.runState, 'completed')
    assert.equal(p.runId, 42)
    assert.equal(p.runNumber, 42)
    assert.equal(p.runUrl, RUN_URL)
    assert.equal(p.branch, 'main')
    assert.equal(p.triggeredBy, 'dana')
    assert.equal(p.triggeredAt, iso(T0))
    assert.equal(p.completedAt, iso(T0 + 300_000))
    assert.equal(p.totalDuration, 300)
    assert.equal(p.jobs[0].name, 'Build')
    assert.equal(p.jobs[0].duration, 60)
  })

  test('a running build has no end', () => {
    const p = normalize({ build: makeRunningBuild(), status: 'orange', describe: makeDescribe([makeStage({ status: 'IN_PROGRESS' })], { status: 'IN_PROGRESS' }) })
    assert.equal(p.runState, 'running')
    assert.equal(p.completedAt, null)
    assert.equal(p.totalDuration, null)
  })

  test('a build waiting for someone to press the button is "waiting"', () => {
    const paused = makeDescribe([makeStage({ name: 'Deploy', status: 'PAUSED_PENDING_INPUT' })], { status: 'PAUSED_PENDING_INPUT' })
    assert.equal(normalize({ build: makeRunningBuild(), status: 'orange', describe: paused }).runState, 'waiting')
    const onlyStage = makeDescribe([makeStage({ name: 'Deploy', status: 'PAUSED_PENDING_INPUT' })], { status: 'IN_PROGRESS' })
    assert.equal(normalize({ build: makeRunningBuild(), status: 'orange', describe: onlyStage }).runState, 'waiting')
  })

  test('without stage data nothing is invented: no stages, no jobs, the status is the build\'s', () => {
    const p = normalize({ describe: null, build: makeBuild({ result: 'FAILURE' }), status: 'red' })
    assert.equal(p.status, 'red')
    assert.deepEqual(p.stages, {})
    assert.deepEqual(p.jobs, [])
  })

  test('who started it: a user id, never an email address, null when nobody did', () => {
    const by = (userId) => normalize({ build: makeBuild({ actions: makeActions({ userId }) }) }).triggeredBy
    assert.equal(by('dana'), 'dana')
    assert.equal(by('dana@example.com'), null)
    assert.equal(by(null), null)
  })

  test('nothing in it looks like an email address', () => {
    const build = makeBuild({
      actions: makeActions({ userId: 'sam@example.com' }),
      changeSets: [{ items: [makeChange({ author: { fullName: 'sam@example.com' }, authorEmail: 'sam@example.com' })] }]
    })
    const p = normalize({ build })
    assert.equal(p.lastCommit.hash, SHA, 'the commit is there')
    assert.equal(p.lastCommit.author, '')
    assert.equal(p.triggeredBy, null)
    assert.doesNotMatch(JSON.stringify(p), /@example\.com/)
  })

  test('a build waiting in the queue: orange, queued since it was queued, nothing else claimed', () => {
    const p = normalizeQueuedBuild({
      service,
      queueItem: { inQueueSince: T0 + 500_000 },
      jobUrl: 'https://ci.example.com/job/team/job/api/',
      branch: null,
      fetchedAt: iso(T0 + 600_000)
    })
    assert.equal(p.status, 'orange')
    assert.equal(p.runState, 'queued')
    assert.equal(p.triggeredAt, iso(T0 + 500_000))
    assert.equal(p.runNumber, null)
    assert.equal(p.runId, null)
    assert.equal(p.runUrl, 'https://ci.example.com/job/team/job/api/')
    assert.deepEqual(p.stages, {})
    assert.deepEqual(p.lastCommit, { hash: '', message: '', author: '', url: '', pushedAt: null })
    assert.deepEqual(Object.keys(p).sort(), Object.keys(normalize()).sort())
  })
})

describe('services.json rules', () => {
  const rules = jenkinsServiceRules('https://ci.example.com')
  const check = (dataSourceId, workflow) => () => rules.validate({ dataSourceId, workflow, where: 'service "x"' })

  test('a job path with any number of folders; names may have spaces', () => {
    for (const id of ['api', 'team/api', 'My Team/Ant (EA JDK)', 'team/mb/feature%2Fx']) assert.doesNotThrow(check(id), id)
  })

  test('refuses paths that are not job paths', () => {
    for (const id of ['/api', 'api/', 'a//b', '..', 'a/./b', 'a?b', 'a#b', 'a\\b', 'a/ /b']) {
      assert.throws(check(id), /service "x": dataSourceId must be a job path/, id)
    }
  })

  test('refuses "workflow", which is a GitHub setting', () => {
    assert.throws(check('api', 'ci.yml'), /"workflow" is a GitHub setting/)
  })

  test('needs JENKINS_URL', () => {
    assert.throws(
      () => jenkinsServiceRules(null).validate({ dataSourceId: 'api', workflow: undefined, where: 'service "x"' }),
      /service "x": .*JENKINS_URL/
    )
  })

  test('gives no repository link of its own: Jenkins does not know where the code lives', () => {
    assert.equal(rules.repositoryUrl('team/api'), '')
  })
})
