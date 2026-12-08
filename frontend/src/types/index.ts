/**
 * DevOps Galaxy Type Definitions
 *
 * Central location for all TypeScript types and interfaces used throughout the application.
 */

import type { Freshness } from '../utils/freshness'

/**
 * Health of a CI/CD pipeline: passing, running, or failing
 */
export type HealthStatus = 'green' | 'orange' | 'red'

/**
 * Service Status - a HealthStatus, or 'unknown' when it cannot be determined
 * (never fetched yet, the repo has no usable runs, or the upstream call failed)
 */
export type ServiceStatus = HealthStatus | 'unknown'

/**
 * What an unfinished run is doing. Orange alone cannot say whether it is working, queued behind a
 * busy runner or waiting for a person to approve it.
 */
export type RunState = 'queued' | 'running' | 'waiting'

/**
 * Why a service has no status: it has not been asked yet, its repository has no runs, or the
 * upstream call failed. All three look the same (grey) unless something says which.
 */
export type UnknownReason = 'not_fetched' | 'no_runs' | 'error'

/**
 * Pipeline Stage Status - represents the status of individual build stages
 */
export type StageStatus = 'passed' | 'failed' | 'running' | 'skipped'

/**
 * How fresh the data on screen is, plus when it arrived (browser monotonic clock,
 * performance.now()), so its age can be kept counting up between refreshes.
 */
export type FreshnessSnapshot = Freshness & { receivedAt: number }

/**
 * Position on the Archimedean spiral
 */
export interface Position {
  theta: number  // Angle position on spiral (0 to SPIRAL_CONFIG.MAX_THETA)
}

/**
 * A single pipeline stage (build, test, deploy, etc.)
 */
export interface PipelineStage {
  status: StageStatus
  duration: number  // in seconds (mock data, the edit form and the "Nm" display all assume seconds)
}

/**
 * Pipeline stage names
 */
export type StageName = 'build' | 'test' | 'deploy'

/**
 * Pipeline stages grouped by name. A stage is absent when the pipeline has
 * no job for it (real data); mock data always has all three.
 */
export type Stages = Partial<Record<StageName, PipelineStage>>

/**
 * Latest pipeline run information
 */
export interface LatestRun {
  /** null for a Jenkins build still in the queue */
  number: number | null
  branch: string
  status: StageStatus
  triggeredBy: string
  triggeredAt: string
  completedAt: string | null
  duration: number | null
  stages: Stages
  /** Only for a run that has not finished (real data) */
  runState?: RunState
  /** How long the unfinished run has been going, on the server's clock */
  activeForSeconds?: number
  /** The unfinished run has gone on longer than the backend's STUCK_AFTER_MINUTES */
  stuck?: boolean
}

/**
 * Last commit information
 */
export interface LastCommit {
  hash: string
  message: string
  author: string
  url: string
  pushedAt: string
}

/**
 * Complete pipeline information
 */
export interface Pipeline {
  latestRun: LatestRun
  lastCommit: LastCommit
}

/**
 * Core Service object - represents a microservice in the DevOps Galaxy
 */
export interface Service {
  id: string
  name: string
  description: string
  team: string
  repository: string
  dataSource: 'github' | 'gitlab' | 'bitbucket' | 'jenkins'
  position: Position
  dependencies: string[]  // IDs of services this depends on
  status: ServiceStatus
  lastUpdate: string | null  // null: never fetched successfully
  pipeline: Pipeline | null  // null: no pipeline data (see `error` or status 'unknown')
  error?: string  // why data is missing or out of date (e.g. upstream failure)
  /** The last refresh failed, so `status` and `pipeline` are the last known ones (real data) */
  stale?: boolean
  /** Why `status` is 'unknown' (real data) */
  unknownReason?: UnknownReason
}

/**
 * New service input (for adding services)
 */
export interface NewServiceInput {
  id?: string
  name: string
  team: string
  description?: string
  repository?: string
  dependencies?: string[]
  status: HealthStatus
  pipeline?: Pipeline
}

/**
 * Service statistics
 */
export interface ServiceStats {
  total: number
  healthy: number
  running: number
  failed: number
  unknown: number
}

/**
 * Return type of useServices hook
 */
export interface UseServicesReturn {
  // State
  services: Service[]
  selectedService: Service | null
  loading: boolean
  error: string | null
  /** The data source is read-only: services cannot be added, edited or deleted */
  readOnly: boolean
  /** The latest live refresh failed; `services` is the last known state */
  refreshError: string | null
  /** How old the data is; null for sources that do not report it (mock data) */
  freshness: FreshnessSnapshot | null
  /** How many services the data source returned beyond SPIRAL_CONFIG.MAX_SERVICES; they are not shown */
  hiddenServices: number

  // Selection methods
  selectService: (serviceId: string) => void
  clearSelection: () => void

  // CRUD methods
  updateService: (serviceId: string, updates: Partial<Service>) => Promise<void>
  addService: (newService: NewServiceInput) => Promise<void>
  deleteService: (serviceId: string) => Promise<void>

  // Query methods
  getServiceById: (serviceId: string) => Service | undefined
  getDependencies: (serviceId: string) => Service[]
  getDependents: (serviceId: string) => Service[]
}

/**
 * Animation configuration
 */
export interface AnimationConfig {
  rotationSpeed: number  // Radians per frame
}

/**
 * Spiral configuration
 */
export interface SpiralConfig {
  baseRadius: number          // Starting distance from center
  maxRadialDistance: number   // Total radial growth
  maxTheta: number           // Maximum angle extent
}

/**
 * Position on the spiral (calculated)
 */
export interface CalculatedPosition {
  x: number
  y: number
  r: number      // Radius
  angle: number  // Current angle with rotation applied
}

/**
 * Container center coordinates
 */
export interface ContainerCenter {
  x: number
  y: number
}
