import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { createAdapterRegistry } from '../src/adapters/adapterRegistry.js'

describe('createAdapterRegistry', () => {
  test('looks adapters up by id and lists the supported sources', () => {
    const github = { id: 'github' }
    const registry = createAdapterRegistry([github, { id: 'jenkins' }])
    assert.equal(registry.get('github'), github)
    assert.deepEqual(registry.supportedSources(), ['github', 'jenkins'])
  })

  test('an unknown data source is an error', () => {
    assert.throws(() => createAdapterRegistry([]).get('svn'), /No adapter registered for dataSource "svn"/)
  })

  test('stats() collects stats from the adapters that have them, keyed by id', () => {
    const registry = createAdapterRegistry([
      { id: 'github', stats: () => ({ requests: 3 }) },
      { id: 'jenkins' }
    ])
    assert.deepEqual(registry.stats(), { github: { requests: 3 } })
  })

  test('stats() is empty when no adapter reports any', () => {
    assert.deepEqual(createAdapterRegistry([{ id: 'github' }]).stats(), {})
  })
})
