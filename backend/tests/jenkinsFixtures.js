/**
 * Jenkins payloads in the shapes a real Jenkins answers with (checked anonymously against
 * ci-builds.apache.org, 2026-12-08), with made-up values. Times are milliseconds since 1970.
 */

export const T0 = Date.parse('2026-09-04T10:30:00Z')
export const SHA_OLD = '1111111111111111111111111111111111111111'
export const SHA = 'abc123def4567890abc123def4567890abc123de'

export const makeChange = (overrides = {}) => ({
  _class: 'hudson.plugins.git.GitChangeSet',
  commitId: SHA,
  timestamp: T0 - 60_000,
  msg: 'fix: retry the payment',
  author: { fullName: 'Dana Developer' },
  ...overrides
})

/** The git plugin's note of what was built, next to the empty and unrelated actions real builds carry. */
export const makeActions = ({ shas = [SHA], userId = 'dana' } = {}) => [
  { _class: 'hudson.model.CauseAction', causes: userId === null ? [{}] : [{ userId }] },
  {},
  ...shas.map((SHA1) => ({ _class: 'hudson.plugins.git.util.BuildData', lastBuiltRevision: { SHA1 } }))
]

/** A Pipeline run: its change lists are `changeSets`, oldest commit first. */
export const makeBuild = (overrides = {}) => ({
  _class: 'org.jenkinsci.plugins.workflow.job.WorkflowRun',
  number: 42,
  result: 'SUCCESS',
  building: false,
  timestamp: T0,
  duration: 300_000,
  actions: makeActions(),
  changeSets: [
    {
      _class: 'hudson.plugins.git.GitChangeSetList',
      items: [makeChange({ commitId: SHA_OLD, timestamp: T0 - 120_000, msg: 'chore: older' }), makeChange()]
    }
  ],
  ...overrides
})

export const makeRunningBuild = (overrides = {}) =>
  makeBuild({ number: 43, result: null, building: true, duration: 0, ...overrides })

export const makeJenkinsJob = (builds = [makeBuild()], overrides = {}) => ({
  _class: 'org.jenkinsci.plugins.workflow.job.WorkflowJob',
  builds,
  inQueue: false,
  queueItem: null,
  ...overrides
})

/** What a multibranch parent answers: its branch jobs, and no `builds` at all. */
export const makeMultibranch = () => ({
  _class: 'org.jenkinsci.plugins.workflow.multibranch.WorkflowMultiBranchProject',
  jobs: [{ _class: 'org.jenkinsci.plugins.workflow.job.WorkflowJob', name: 'main' }]
})

/** One stage as the Pipeline Stage View plugin describes it: a start and a length, no end. */
export const makeStage = ({ name = 'Build', status = 'SUCCESS', start = T0 + 1_000, duration = 60_000, error } = {}) => ({
  id: '12',
  name,
  execNode: '',
  status,
  startTimeMillis: start,
  durationMillis: duration,
  pauseDurationMillis: 0,
  ...(error && { error })
})

export const makeDescribe = (stages = [makeStage()], overrides = {}) => ({
  id: '42',
  name: '#42',
  status: 'SUCCESS',
  stages,
  ...overrides
})
