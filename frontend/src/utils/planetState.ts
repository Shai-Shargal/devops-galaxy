/**
 * What a planet says about itself beyond its colour.
 *
 * Colour says healthy, running, failing or unknown. It cannot say "not asked yet", "this repository
 * has no runs", "GitHub could not be reached", "this status is old because the last refresh failed",
 * or "this run has been queued for a month". One place decides which of those applies and what to
 * call it, so the planet's accessible name, its tooltip and the detail panel can never disagree.
 *
 * Pure and import-free (type imports only), so it is unit-tested directly with Node.
 */

import type { RunState, Service, ServiceStatus, UnknownReason } from '../types'

export type PlanetKind =
  | 'normal'
  | 'warming' // no status yet because nobody has asked yet
  | 'no_runs' // asked: the repository has no usable runs
  | 'unreachable' // asked: the upstream call failed and there is nothing earlier to show
  | 'unknown' // no status and no reason (an older backend)
  | 'stale' // a status, but the last refresh failed
  | 'stuck' // an unfinished run that has gone on too long
  | 'waiting' // an unfinished run waiting for approval
  | 'queued' // an unfinished run waiting for a runner

export interface PlanetStateInput {
  status: ServiceStatus
  stale?: boolean
  unknownReason?: UnknownReason
  error?: string
  runState?: RunState
  stuck?: boolean
  activeForSeconds?: number
  /** The backend has not finished its first refresh */
  warmingUp: boolean
  /** Its data is older than expected: a separate signal, shown by dimming (not part of `kind`) */
  overdue: boolean
}

export interface PlanetState {
  kind: PlanetKind
  /** A few words for the accessible name and the tooltip; '' when there is nothing to add */
  label: string
  /** A sentence for the detail panel; '' when there is nothing to add */
  detail: string
}

const MINUTE = 60
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** "under a minute", "12 min", "1 h 30 min", "3 days": how long a run has been going. */
export function formatActiveFor(seconds: number): string {
  if (seconds < MINUTE) return 'under a minute'
  if (seconds < HOUR) return `${Math.floor(seconds / MINUTE)} min`
  if (seconds < DAY) {
    const hours = Math.floor(seconds / HOUR)
    const minutes = Math.floor((seconds % HOUR) / MINUTE)
    return minutes > 0 ? `${hours} h ${minutes} min` : `${hours} h`
  }
  const days = Math.floor(seconds / DAY)
  return days === 1 ? '1 day' : `${days} days`
}

const RUN_STATE_WORDS: Record<RunState, string> = {
  queued: 'queued',
  waiting: 'waiting for approval',
  running: 'running'
}

const STATE: Record<Exclude<PlanetKind, 'normal' | 'unreachable' | 'stale' | 'stuck' | 'waiting' | 'queued'>, PlanetState> = {
  warming: { kind: 'warming', label: 'loading status', detail: 'Waiting for the first status from the CI system.' },
  no_runs: {
    kind: 'no_runs',
    label: 'no runs yet',
    detail: 'No pipeline runs were found for this service, so there is no status to show.'
  },
  unknown: { kind: 'unknown', label: 'status unknown', detail: 'The status of this service could not be determined.' }
}

const NORMAL: PlanetState = { kind: 'normal', label: '', detail: '' }

/** The backend's messages are sentences; drop a final full stop so ours can add its own punctuation. */
const withoutFinalStop = (text: string): string => text.replace(/[.\s]+$/, '')

export function planetState(input: PlanetStateInput): PlanetState {
  const error = input.error ? withoutFinalStop(input.error) : ''
  if (input.status === 'unknown') {
    if (input.warmingUp) return STATE.warming
    switch (input.unknownReason) {
      case 'not_fetched':
        return { ...STATE.warming, label: 'not checked yet', detail: 'This service has not been checked yet.' }
      case 'no_runs':
        return STATE.no_runs
      case 'error':
        return {
          kind: 'unreachable',
          label: 'unreachable',
          detail: `Could not read this service's status${error ? `: ${error}` : ''}.`
        }
      default:
        return STATE.unknown
    }
  }

  // The last refresh failed: the colour is the last known one, and nothing says what is true now
  if (input.stale) {
    return {
      kind: 'stale',
      label: 'status may be out of date: last refresh failed',
      detail: `The latest refresh failed${error ? ` (${error})` : ''}. Showing the last known status.`
    }
  }

  // Run details only mean something for a run that has not finished (an orange planet)
  if (input.status !== 'orange' || !input.runState) return NORMAL

  const duration = input.activeForSeconds !== undefined ? formatActiveFor(input.activeForSeconds) : null
  const word = RUN_STATE_WORDS[input.runState]
  if (input.stuck) {
    return {
      kind: 'stuck',
      label: `stuck: ${word}${duration ? ` for ${duration}` : ''}`,
      detail:
        `This run has been ${word} for ${duration ?? 'longer than expected'}` +
        `${duration ? ', longer than expected' : ''}. A runner may be down or an approval may be pending.`
    }
  }
  if (input.runState === 'waiting') {
    return {
      kind: 'waiting',
      label: 'waiting for approval',
      detail: `Waiting for approval${duration ? ` for ${duration}` : ''}: someone has to approve or start a step before this run can continue.`
    }
  }
  if (input.runState === 'queued') {
    return {
      kind: 'queued',
      label: 'queued',
      detail: `Queued${duration ? ` for ${duration}` : ''}, waiting for a runner.`
    }
  }
  return NORMAL
}

/** The state of one service: the fields of a `Service` fed to `planetState`. */
export function planetStateFor(service: Service, context: { warmingUp: boolean; overdue: boolean }): PlanetState {
  const run = service.pipeline?.latestRun
  return planetState({
    status: service.status,
    stale: service.stale,
    unknownReason: service.unknownReason,
    error: service.error,
    runState: run?.runState,
    stuck: run?.stuck,
    activeForSeconds: run?.activeForSeconds,
    warmingUp: context.warmingUp,
    overdue: context.overdue
  })
}
