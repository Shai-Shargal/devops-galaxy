/// <reference types="node" />
/**
 * Tests for buildDependencyEdges. Run with `npm test`.
 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { buildDependencyEdges } from './dependencyEdges.ts'
import type { Service } from '../types'

/** Only the fields the edge builder reads. */
const svc = (id: string, dependencies: string[] = []): Service =>
  ({ id, dependencies }) as unknown as Service

describe('buildDependencyEdges', () => {
  test('creates one edge per dependency, pointing from dependent to dependency', () => {
    const edges = buildDependencyEdges([svc('frontend', ['api']), svc('api')])
    assert.deepEqual(edges, [{ key: 'frontend->api', from: 'frontend', to: 'api' }])
  })

  test('a service with several dependencies yields several edges, in order', () => {
    const edges = buildDependencyEdges([svc('api', ['db', 'cache']), svc('db'), svc('cache')])
    assert.deepEqual(
      edges.map((e) => e.key),
      ['api->db', 'api->cache']
    )
  })

  test('keeps the order of services, then of their dependencies', () => {
    const edges = buildDependencyEdges([svc('a', ['c']), svc('b', ['c', 'a']), svc('c')])
    assert.deepEqual(
      edges.map((e) => e.key),
      ['a->c', 'b->c', 'b->a']
    )
  })

  test('mutual dependencies produce two distinct edges, one per direction', () => {
    const edges = buildDependencyEdges([svc('a', ['b']), svc('b', ['a'])])
    assert.deepEqual(
      edges.map((e) => e.key),
      ['a->b', 'b->a']
    )
  })

  test('ignores a dependency on a service that is not in the list', () => {
    assert.deepEqual(buildDependencyEdges([svc('api', ['ghost'])]), [])
  })

  test('ignores a service depending on itself', () => {
    assert.deepEqual(buildDependencyEdges([svc('api', ['api'])]), [])
  })

  test('collapses a dependency listed twice into one edge', () => {
    const edges = buildDependencyEdges([svc('api', ['db', 'db']), svc('db')])
    assert.equal(edges.length, 1)
  })

  test('no services, or no dependencies, means no edges', () => {
    assert.deepEqual(buildDependencyEdges([]), [])
    assert.deepEqual(buildDependencyEdges([svc('a'), svc('b')]), [])
  })

  test('tolerates a service whose dependencies field is missing', () => {
    const broken = { id: 'x' } as unknown as Service
    assert.deepEqual(buildDependencyEdges([broken, svc('y', ['x'])]), [
      { key: 'y->x', from: 'y', to: 'x' }
    ])
  })
})
