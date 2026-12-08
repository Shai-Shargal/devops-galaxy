/**
 * Service registry — the list of services DevOps Galaxy tracks.
 *
 * Loaded once from data/services.json and validated up front, so a typo in
 * the config fails at startup with a clear message instead of surfacing as
 * a confusing runtime error later.
 */

import { readFileSync } from 'node:fs'
import { githubServiceRules } from '../adapters/githubMapping.js'
import { gitlabServiceRules } from '../adapters/gitlabMapping.js'
import { jenkinsServiceRules } from '../adapters/jenkinsMapping.js'

/**
 * The most services the dashboard supports. The frontend's galaxy layout is
 * verified for exactly this many, so more would pile up on each other: keep it
 * equal to MAX_SERVICES in frontend/src/config/spiral.config.ts (a test checks).
 */
export const MAX_SERVICES = 50

const ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/

function requireString(service, field, where) {
  const value = service[field]
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`${where}: "${field}" is required and must be a non-empty string`)
  }
  return value.trim()
}

function optionalString(service, field, where) {
  const value = service[field]
  if (value === undefined) return undefined
  if (typeof value !== 'string') {
    throw new Error(`${where}: "${field}" must be a string`)
  }
  return value.trim()
}

/**
 * Validate raw parsed JSON and return normalized service definitions.
 * `supportedSources` is the set of dataSource values that have an adapter. What a `dataSourceId`
 * looks like differs per system, so each adapter's rules say; `webUrls` points repository links at
 * a self-hosted instance.
 */
export function parseServices(raw, { supportedSources, maxServices = MAX_SERVICES, webUrls = {} }) {
  const rulesBySource = {
    github: githubServiceRules(),
    gitlab: gitlabServiceRules(webUrls.gitlab),
    jenkins: jenkinsServiceRules(webUrls.jenkins)
  }

  if (!raw || !Array.isArray(raw.services)) {
    throw new Error('services config must be an object with a "services" array')
  }
  if (raw.services.length > maxServices) {
    throw new Error(
      `${raw.services.length} services configured, but the maximum is ${maxServices}: ` +
        'the dashboard layout is built for that many. Remove some from the services file(s).'
    )
  }

  const services = raw.services.map((entry, index) => {
    if (!entry || typeof entry !== 'object') {
      throw new Error(`services[${index}] must be an object`)
    }
    const id = requireString(entry, 'id', `services[${index}]`)
    const where = `service "${id}"`

    if (!ID_PATTERN.test(id)) {
      throw new Error(`${where}: "id" must be lowercase letters, digits and dashes`)
    }

    const dataSource = requireString(entry, 'dataSource', where)
    if (!supportedSources.includes(dataSource)) {
      throw new Error(
        `${where}: dataSource "${dataSource}" is not supported (supported: ${supportedSources.join(', ')})`
      )
    }

    const rules = rulesBySource[dataSource]
    if (!rules) throw new Error(`${where}: there are no rules for dataSource "${dataSource}"`)
    const dataSourceId = requireString(entry, 'dataSourceId', where)
    const workflow = optionalString(entry, 'workflow', where)
    rules.validate({ dataSourceId, workflow, where })

    const dependsOn = entry.dependsOn ?? []
    if (!Array.isArray(dependsOn) || dependsOn.some((d) => typeof d !== 'string')) {
      throw new Error(`${where}: "dependsOn" must be an array of service ids`)
    }

    return {
      id,
      name: requireString(entry, 'name', where),
      description: optionalString(entry, 'description', where) ?? '',
      team: requireString(entry, 'team', where),
      repository: optionalString(entry, 'repository', where) ?? rules.repositoryUrl(dataSourceId),
      documentation: optionalString(entry, 'documentation', where) ?? '',
      dataSource,
      dataSourceId,
      branch: optionalString(entry, 'branch', where) ?? 'main',
      workflow,
      dependsOn
    }
  })

  const ids = new Set()
  for (const service of services) {
    if (ids.has(service.id)) throw new Error(`duplicate service id "${service.id}"`)
    ids.add(service.id)
  }
  for (const service of services) {
    for (const dep of service.dependsOn) {
      if (!ids.has(dep)) {
        throw new Error(`service "${service.id}": dependsOn references unknown service "${dep}"`)
      }
    }
  }

  return services
}

export function createServiceRegistry(services) {
  const byId = new Map(services.map((s) => [s.id, s]))
  return {
    all: () => [...services],
    get: (id) => byId.get(id),
    size: services.length
  }
}

function readServicesFile(file) {
  let raw
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'))
  } catch (err) {
    throw new Error(`Could not read services config "${file}": ${err.message}`, { cause: err })
  }
  if (!raw || !Array.isArray(raw.services)) {
    throw new Error(`services config "${file}" must be an object with a "services" array`)
  }
  return raw.services
}

/**
 * Load the registry from one services file, or from several that are merged in
 * order. Several files let private entries live in a git-ignored local file
 * next to the committed one. The merged list is validated as a whole, so ids
 * must be unique across files and `dependsOn` may point at a service from any
 * file.
 */
export function loadServiceRegistry(files, options) {
  const list = [files].flat()
  if (list.length === 0) {
    throw new Error('loadServiceRegistry needs at least one services file')
  }
  const services = list.flatMap(readServicesFile)
  return createServiceRegistry(parseServices({ services }, options))
}
