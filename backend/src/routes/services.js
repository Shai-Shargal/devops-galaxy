/**
 * /api/services routes (see docs/06-api-design.md).
 *
 *   GET /api/services               list with current status
 *                                   (?include=pipeline embeds each pipeline)
 *   GET /api/services/:id           service metadata
 *   GET /api/services/:id/pipeline  latest pipeline details
 *
 * Addition to the doc: a service whose status could not be determined has
 * status "unknown" (never fetched, repo has no usable runs, or the upstream
 * call failed with no earlier data). The list still returns it, with an
 * `error` message when there is one, rather than failing the whole request.
 */

import { Router } from 'express'
import { HttpError } from '../errors.js'
import { withActivity } from '../services/stuckRuns.js'

const DEFAULT_STUCK_AFTER_MS = 60 * 60_000

export function createServicesRouter({
  registry,
  aggregator,
  refreshIntervalMs = null,
  stuckAfterMs = DEFAULT_STUCK_AFTER_MS,
  now = Date.now
}) {
  const router = Router()

  function requireService(id) {
    const service = registry.get(id)
    if (!service) throw new HttpError(404, 'Service not found', { serviceId: id })
    return service
  }

  /** The cached pipeline, with how long an unfinished run has been going and whether that is too long. */
  const pipelineOf = (view) => withActivity(view.pipeline, now(), stuckAfterMs, { stale: view.stale })

  router.get('/', (req, res) => {
    // ?include=pipeline[,...] — one request instead of one per service
    const includes = [req.query.include ?? []].flat().flatMap((v) => String(v).split(','))
    const includePipeline = includes.includes('pipeline')

    const services = registry.all().map((service) => {
      const view = aggregator.view(service.id)
      const commit = view.pipeline?.lastCommit
      return {
        id: service.id,
        name: service.name,
        description: service.description,
        team: service.team,
        repository: service.repository,
        documentation: service.documentation,
        dataSource: service.dataSource,
        dependsOn: service.dependsOn,
        status: view.status,
        lastUpdated: view.fetchedAt,
        lastCommit: commit ? { hash: commit.hash, message: commit.message } : null,
        ...(includePipeline && { pipeline: pipelineOf(view) }),
        ...(view.stale && { stale: true }),
        ...(view.error && { error: view.error.message }),
        ...(view.unknownReason && { unknownReason: view.unknownReason })
      }
    })
    // `timestamp` is the server's clock; `refreshIntervalMs` is how often the data is meant to be
    // refreshed. Together with each service's `lastUpdated` they let a client work out how old
    // the data is, and whether it is overdue, without trusting its own clock.
    res.json({
      services,
      count: services.length,
      timestamp: new Date(now()).toISOString(),
      refreshIntervalMs,
      // Nothing has been fetched yet: every planet is grey for lack of an answer, not because of one
      warmingUp: aggregator.warmingUp()
    })
  })

  router.get('/:id', (req, res) => {
    const service = requireService(req.params.id)
    res.json({
      service: {
        id: service.id,
        name: service.name,
        description: service.description,
        team: service.team,
        repository: service.repository,
        documentation: service.documentation,
        dataSource: service.dataSource,
        dataSourceId: service.dataSourceId,
        branch: service.branch,
        ...(service.workflow && { workflow: service.workflow }),
        dependsOn: service.dependsOn
      }
    })
  })

  router.get('/:id/pipeline', (req, res) => {
    const service = requireService(req.params.id)
    const view = aggregator.view(service.id)

    if (view.pipeline) {
      return res.json({
        pipeline: pipelineOf(view),
        ...(view.stale && { stale: true, error: view.error.message })
      })
    }
    if (view.noPipeline) {
      throw new HttpError(404, 'No pipeline data available', {
        serviceId: service.id,
        reason: `No usable workflow runs found on branch "${service.branch}"`
      })
    }
    if (view.error) {
      throw new HttpError(503, 'Pipeline data unavailable', {
        serviceId: service.id,
        reason: view.error.message
      })
    }
    res.set('Retry-After', '5')
    throw new HttpError(503, 'Pipeline data not available yet', {
      serviceId: service.id,
      reason: 'The initial refresh has not completed'
    })
  })

  return router
}
