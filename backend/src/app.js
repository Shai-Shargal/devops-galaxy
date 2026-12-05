/**
 * Express app factory. Dependencies are injected so tests can build an app
 * around fake adapters without touching the network.
 */

import express from 'express'
import cors from 'cors'
import { HttpError } from './errors.js'
import { createServicesRouter } from './routes/services.js'

export function createApp({ config, registry, aggregator, logger = console }) {
  const app = express()
  app.disable('x-powered-by')
  app.use(cors({ origin: config.corsOrigins, methods: ['GET'] }))

  app.get('/api/health', (req, res) => {
    res.json({
      status: 'ok',
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.round(process.uptime()),
      services: registry.size,
      githubAuthenticated: Boolean(config.githubToken),
      ...aggregator.health()
    })
  })

  app.use(
    '/api/services',
    createServicesRouter({ registry, aggregator, refreshIntervalMs: config.refreshIntervalMs })
  )

  app.use((req, res, next) => {
    next(new HttpError(404, 'Not found', { path: req.path }))
  })

  // eslint-disable-next-line no-unused-vars -- Express identifies error handlers by arity
  app.use((err, req, res, next) => {
    const isHttpError = err instanceof HttpError
    if (!isHttpError) logger.error('[app] unhandled error:', err)

    const statusCode = isHttpError ? err.statusCode : 500
    res.status(statusCode).json({
      error: isHttpError ? err.message : 'Internal server error',
      statusCode,
      ...(isHttpError && err.details && { details: err.details }),
      timestamp: new Date().toISOString()
    })
  })

  return app
}
