/**
 * Entry point: load config, build the object graph, start refreshing, listen.
 */

import { loadConfig, isLoopbackHost } from './config.js'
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
const aggregator = createPipelineAggregator({ registry, adapters, refreshIntervalMs: config.refreshIntervalMs })
const scheduler = createScheduler({
  refresh: () => aggregator.refreshAll(),
  intervalMs: config.refreshIntervalMs
})
const app = createApp({ config, registry, aggregator })

if (config.githubToken) {
  // Where it came from, never what it is
  console.log(`[server] GitHub token loaded from ${config.tokenSource === 'file' ? 'GITHUB_TOKEN_FILE' : 'GITHUB_TOKEN'}`)
} else {
  console.warn(
    '[server] No GitHub token (GITHUB_TOKEN or GITHUB_TOKEN_FILE): GitHub allows only 60 requests/hour unauthenticated. ' +
      `Refreshing every ${config.refreshIntervalMs / 1000}s; set a token for faster updates and private repos.`
  )
}

const server = app.listen(config.port, config.host, () => {
  const { address, port } = server.address()
  console.log(
    `[server] DevOps Galaxy API on http://${address.includes(':') ? `[${address}]` : address}:${port} ` +
      `(${registry.size} services, refresh every ${config.refreshIntervalMs / 1000}s)`
  )
  if (!isLoopbackHost(config.host)) {
    console.warn(
      `[server] HOST=${config.host}: the API is reachable from other machines and has NO authentication. ` +
        'It serves CI status and commit messages (including those of private repositories); ' +
        'put it behind a reverse proxy or network rule you control. ' +
        'Inside a container this is expected: publish the port on 127.0.0.1 only (see the README).'
    )
  }
  if (config.staticDir) console.log(`[server] serving the frontend from ${config.staticDir}`)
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
