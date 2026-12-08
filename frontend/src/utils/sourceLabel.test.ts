/// <reference types="node" />
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sourceLabel } from './sourceLabel.ts'

test('names each CI system the way its owners write it', () => {
  assert.equal(sourceLabel('github'), 'GitHub')
  assert.equal(sourceLabel('gitlab'), 'GitLab')
  assert.equal(sourceLabel('jenkins'), 'Jenkins')
})

test('never claims GitHub for something it does not know', () => {
  assert.equal(sourceLabel('something-else'), 'the CI system')
  assert.equal(sourceLabel('bitbucket'), 'the CI system')
  assert.equal(sourceLabel(''), 'the CI system')
  assert.equal(sourceLabel('toString'), 'the CI system')
})
