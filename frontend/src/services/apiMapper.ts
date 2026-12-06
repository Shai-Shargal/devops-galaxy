/**
 * API -> Service mapper
 *
 * Turns the backend's /api/services response into the frontend's Service model.
 * Pure (no I/O, type-only imports) so it can be unit-tested directly.
 *
 * The response is untrusted input, so it is validated rather than cast:
 * a malformed payload fails loudly here instead of surfacing later as
 * "undefined is not an object" deep in a component.
 */

import type {
  HealthStatus,
  LatestRun,
  Pipeline,
  PipelineStage,
  RunState,
  Service,
  ServiceStatus,
  StageName,
  StageStatus,
  Stages,
  UnknownReason
} from '../types'
// Explicit .ts extension: this module is run directly by Node's test runner, which cannot resolve extensionless imports
import { thetaForSlot } from '../utils/spiralLayout.ts'
import type { SlotLayout } from '../utils/spiralLayout.ts'
import type { Freshness } from '../utils/freshness.ts'

// ---- What the backend sends (docs/06-api-design.md, backend/README.md) ----

export interface ApiCommit {
  hash: string
  message: string
  author?: string
  authorEmail?: string
  url?: string
  pushedAt?: string | null
}

export interface ApiStage {
  status: StageStatus
  duration: number | null
}

export interface ApiPipeline {
  status: HealthStatus
  stages: Partial<Record<StageName, ApiStage>>
  lastCommit: ApiCommit
  runNumber: number
  branch: string | null
  triggeredBy: string | null
  triggeredAt: string | null
  completedAt: string | null
  totalDuration: number | null
  runState?: RunState
  activeForSeconds?: number
  stuck?: boolean
}

export interface ApiService {
  id: string
  name: string
  description: string
  team: string
  repository: string
  documentation: string
  dataSource: string
  dependsOn: string[]
  status: string
  lastUpdated: string | null
  lastCommit: { hash: string; message: string } | null
  pipeline?: ApiPipeline | null
  stale?: boolean
  error?: string
  unknownReason?: UnknownReason
}

/** The response did not have the shape this mapper expects. */
export class ApiContractError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ApiContractError'
  }
}

const DATA_SOURCES = ['github', 'gitlab', 'bitbucket', 'jenkins'] as const
const HEALTH_STATUSES: readonly string[] = ['green', 'orange', 'red']

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requireString(record: Record<string, unknown>, field: string, where: string): string {
  const value = record[field]
  if (typeof value !== 'string' || value === '') {
    throw new ApiContractError(`${where}: "${field}" is missing or not a string`)
  }
  return value
}

const RUN_STATES: readonly string[] = ['queued', 'running', 'waiting']
const UNKNOWN_REASONS: readonly string[] = ['not_fetched', 'no_runs', 'error']

// The response is untrusted: a value is carried through only when it is exactly what it should be, so a
// bad one can never make a planet claim something (stuck, queued, unreachable) that nobody checked.
const isRunState = (value: unknown): value is RunState => typeof value === 'string' && RUN_STATES.includes(value)
const isUnknownReason = (value: unknown): value is UnknownReason =>
  typeof value === 'string' && UNKNOWN_REASONS.includes(value)
const isSeconds = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0

function toServiceStatus(status: unknown): ServiceStatus {
  return typeof status === 'string' && HEALTH_STATUSES.includes(status)
    ? (status as HealthStatus)
    : 'unknown'
}

/** The run's own state, implied by the pipeline's health. */
function runStatusFor(health: HealthStatus): StageStatus {
  switch (health) {
    case 'green':
      return 'passed'
    case 'red':
      return 'failed'
    case 'orange':
      return 'running'
    default:
      return 'skipped'
  }
}

function mapStages(stages: ApiPipeline['stages'] | undefined): Stages {
  const mapped: Stages = {}
  for (const name of ['build', 'test', 'deploy'] as const) {
    const stage = stages?.[name]
    if (stage) {
      const out: PipelineStage = { status: stage.status, duration: stage.duration ?? 0 }
      mapped[name] = out
    }
  }
  return mapped
}

