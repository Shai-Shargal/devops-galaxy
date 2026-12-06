/// <reference types="node" />
/**
 * Tests for arrow-key movement between planets (a "roving tab stop"). Run with `npm test`.
 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { rovingKeyAction, pickTabStop, PAGE_STEP } from './roving.ts'

const move = (index: number) => ({ kind: 'move', index })
const IGNORE = { kind: 'ignore' }
const none = { shift: false, ctrl: false, alt: false, meta: false }

describe('rovingKeyAction: stepping', () => {
  test('Right and Down go to the next planet', () => {
    assert.deepEqual(rovingKeyAction('ArrowRight', 2, 6, none), move(3))
    assert.deepEqual(rovingKeyAction('ArrowDown', 2, 6, none), move(3))
  })

  test('Left and Up go to the previous planet', () => {
    assert.deepEqual(rovingKeyAction('ArrowLeft', 2, 6, none), move(1))
    assert.deepEqual(rovingKeyAction('ArrowUp', 2, 6, none), move(1))
  })

  test('it stops at the ends instead of wrapping, but still consumes the key (no page scroll)', () => {
    assert.deepEqual(rovingKeyAction('ArrowLeft', 0, 6, none), move(0))
    assert.deepEqual(rovingKeyAction('ArrowUp', 0, 6, none), move(0))
    assert.deepEqual(rovingKeyAction('ArrowRight', 5, 6, none), move(5))
    assert.deepEqual(rovingKeyAction('ArrowDown', 5, 6, none), move(5))
  })

  test('every planet can be reached by stepping, in order, from the first to the last', () => {
    const count = 50
    const seen = [0]
    for (let i = 0; i < count - 1; i++) {
      const action = rovingKeyAction('ArrowRight', seen[seen.length - 1], count, none)
      assert.equal(action.kind, 'move')
      if (action.kind === 'move') seen.push(action.index)
    }
    assert.deepEqual(seen, Array.from({ length: count }, (_, i) => i))
  })
})

describe('rovingKeyAction: jumping', () => {
  test('Home goes to the first planet, End to the last', () => {
    assert.deepEqual(rovingKeyAction('Home', 4, 9, none), move(0))
    assert.deepEqual(rovingKeyAction('End', 4, 9, none), move(8))
  })

  test('PageDown and PageUp jump by a page, which is 10', () => {
    assert.equal(PAGE_STEP, 10)
    assert.deepEqual(rovingKeyAction('PageDown', 5, 50, none), move(15))
    assert.deepEqual(rovingKeyAction('PageUp', 25, 50, none), move(15))
  })

  test('a page jump is clamped to the ends', () => {
    assert.deepEqual(rovingKeyAction('PageDown', 45, 50, none), move(49))
    assert.deepEqual(rovingKeyAction('PageUp', 3, 50, none), move(0))
  })
})

describe('rovingKeyAction: keys that are not ours', () => {
  test('Tab, Shift+Tab, Enter, Space, Escape and letters are left alone', () => {
    for (const key of ['Tab', 'Enter', ' ', 'Escape', 'a', 'A', '1', 'Backspace', 'Delete', 'F5']) {
      assert.deepEqual(rovingKeyAction(key, 2, 6, none), IGNORE, key)
    }
  })

  test('arrows with Ctrl, Alt or Meta are left to the browser and the system (back, word jump, app switch)', () => {
    for (const modifier of ['ctrl', 'alt', 'meta'] as const) {
      assert.deepEqual(rovingKeyAction('ArrowRight', 2, 6, { ...none, [modifier]: true }), IGNORE, modifier)
      assert.deepEqual(rovingKeyAction('Home', 2, 6, { ...none, [modifier]: true }), IGNORE, modifier)
    }
  })

  test('Shift+arrow is also left alone (it extends a selection, it does not navigate)', () => {
    assert.deepEqual(rovingKeyAction('ArrowRight', 2, 6, { ...none, shift: true }), IGNORE)
  })

  test('with no planets, or when the current planet is unknown, nothing happens', () => {
    assert.deepEqual(rovingKeyAction('ArrowRight', 0, 0, none), IGNORE)
    assert.deepEqual(rovingKeyAction('ArrowRight', -1, 6, none), IGNORE)
    assert.deepEqual(rovingKeyAction('ArrowRight', 6, 6, none), IGNORE)
    assert.deepEqual(rovingKeyAction('ArrowRight', Number.NaN, 6, none), IGNORE)
  })

  test('a single planet stays put but still consumes the arrow', () => {
    assert.deepEqual(rovingKeyAction('ArrowRight', 0, 1, none), move(0))
    assert.deepEqual(rovingKeyAction('End', 0, 1, none), move(0))
  })
})

describe('pickTabStop: the one planet Tab lands on', () => {
  const ids = ['a', 'b', 'c', 'd']

  test('is the planet that was focused last', () => {
    assert.equal(pickTabStop(ids, 'c'), 'c')
    assert.equal(pickTabStop(ids, 'a'), 'a')
  })

  test('is the first planet when none has been focused yet', () => {
    assert.equal(pickTabStop(ids, null), 'a')
  })

  test('is the first planet when the last-focused one no longer exists (it was removed, or the list changed)', () => {
    assert.equal(pickTabStop(ids, 'gone'), 'a')
  })

  test('is null when there are no planets', () => {
    assert.equal(pickTabStop([], null), null)
    assert.equal(pickTabStop([], 'a'), null)
  })

  test('exactly one planet is the tab stop, whatever the list', () => {
    for (const last of [null, 'a', 'b', 'd', 'zzz']) {
      const stops = ids.filter((id) => id === pickTabStop(ids, last))
      assert.equal(stops.length, 1, String(last))
    }
  })
})
