/**
 * Express app factory. Dependencies are injected so tests can build an app
 * around fake adapters without touching the network.
 */

import express from 'express'
import cors from 'cors'
import { HttpError } from './errors.js'
import { createServicesRouter } from './routes/services.js'
import { createStaticFrontend } from './staticFrontend.js'

export function createApp({ config, registry, aggregator, logger = console, now = Date.now }) {
  const app = express()
  app.disable('x-powered-by')
  // Cheap hardening for every response (page, assets, config and API alike)
  app.use((req, res, next) => {
    res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY' })
    next()
  })
  app.use(cors({ origin: config.corsOrigins, methods: ['GET'] }))

  // Three questions, three endpoints:
  //   /api/health        what is going on? The details; `status` is ok | starting | degraded | down.
  //                      Always 200 (the process answered): monitors read the body.
  //   /api/health/live   is the process up? For a restart decision. Touches nothing else, so an upstream
  //                      outage can never get a healthy process restarted.
  //   /api/health/ready  can it serve current data? 503 while starting or down, with the reasons.
  const report = () => ({
    timestamp: new Date().toISOString(),
    uptimeSeconds: Math.round(process.uptime()),
    services: registry.size,
    // Whether a token is CONFIGURED. Whether GitHub accepts it is `auth.rejected`.
    githubAuthenticated: Boolean(config.githubToken),
    ...aggregator.health()
  })

  app.get('/api/health', (req, res) => {
    res.json(report())
  })

  app.get('/api/health/live', (req, res) => {
    res.json({ status: 'alive' })
  })

  app.get('/api/health/ready', (req, res) => {
    const body = report()
    res.status(body.status === 'starting' || body.status === 'down' ? 503 : 200).json(body)
  })

  app.use(
    '/api/services',
    createServicesRouter({
      registry,
      aggregator,
      refreshIntervalMs: config.refreshIntervalMs,
      stuckAfterMs: config.stuckAfterMs,
      now
    })
  )

  if (config.staticDir) {
    const frontend = createStaticFrontend({
      dir: config.staticDir,
      publicApiUrl: config.publicApiUrl,
      dataSource: config.dataSource
    })
    // /api is the API's: an unknown API path must be a JSON 404, never a file that happens to match
    app.use((req, res, next) => (req.path.startsWith('/api/') ? next() : frontend(req, res, next)))
  }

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
