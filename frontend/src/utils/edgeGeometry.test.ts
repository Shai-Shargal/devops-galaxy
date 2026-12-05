/// <reference types="node" />
/**
 * Tests for shortenSegment. Run with `npm test`.
 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { shortenSegment } from './edgeGeometry.ts'

const near = (actual: number, expected: number) =>
  assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} is not ~${expected}`)

describe('shortenSegment', () => {
  test('trims both ends of a horizontal segment', () => {
    const s = shortenSegment(0, 0, 100, 0, 10, 20)
    assert.ok(s)
    near(s.x1, 10)
    near(s.y1, 0)
    near(s.x2, 80)
    near(s.y2, 0)
  })

  test('trims along the segment direction when it is diagonal (3-4-5)', () => {
    // length 5, gaps 1 and 2: start moves 1 along (0.6, 0.8), end moves 2 back along it
    const s = shortenSegment(0, 0, 3, 4, 1, 2)
    assert.ok(s)
    near(s.x1, 0.6)
    near(s.y1, 0.8)
    near(s.x2, 3 - 1.2)
    near(s.y2, 4 - 1.6)
  })

  test('works in every direction, including negative coordinates', () => {
    const s = shortenSegment(10, 10, -90, 10, 5, 5)
    assert.ok(s)
    near(s.x1, 5)
    near(s.x2, -85)
    near(s.y1, 10)
    near(s.y2, 10)
  })

  test('the trimmed segment keeps the same direction as the original', () => {
    const s = shortenSegment(2, 3, 50, 41, 7, 9)
    assert.ok(s)
    const cross = (s.x2 - s.x1) * (41 - 3) - (s.y2 - s.y1) * (50 - 2)
    near(cross, 0) // parallel
    assert.ok((s.x2 - s.x1) * (50 - 2) > 0, 'does not flip direction')
  })

  test('zero gaps leave the segment unchanged', () => {
    const s = shortenSegment(1, 2, 31, 42, 0, 0)
    assert.deepEqual(s, { x1: 1, y1: 2, x2: 31, y2: 42 })
  })

  test('returns null when the points coincide', () => {
    assert.equal(shortenSegment(5, 5, 5, 5, 0, 0), null)
  })

  test('returns null when the gaps swallow the whole segment', () => {
    assert.equal(shortenSegment(0, 0, 10, 0, 6, 6), null) // gaps exceed length
    assert.equal(shortenSegment(0, 0, 10, 0, 5, 5), null) // gaps exactly use the length
  })

  test('keeps a segment that is just longer than the gaps', () => {
    const s = shortenSegment(0, 0, 10.5, 0, 5, 5)
    assert.ok(s)
    near(s.x2 - s.x1, 0.5)
  })
})