function mapPipeline(pipeline: ApiPipeline | null | undefined): Pipeline | null {
  if (!pipeline) return null

  const latestRun: LatestRun = {
    number: pipeline.runNumber,
    branch: pipeline.branch ?? '',
    status: runStatusFor(pipeline.status),
    triggeredBy: pipeline.triggeredBy ?? '',
    triggeredAt: pipeline.triggeredAt ?? '',
    completedAt: pipeline.completedAt ?? null,
    duration: pipeline.totalDuration ?? null,
    stages: mapStages(pipeline.stages),
    ...(isRunState(pipeline.runState) && { runState: pipeline.runState }),
    ...(isSeconds(pipeline.activeForSeconds) && { activeForSeconds: pipeline.activeForSeconds }),
    ...(typeof pipeline.stuck === 'boolean' && { stuck: pipeline.stuck })
  }

  const commit = pipeline.lastCommit
  return {
    latestRun,
    lastCommit: {
      hash: commit.hash,
      message: commit.message,
      author: commit.author ?? '',
      authorEmail: commit.authorEmail ?? '',
      url: commit.url ?? '',
      pushedAt: commit.pushedAt ?? ''
    }
  }
}

/** Map one API service. `index` is its position in the list (decides its place on the spiral). */
export function mapApiService(api: ApiService, index: number, layout: SlotLayout): Service {
  const where = `services[${index}]`
  if (!isRecord(api)) throw new ApiContractError(`${where} is not an object`)
  const record = api as unknown as Record<string, unknown>

  const id = requireString(record, 'id', where)
  const name = requireString(record, 'name', where)
  const team = requireString(record, 'team', where)

  const dataSource = api.dataSource as (typeof DATA_SOURCES)[number]
  if (!DATA_SOURCES.includes(dataSource)) {
    throw new ApiContractError(`${where}: unsupported dataSource "${String(api.dataSource)}"`)
  }

  return {
    id,
    name,
    description: api.description ?? '',
    team,
    repository: api.repository ?? '',
    dataSource,
    // No wrap-around: a wrapped angle would land on top of another planet. The caller
    // caps the list at MAX_SERVICES, which the spiral has room for.
    position: { theta: thetaForSlot(index, layout) },
    dependencies: Array.isArray(api.dependsOn) ? api.dependsOn : [],
    status: toServiceStatus(api.status),
    lastUpdate: api.lastUpdated ?? null,
    pipeline: mapPipeline(api.pipeline),
    ...(api.error && { error: api.error }),
    ...(api.stale === true && { stale: true }),
    ...(isUnknownReason(api.unknownReason) && { unknownReason: api.unknownReason })
  }
}

/**
 * How old the data in an /api/services response is, and how often it is meant to refresh.
 *
 * The age is the oldest service's: `timestamp` (the server's clock when it built the response)
 * minus that service's `lastUpdated`. Both are server times, so the result does not depend on
 * the browser's clock. Services that were never fetched have no `lastUpdated` and are skipped.
 * Never throws: a malformed body just yields "unknown".
 */
export function computeFreshness(body: unknown): Freshness {
  const record = isRecord(body) ? body : {}
  const serverNow = typeof record.timestamp === 'string' ? Date.parse(record.timestamp) : NaN
  const services: unknown[] = Array.isArray(record.services) ? record.services : []

  const serviceAgesMs: Record<string, number> = {}
  const ages: number[] = []
  for (const service of services) {
    if (!isRecord(service) || typeof service.lastUpdated !== 'string') continue
    // an update stamped just after the response (jitter) is 0 old, not negative
    const age = Math.max(0, serverNow - Date.parse(service.lastUpdated))
    if (!Number.isFinite(age)) continue
    ages.push(age) // every dated service counts towards the oldest...
    if (typeof service.id === 'string') serviceAgesMs[service.id] = age // ...but only those with an id can be singled out
  }

  const interval = record.refreshIntervalMs
  return {
    dataAgeMs: ages.length > 0 ? Math.max(...ages) : null,
    serviceAgesMs,
    refreshIntervalMs: typeof interval === 'number' && Number.isFinite(interval) && interval > 0 ? interval : null,
    // Nothing has been fetched yet: "no data" means "not asked yet", not "asked and failed"
    warmingUp: record.warmingUp === true
  }
}

/** Map a whole /api/services response body. */
export function mapApiServices(body: unknown, layout: SlotLayout): Service[] {
  if (!isRecord(body) || !Array.isArray(body.services)) {
    throw new ApiContractError('response is not an object with a "services" array')
  }
  return body.services.map((item, index) => mapApiService(item as ApiService, index, layout))
}
