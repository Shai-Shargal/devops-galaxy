import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseServices, createServiceRegistry, loadServiceRegistry } from '../src/services/serviceRegistry.js'

const options = { supportedSources: ['github'] }
const valid = (over = {}) => ({
  id: 'api',
  name: 'API',
  team: 'Backend',
  dataSource: 'github',
  dataSourceId: 'acme/api',
  ...over
})
const parse = (...services) => parseServices({ services }, options)

describe('parseServices', () => {
  test('applies defaults for optional fields', () => {
    const [s] = parse(valid())
    assert.equal(s.repository, 'https://github.com/acme/api')
    assert.equal(s.branch, 'main')
    assert.equal(s.description, '')
    assert.equal(s.documentation, '')
    assert.deepEqual(s.dependsOn, [])
    assert.equal(s.workflow, undefined)
  })

  test('keeps explicit optional fields and trims strings', () => {
    const [s] = parse(valid({ name: '  API  ', branch: 'master', workflow: 'ci.yml', repository: 'https://x.test/r' }))
    assert.equal(s.name, 'API')
    assert.equal(s.branch, 'master')
    assert.equal(s.workflow, 'ci.yml')
    assert.equal(s.repository, 'https://x.test/r')
  })

  test('accepts dependencies between known services', () => {
    const list = parse(valid(), valid({ id: 'web', dataSourceId: 'acme/web', dependsOn: ['api'] }))
    assert.deepEqual(list[1].dependsOn, ['api'])
  })

  const rejects = [
    ['config without a services array', () => parseServices({}, options), /"services" array/],
    ['null config', () => parseServices(null, options), /"services" array/],
    ['a non-object entry', () => parse('nope'), /must be an object/],
    ['missing id', () => parse(valid({ id: undefined })), /"id" is required/],
    ['missing name', () => parse(valid({ name: '' })), /"name" is required/],
    ['missing team', () => parse(valid({ team: undefined })), /"team" is required/],
    ['uppercase id', () => parse(valid({ id: 'My API' })), /lowercase letters, digits and dashes/],
    ['unsupported data source', () => parse(valid({ dataSource: 'jenkins' })), /not supported/],
    ['bad owner/repo', () => parse(valid({ dataSourceId: 'just-a-name' })), /owner\/repo/],
    ['owner/repo with path traversal', () => parse(valid({ dataSourceId: '../etc/passwd' })), /owner\/repo/],
    ['bad workflow name', () => parse(valid({ workflow: 'a/b.yml' })), /workflow/],
    ['non-array dependsOn', () => parse(valid({ dependsOn: 'api' })), /dependsOn/],
    ['non-string branch', () => parse(valid({ branch: 5 })), /"branch" must be a string/],
    ['duplicate ids', () => parse(valid(), valid()), /duplicate service id "api"/],
    ['unknown dependency', () => parse(valid({ dependsOn: ['ghost'] })), /unknown service "ghost"/]
  ]
  for (const [name, fn, pattern] of rejects) {
    test(`rejects ${name}`, () => assert.throws(fn, pattern))
  }
})

describe('createServiceRegistry', () => {
  test('looks services up by id and lists them all', () => {
    const registry = createServiceRegistry(parse(valid(), valid({ id: 'web', dataSourceId: 'acme/web' })))
    assert.equal(registry.size, 2)
    assert.equal(registry.get('web').dataSourceId, 'acme/web')
    assert.equal(registry.get('nope'), undefined)
    assert.deepEqual(registry.all().map((s) => s.id), ['api', 'web'])
  })
})

describe('loadServiceRegistry', () => {
  const dir = mkdtempSync(join(tmpdir(), 'galaxy-registry-'))

  test('loads and validates a file', () => {
    const file = join(dir, 'ok.json')
    writeFileSync(file, JSON.stringify({ services: [valid()] }))
    assert.equal(loadServiceRegistry(file, options).size, 1)
  })

  test('reports a missing file with its path', () => {
    assert.throws(() => loadServiceRegistry(join(dir, 'missing.json'), options), /Could not read services config/)
  })

  test('reports invalid JSON', () => {
    const file = join(dir, 'bad.json')
    writeFileSync(file, '{ not json')
    assert.throws(() => loadServiceRegistry(file, options), /Could not read services config/)
  })

  describe('several files', () => {
    const write = (name, services) => {
      const file = join(dir, name)
      writeFileSync(file, JSON.stringify({ services }))
      return file
    }

    test('merges the files, keeping their order', () => {
      const a = write('multi-a.json', [valid()])
      const b = write('multi-b.json', [valid({ id: 'web', dataSourceId: 'acme/web' })])
      const registry = loadServiceRegistry([a, b], options)
      assert.deepEqual(registry.all().map((s) => s.id), ['api', 'web'])
    })

    test('a service in a later file can depend on one in an earlier file', () => {
      const a = write('dep-a.json', [valid()])
      const b = write('dep-b.json', [valid({ id: 'web', dataSourceId: 'acme/web', dependsOn: ['api'] })])
      assert.deepEqual(loadServiceRegistry([a, b], options).get('web').dependsOn, ['api'])
    })

    test('the same id in two files is rejected', () => {
      const a = write('dup-a.json', [valid()])
      const b = write('dup-b.json', [valid({ dataSourceId: 'acme/other' })])
      assert.throws(() => loadServiceRegistry([a, b], options), /duplicate service id "api"/)
    })

    test('a missing file is reported by path even when the others are fine', () => {
      const a = write('ok-a.json', [valid()])
      const missing = join(dir, 'not-there.local.json')
      assert.throws(() => loadServiceRegistry([a, missing], options), (err) => {
        assert.match(err.message, /Could not read services config/)
        assert.match(err.message, /not-there\.local\.json/)
        assert.ok(!err.message.includes('ok-a.json'), 'must name only the file that failed')
        return true
      })
    })

    test('a file without a services array is reported by path', () => {
      const a = write('shape-a.json', [valid()])
      const bad = join(dir, 'shape-bad.json')
      writeFileSync(bad, JSON.stringify({ nope: [] }))
      assert.throws(() => loadServiceRegistry([a, bad], options), /shape-bad\.json.*"services" array/)
    })

    test('an empty list of files is rejected', () => {
      assert.throws(() => loadServiceRegistry([], options), /at least one/)
    })
  })

  test('the checked-in data/services.json is valid', () => {
    const file = new URL('../data/services.json', import.meta.url)
    assert.ok(loadServiceRegistry(file, options).size > 0)
  })
})
