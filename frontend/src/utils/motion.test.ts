/// <reference types="node" />
/**
 * Tests for the reduced-motion rules. Run with `npm test`.
 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import {
  REDUCED_MOTION_QUERY,
  prefersReducedMotion,
  subscribeReducedMotion,
  rotationStep,
  type MediaQueryLike
} from './motion.ts'

/** A stand-in for window.matchMedia(...): records its listeners and lets the test fire a change. */
function fakeQuery(matches: boolean) {
  const listeners = new Set<(e: { matches: boolean }) => void>()
  const query: MediaQueryLike & { matches: boolean } = {
    matches,
    addEventListener: (_type, listener) => void listeners.add(listener),
    removeEventListener: (_type, listener) => void listeners.delete(listener)
  }
  return {
    query,
    listeners,
    change(next: boolean) {
      query.matches = next
      for (const listener of [...listeners]) listener({ matches: next })
    }
  }
}

const SPEED = 0.002
const idle = { reducedMotion: false, selected: false, keyboardFocus: false }

describe('rotationStep: default behaviour (reduced motion NOT requested) is unchanged', () => {
  test('the galaxy turns at the configured speed', () => {
    assert.equal(rotationStep(SPEED, idle), SPEED)
  })

  test('it follows whatever speed is configured', () => {
    assert.equal(rotationStep(0.5, idle), 0.5)
    assert.equal(rotationStep(0.0001, idle), 0.0001)
  })

  test('it holds still while the detail panel is open (a service is selected)', () => {
    assert.equal(rotationStep(SPEED, { ...idle, selected: true }), 0)
  })

  test('it holds still while a planet has keyboard focus', () => {
    assert.equal(rotationStep(SPEED, { ...idle, keyboardFocus: true }), 0)
  })
})

describe('rotationStep: reduced motion requested', () => {
  test('the galaxy does not turn, whatever the speed', () => {
    for (const speed of [SPEED, 0.5, 10]) {
      assert.equal(rotationStep(speed, { ...idle, reducedMotion: true }), 0, String(speed))
    }
  })

  test('still does not turn when nothing is selected or focused (the case that moved before)', () => {
    assert.equal(rotationStep(SPEED, { reducedMotion: true, selected: false, keyboardFocus: false }), 0)
  })

  test('selection and focus do not make it turn either', () => {
    assert.equal(rotationStep(SPEED, { reducedMotion: true, selected: true, keyboardFocus: true }), 0)
    assert.equal(rotationStep(SPEED, { reducedMotion: true, selected: true, keyboardFocus: false }), 0)
    assert.equal(rotationStep(SPEED, { reducedMotion: true, selected: false, keyboardFocus: true }), 0)
  })

  test('the two modes really differ for the same input', () => {
    assert.notEqual(
      rotationStep(SPEED, idle),
      rotationStep(SPEED, { ...idle, reducedMotion: true })
    )
  })
})

describe('prefersReducedMotion', () => {
  test('is true when the media query matches, false when it does not', () => {
    assert.equal(prefersReducedMotion(fakeQuery(true).query), true)
    assert.equal(prefersReducedMotion(fakeQuery(false).query), false)
  })

  test('is false (motion allowed) when there is no media query support at all', () => {
    assert.equal(prefersReducedMotion(null), false)
  })

  test('asks about the right thing', () => {
    assert.equal(REDUCED_MOTION_QUERY, '(prefers-reduced-motion: reduce)')
  })
})

describe('subscribeReducedMotion', () => {
  test('reports changes as they happen, in both directions', () => {
    const fake = fakeQuery(false)
    const seen: boolean[] = []
    subscribeReducedMotion(fake.query, (reduced) => seen.push(reduced))
    fake.change(true)
    fake.change(false)
    fake.change(true)
    assert.deepEqual(seen, [true, false, true])
  })

  test('does not report anything until the setting changes (the caller reads the current value itself)', () => {
    const fake = fakeQuery(true)
    const seen: boolean[] = []
    subscribeReducedMotion(fake.query, (reduced) => seen.push(reduced))
    assert.deepEqual(seen, [])
  })

  test('the returned function unsubscribes, and removes the very listener it added', () => {
    const fake = fakeQuery(false)
    const seen: boolean[] = []
    const unsubscribe = subscribeReducedMotion(fake.query, (reduced) => seen.push(reduced))
    assert.equal(fake.listeners.size, 1)
    unsubscribe()
    assert.equal(fake.listeners.size, 0)
    fake.change(true)
    assert.deepEqual(seen, [])
  })

  test('without media query support it does nothing, and unsubscribing is still safe', () => {
    const unsubscribe = subscribeReducedMotion(null, () => assert.fail('should never be called'))
    assert.doesNotThrow(unsubscribe)
  })

  test('two subscribers are independent', () => {
    const fake = fakeQuery(false)
    const a: boolean[] = []
    const b: boolean[] = []
    const stopA = subscribeReducedMotion(fake.query, (r) => a.push(r))
    subscribeReducedMotion(fake.query, (r) => b.push(r))
    fake.change(true)
    stopA()
    fake.change(false)
    assert.deepEqual(a, [true])
    assert.deepEqual(b, [true, false])
  })
})
