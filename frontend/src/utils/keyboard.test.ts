/// <reference types="node" />
/**
 * Tests for buttonKeyAction. Run with `npm test`.
 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { buttonKeyAction } from './keyboard.ts'

describe('buttonKeyAction (a role="button" element must behave like a native <button>)', () => {
  test('Enter activates when pressed down', () => {
    assert.equal(buttonKeyAction('keydown', 'Enter'), 'activate')
  })

  test('Enter does not activate a second time when released', () => {
    assert.equal(buttonKeyAction('keyup', 'Enter'), 'ignore')
  })

  test('Space activates when released, like a native button', () => {
    assert.equal(buttonKeyAction('keyup', ' '), 'activate')
  })

  test('Space pressed down only blocks the default, which would scroll the page', () => {
    assert.equal(buttonKeyAction('keydown', ' '), 'suppress-default')
  })

  test('every other key is left alone, so Tab, arrows and shortcuts keep working', () => {
    for (const key of ['Tab', 'Escape', 'ArrowDown', 'ArrowUp', 'a', 'Shift', 'Control', 'Backspace', 'Home']) {
      assert.equal(buttonKeyAction('keydown', key), 'ignore', `keydown ${key}`)
      assert.equal(buttonKeyAction('keyup', key), 'ignore', `keyup ${key}`)
    }
  })

  test('a planet activates exactly once per Enter and once per Space', () => {
    const count = (events: Array<['keydown' | 'keyup', string]>) =>
      events.filter(([type, key]) => buttonKeyAction(type, key) === 'activate').length
    assert.equal(count([['keydown', 'Enter'], ['keyup', 'Enter']]), 1)
    assert.equal(count([['keydown', ' '], ['keyup', ' ']]), 1)
  })
})
