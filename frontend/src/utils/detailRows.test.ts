/// <reference types="node" />
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { stageNote, isBlankForJenkins, showsCommit } from './detailRows.ts'

const NOTE = /No build, test or deploy stages to show/

test('a Jenkins build with no stages says so, instead of an empty list', () => {
  assert.match(stageNote('jenkins', 0) ?? '', NOTE)
  assert.match(stageNote('jenkins', 0, 'running') ?? '', NOTE)
  assert.match(stageNote('jenkins', 0, 'completed') ?? '', /status above is the whole build's/)
})

test('no note when there are stages, or while the build is still in the queue', () => {
  assert.equal(stageNote('jenkins', 2), null)
  assert.equal(stageNote('jenkins', 0, 'queued'), null)
})

test('GitHub and GitLab are left as they were', () => {
  assert.equal(stageNote('github', 0), null)
  assert.equal(stageNote('gitlab', 0), null)
})

test('a value Jenkins does not have gets no row; zero is a value', () => {
  for (const blank of [null, undefined, '']) assert.equal(isBlankForJenkins('jenkins', blank), true, String(blank))
  assert.equal(isBlankForJenkins('jenkins', 42), false)
  assert.equal(isBlankForJenkins('jenkins', 0), false)
  assert.equal(isBlankForJenkins('jenkins', 'main'), false)
  assert.equal(isBlankForJenkins('github', ''), false)
  assert.equal(isBlankForJenkins('gitlab', null), false)
})

test('a Jenkins build with nothing known about its commit has no commit section', () => {
  const none = { hash: '', message: '', author: '' }
  assert.equal(showsCommit('jenkins', none), false)
  assert.equal(showsCommit('jenkins', { ...none, hash: 'abc' }), true)
  assert.equal(showsCommit('jenkins', { ...none, message: 'fix' }), true)
  assert.equal(showsCommit('jenkins', { ...none, author: 'Dana' }), true)
  assert.equal(showsCommit('github', none), true)
})
