/**
 * Entry point: load config, build the object graph, start refreshing, listen.
 */

import { loadConfig } from './config.js'
import { createApp } from './app.js'
import { loadServiceRegistry } from './services/serviceRegistry.js'
import { createPipelineAggregator } from './services/pipelineAggregator.js'
import { createScheduler } from './services/dataRefresh.js'
import { createAdapterRegistry } from './adapters/adapterRegistry.js'
import { createGithubAdapter } from './adapters/githubAdapter.js'

const config = loadConfig()

const adapters = createAdapterRegistry([
  createGithubAdapter({ token: config.githubToken, apiUrl: config.githubApiUrl })
])
const registry = loadServiceRegistry(config.servicesFiles, {
  supportedSources: adapters.supportedSources()
})
const aggregator = createPipelineAggregator({ registry, adapters })
const scheduler = createScheduler({
  refresh: () => aggregator.refreshAll(),
  intervalMs: config.refreshIntervalMs
})
const app = createApp({ config, registry, aggregator })

if (!config.githubToken) {
  console.warn(
    '[server] GITHUB_TOKEN is not set: GitHub allows only 60 requests/hour unauthenticated. ' +
      `Refreshing every ${config.refreshIntervalMs / 1000}s; set a token for faster updates and private repos.`
  )
}

const server = app.listen(config.port, () => {
  console.log(
    `[server] DevOps Galaxy API on http://localhost:${server.address().port} ` +
      `(${registry.size} services, refresh every ${config.refreshIntervalMs / 1000}s)`
  )
  scheduler.start()
})

function shutdown(signal) {
  console.log(`[server] ${signal} received, shutting down`)
  scheduler.stop()
  server.close(() => process.exit(0))
  // Don't hang forever on keep-alive connections
  setTimeout(() => process.exit(1), 5_000).unref()
}
process.on('SIGINT', () => shutdown('SIGINT'))
process.on('SIGTERM', () => shutdown('SIGTERM'))
