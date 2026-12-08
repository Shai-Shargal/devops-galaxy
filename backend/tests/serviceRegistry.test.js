import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { parseServices, createServiceRegistry, loadServiceRegistry, MAX_SERVICES } from '../src/services/serviceRegistry.js'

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

describe('service limit', () => {
  const many = (count) =>
    Array.from({ length: count }, (_, i) => valid({ id: `svc-${i}`, name: `Service ${i}`, dataSourceId: `acme/svc-${i}` }))

  test('accepts exactly the maximum number of services', () => {
    assert.equal(parseServices({ services: many(MAX_SERVICES) }, options).length, MAX_SERVICES)
  })

  test('rejects one more than the maximum, and says what the limit is', () => {
    assert.throws(
      () => parseServices({ services: many(MAX_SERVICES + 1) }, options),
      new RegExp(`${MAX_SERVICES + 1} services.*maximum is ${MAX_SERVICES}`)
    )
  })

  test('the limit applies to the merged list when several files are loaded', () => {
    const dir = mkdtempSync(join(tmpdir(), 'galaxy-limit-'))
    const half = Math.ceil(MAX_SERVICES / 2) + 1
    const a = join(dir, 'a.json')
    const b = join(dir, 'b.json')
    writeFileSync(a, JSON.stringify({ services: many(half) }))
    writeFileSync(b, JSON.stringify({ services: many(half).map((s) => ({ ...s, id: `b-${s.id}` })) }))
    assert.throws(() => loadServiceRegistry([a, b], options), /maximum is/)
  })

  test('the limit can be lowered for a given call', () => {
    assert.throws(() => parseServices({ services: many(3) }, { ...options, maxServices: 2 }), /maximum is 2/)
    assert.equal(parseServices({ services: many(2) }, { ...options, maxServices: 2 }).length, 2)
  })

  test('is the same number the frontend layout is built for', () => {
    // If the backend accepted more services than the frontend can lay out without
    // overlapping, the extra planets would pile up. The two numbers live in two
    // packages, so this test keeps them in step.
    const source = readFileSync(new URL('../../frontend/src/config/spiral.config.ts', import.meta.url), 'utf8')
    const frontendMax = Number(source.match(/const MAX_SERVICES = (\d+)/)?.[1])
    assert.ok(Number.isInteger(frontendMax), 'could not find "const MAX_SERVICES = <n>" in frontend/src/config/spiral.config.ts')
    assert.equal(MAX_SERVICES, frontendMax)
  })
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

describe('GitLab entries', () => {
  const both = { supportedSources: ['github', 'gitlab'] }
  const gl = (over = {}) => valid({ dataSource: 'gitlab', dataSourceId: 'acme/platform/api', ...over })

  test('are accepted, with a default repository link on gitlab.com', () => {
    const [s] = parseServices({ services: [gl()] }, both)
    assert.equal(s.dataSource, 'gitlab')
    assert.equal(s.repository, 'https://gitlab.com/acme/platform/api')
    assert.equal(s.workflow, undefined)
  })

  test('the default link follows the configured GitLab', () => {
    const [s] = parseServices({ services: [gl()] }, { ...both, webUrls: { gitlab: 'https://git.example.com' } })
    assert.equal(s.repository, 'https://git.example.com/acme/platform/api')
  })

  test('an explicit repository link is kept', () => {
    const [s] = parseServices({ services: [gl({ repository: 'https://example.com/x' })] }, both)
    assert.equal(s.repository, 'https://example.com/x')
  })

  test('follow GitLab\'s rules, not GitHub\'s: subgroups allowed, "workflow" refused', () => {
    assert.throws(() => parseServices({ services: [gl({ dataSourceId: 'api' })] }, both), /service "api".*group\/project/)
    assert.throws(() => parseServices({ services: [gl({ workflow: 'ci.yml' })] }, both), /workflow.*GitHub/)
    assert.throws(() => parseServices({ services: [valid({ dataSourceId: 'a/b/c' })] }, both), /owner\/repo/)
  })

  test('are refused when GitLab is not supported, listing what is', () => {
    assert.throws(() => parse(gl()), /dataSource "gitlab" is not supported \(supported: github\)/)
  })

  test('a supported source without rules is a programming error, said plainly', () => {
    assert.throws(() => parseServices({ services: [valid({ dataSource: 'bitbucket' })] }, { supportedSources: ['bitbucket'] }), /no rules for dataSource "bitbucket"/)
  })
})

describe('Jenkins entries', () => {
  const options_ = { supportedSources: ['github', 'jenkins'], webUrls: { jenkins: 'https://ci.example.com' } }
  const jk = (over = {}) => valid({ dataSource: 'jenkins', dataSourceId: 'team/api', ...over })

  test('are accepted, with no repository link unless one is given', () => {
    const [s] = parseServices({ services: [jk()] }, options_)
    assert.equal(s.dataSource, 'jenkins')
    assert.equal(s.repository, '')
    const [linked] = parseServices({ services: [jk({ repository: 'https://example.com/x' })] }, options_)
    assert.equal(linked.repository, 'https://example.com/x')
  })

  test('without JENKINS_URL the start fails, saying what to set', () => {
    assert.throws(() => parseServices({ services: [jk()] }, { supportedSources: ['jenkins'] }), /service "api".*JENKINS_URL/)
  })

  test('follow Jenkins\' rules, not GitHub\'s', () => {
    assert.doesNotThrow(() => parseServices({ services: [jk({ dataSourceId: 'api' })] }, options_))
    assert.throws(() => parseServices({ services: [jk({ dataSourceId: 'a//b' })] }, options_), /job path/)
    assert.throws(() => parseServices({ services: [jk({ workflow: 'ci.yml' })] }, options_), /workflow.*GitHub/)
  })
})
