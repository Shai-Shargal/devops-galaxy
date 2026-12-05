/// <reference types="node" />
/**
 * Tests for the spiral layout. Run with `npm test`.
 *
 * The guarantee tests use the REAL config constants and the REAL mock data (both
 * are import-free modules), so they fail if someone changes a constant without
 * checking the layout still has room.
 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { thetaForSlot, spiralRadius, nextFreeTheta, capServices } from './spiralLayout.ts'
import type { SlotLayout, SpiralGeometry } from './spiralLayout.ts'
import { SPIRAL_CONFIG } from '../config/spiral.config.ts'
import { MOCK_SERVICES } from '../data/mockServices.ts'

const layout: SlotLayout = {
  initialTheta: SPIRAL_CONFIG.INITIAL_THETA,
  thetaStep: SPIRAL_CONFIG.LIST_THETA_STEP
}
const geometry: SpiralGeometry = {
  baseRadius: SPIRAL_CONFIG.BASE_RADIUS,
  maxRadialDistance: SPIRAL_CONFIG.MAX_RADIAL_DISTANCE,
  maxTheta: SPIRAL_CONFIG.MAX_THETA
}

/** Two dots are 12px wide; below this they visibly touch or crowd each other. */
const MIN_SPACING_PX = 24

const point = (theta: number) => {
  const r = spiralRadius(theta, geometry)
  return { x: r * Math.cos(theta), y: r * Math.sin(theta) }
}

/** Smallest distance between any two of the given planets (the layout rotates rigidly, so rotation does not matter). */
function minDistance(thetas: number[]): number {
  const points = thetas.map(point)
  let min = Infinity
  for (let i = 0; i < points.length; i++) {
    for (let j = i + 1; j < points.length; j++) {
      min = Math.min(min, Math.hypot(points[i].x - points[j].x, points[i].y - points[j].y))
    }
  }
  return min
}

describe('thetaForSlot', () => {
  test('slot 0 is the initial theta, and each slot is one step further', () => {
    assert.equal(thetaForSlot(0, layout), layout.initialTheta)
    assert.ok(Math.abs(thetaForSlot(3, layout) - (layout.initialTheta + 3 * layout.thetaStep)) < 1e-12)
  })
})

describe('spiralRadius', () => {
  test('starts at the base radius and reaches base + radial distance at maxTheta', () => {
    assert.equal(spiralRadius(0, geometry), geometry.baseRadius)
    assert.ok(Math.abs(spiralRadius(geometry.maxTheta, geometry) - (geometry.baseRadius + geometry.maxRadialDistance)) < 1e-9)
  })

  test('grows linearly with theta', () => {
    const quarter = spiralRadius(geometry.maxTheta / 4, geometry)
    assert.ok(Math.abs(quarter - (geometry.baseRadius + geometry.maxRadialDistance / 4)) < 1e-9)
  })
})

describe('the layout has room for MAX_SERVICES (the cap)', () => {
  test('the spiral is long enough that no planet wraps past its end', () => {
    const lastSlot = SPIRAL_CONFIG.MAX_SERVICES - 1
    assert.ok(thetaForSlot(lastSlot, layout) < SPIRAL_CONFIG.MAX_THETA)
  })

  test('no two planets are closer than the minimum spacing, for every count up to the cap', () => {
    for (let n = 2; n <= SPIRAL_CONFIG.MAX_SERVICES; n++) {
      const thetas = Array.from({ length: n }, (_, slot) => thetaForSlot(slot, layout))
      const min = minDistance(thetas)
      assert.ok(min >= MIN_SPACING_PX, `${n} services: closest pair is ${min.toFixed(1)}px apart`)
    }
  })

  test('the last planet stays inside the outer ring of the galaxy', () => {
    const outer = geometry.baseRadius + geometry.maxRadialDistance
    const lastTheta = thetaForSlot(SPIRAL_CONFIG.MAX_SERVICES - 1, layout)
    assert.ok(spiralRadius(lastTheta, geometry) <= outer)
  })

  test('the old wrap-around bug cannot come back: service 46 is nowhere near service 1', () => {
    const first = point(thetaForSlot(0, layout))
    const forty6th = point(thetaForSlot(45, layout))
    assert.ok(Math.hypot(first.x - forty6th.x, first.y - forty6th.y) >= MIN_SPACING_PX)
  })
})

