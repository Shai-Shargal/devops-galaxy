/// <reference types="node" />
/**
 * Tests for the keyboard rules of a modal dialog (Escape, and keeping Tab inside). Run with `npm test`.
 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { modalKeyAction, tabAction, FOCUSABLE_SELECTOR } from './focusTrap.ts'

describe('modalKeyAction', () => {
  test('Escape closes the dialog', () => {
    assert.equal(modalKeyAction('Escape', false), 'close')
  })

  test('Escape does NOT close it while a save is in flight, but is still consumed so nothing behind reacts', () => {
    assert.equal(modalKeyAction('Escape', true), 'block')
  })

  test('Tab is handled by the trap, saving or not', () => {
    assert.equal(modalKeyAction('Tab', false), 'trap-tab')
    assert.equal(modalKeyAction('Tab', true), 'trap-tab')
  })

  test('every other key is left alone, so typing, Enter-to-submit and arrows keep working', () => {
    for (const key of ['Enter', ' ', 'a', 'A', 'ArrowDown', 'ArrowUp', 'Backspace', 'Home', 'F5', 'Esc', 'escape', 'tab']) {
      assert.equal(modalKeyAction(key, false), 'ignore', key)
    }
  })
})

describe('tabAction', () => {
  // count = how many focusable things the dialog holds, active = index of the focused one (-1: none of them)

  test('in the middle of the dialog the browser moves focus itself', () => {
    assert.deepEqual(tabAction({ count: 4, activeIndex: 1, shift: false }), { kind: 'native' })
    assert.deepEqual(tabAction({ count: 4, activeIndex: 2, shift: true }), { kind: 'native' })
  })

  test('Tab on the last element wraps to the first', () => {
    assert.deepEqual(tabAction({ count: 4, activeIndex: 3, shift: false }), { kind: 'focus', index: 0 })
  })

  test('Shift+Tab on the first element wraps to the last', () => {
    assert.deepEqual(tabAction({ count: 4, activeIndex: 0, shift: true }), { kind: 'focus', index: 3 })
  })

  test('the first element going forward and the last going backward are not wrapped', () => {
    assert.deepEqual(tabAction({ count: 4, activeIndex: 0, shift: false }), { kind: 'native' })
    assert.deepEqual(tabAction({ count: 4, activeIndex: 3, shift: true }), { kind: 'native' })
  })

  test('if focus is outside the dialog (or on the dialog box itself), Tab pulls it to the first element and Shift+Tab to the last', () => {
    assert.deepEqual(tabAction({ count: 4, activeIndex: -1, shift: false }), { kind: 'focus', index: 0 })
    assert.deepEqual(tabAction({ count: 4, activeIndex: -1, shift: true }), { kind: 'focus', index: 3 })
  })

  test('a dialog with a single focusable element keeps focus on it in both directions', () => {
    assert.deepEqual(tabAction({ count: 1, activeIndex: 0, shift: false }), { kind: 'focus', index: 0 })
    assert.deepEqual(tabAction({ count: 1, activeIndex: 0, shift: true }), { kind: 'focus', index: 0 })
  })

  test('a dialog with nothing focusable holds focus on the dialog box instead of letting it escape', () => {
    assert.deepEqual(tabAction({ count: 0, activeIndex: -1, shift: false }), { kind: 'hold' })
    assert.deepEqual(tabAction({ count: 0, activeIndex: -1, shift: true }), { kind: 'hold' })
  })
})

describe('FOCUSABLE_SELECTOR', () => {
  const parts = FOCUSABLE_SELECTOR.split(',').map((p) => p.trim())

  test('covers the controls this dialog actually has', () => {
    for (const tag of ['button', 'input', 'select']) {
      assert.ok(parts.some((p) => p.startsWith(tag)), tag)
    }
  })

  test('skips disabled controls, which cannot take focus (the submit button while saving)', () => {
    for (const tag of ['button', 'input', 'select', 'textarea']) {
      assert.ok(parts.some((p) => p.startsWith(tag) && p.includes(':not([disabled])')), tag)
    }
  })

  test('skips elements taken out of the tab order', () => {
    assert.ok(parts.some((p) => p.includes('[tabindex]') && p.includes('[tabindex="-1"]')))
  })
})