describe('nextFreeTheta', () => {
  const slot = (n: number) => thetaForSlot(n, layout)

  test('the first slot when nothing is placed', () => {
    assert.equal(nextFreeTheta([], layout, 50), slot(0))
  })

  test('the next slot after the ones in use', () => {
    assert.equal(nextFreeTheta([slot(0), slot(1)], layout, 50), slot(2))
  })

  test('reuses a gap left by a removed service', () => {
    assert.equal(nextFreeTheta([slot(0), slot(2), slot(3)], layout, 50), slot(1))
  })

  test('hand-placed planets block the nearest slot, so mock data does not collide with new services', () => {
    const handPlaced = MOCK_SERVICES.map((s) => s.position.theta)
    assert.equal(handPlaced.length, 6)
    assert.equal(nextFreeTheta(handPlaced, layout, 50), slot(6))
  })

  test('returns null when every slot is taken', () => {
    assert.equal(nextFreeTheta([slot(0), slot(1), slot(2)], layout, 3), null)
  })

  test('never goes beyond the last slot, even with a gap right before it', () => {
    const taken = [0, 1, 2, 3].map(slot)
    assert.equal(nextFreeTheta(taken, layout, 5), slot(4))
  })

  test('filling the galaxy from the mock data up to the cap never crowds two planets', () => {
    const thetas = MOCK_SERVICES.map((s) => s.position.theta)
    while (thetas.length < SPIRAL_CONFIG.MAX_SERVICES) {
      const next = nextFreeTheta(thetas, layout, SPIRAL_CONFIG.MAX_SERVICES)
      assert.notEqual(next, null)
      thetas.push(next as number)
      const min = minDistance(thetas)
      assert.ok(min >= MIN_SPACING_PX, `${thetas.length} services: closest pair is ${min.toFixed(1)}px apart`)
    }
    assert.equal(nextFreeTheta(thetas, layout, SPIRAL_CONFIG.MAX_SERVICES), null, 'and it is full at the cap')
  })

  test('removing and re-adding services repeatedly stays inside the spiral', () => {
    const thetas = [slot(0), slot(1), slot(2)]
    for (let round = 0; round < 200; round++) {
      thetas.splice(1, 1) // remove one from the middle
      const next = nextFreeTheta(thetas, layout, SPIRAL_CONFIG.MAX_SERVICES) as number
      assert.ok(next <= slot(SPIRAL_CONFIG.MAX_SERVICES - 1))
      thetas.push(next)
    }
  })
})

describe('capServices', () => {
  test('keeps everything when under the cap', () => {
    assert.deepEqual(capServices(['a', 'b'], 5), { shown: ['a', 'b'], hidden: 0 })
  })

  test('keeps everything when exactly at the cap', () => {
    assert.deepEqual(capServices(['a', 'b', 'c'], 3), { shown: ['a', 'b', 'c'], hidden: 0 })
  })

  test('keeps the first N, in order, and reports how many were left out', () => {
    assert.deepEqual(capServices(['a', 'b', 'c', 'd', 'e'], 3), { shown: ['a', 'b', 'c'], hidden: 2 })
  })

  test('an empty list is fine', () => {
    assert.deepEqual(capServices([], 3), { shown: [], hidden: 0 })
  })

  test('does not modify the list it was given', () => {
    const items = ['a', 'b', 'c', 'd']
    capServices(items, 2)
    assert.deepEqual(items, ['a', 'b', 'c', 'd'])
  })
})
