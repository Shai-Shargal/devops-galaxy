/**
 * Entry point: load config, build the object graph, start refreshing, listen.
 */

import { loadConfig, isLoopbackHost, refreshIntervalFor } from './config.js'
import { createApp } from './app.js'
import { loadServiceRegistry } from './services/serviceRegistry.js'
import { createPipelineAggregator } from './services/pipelineAggregator.js'
import { createScheduler } from './services/dataRefresh.js'
import { createAdapterRegistry } from './adapters/adapterRegistry.js'
import { createGithubAdapter } from './adapters/githubAdapter.js'
import { createGitlabAdapter } from './adapters/gitlabAdapter.js'
import { createJenkinsAdapter } from './adapters/jenkinsAdapter.js'

const config = loadConfig()

const registry = loadServiceRegistry(config.servicesFiles, {
  supportedSources: ['github', 'gitlab', 'jenkins'],
  webUrls: { gitlab: config.gitlabWebUrl, jenkins: config.jenkinsUrl }
})
const sources = [...new Set(registry.all().map((service) => service.dataSource))]
// GitLab is only set up when something asks for it, so a GitHub-only install looks exactly as before
const usesGitlab = sources.includes('gitlab') || Boolean(config.gitlabToken)
// There is no public Jenkins, so only services say it is wanted
const usesJenkins = sources.includes('jenkins')
const adapters = createAdapterRegistry([
  createGithubAdapter({ token: config.githubToken, apiUrl: config.githubApiUrl }),
  ...(usesGitlab ? [createGitlabAdapter({ token: config.gitlabToken, apiUrl: config.gitlabApiUrl })] : []),
  ...(usesJenkins
    ? [createJenkinsAdapter({ url: config.jenkinsUrl, user: config.jenkinsUser, token: config.jenkinsToken })]
    : [])
])
config.refreshIntervalMs = refreshIntervalFor(config, sources)

const aggregator = createPipelineAggregator({ registry, adapters, refreshIntervalMs: config.refreshIntervalMs })
const scheduler = createScheduler({
  refresh: () => aggregator.refreshAll(),
  intervalMs: config.refreshIntervalMs
})
const app = createApp({ config, registry, aggregator })

// Where a token came from, never what it is
const setting = (name, source) => (source === 'file' ? `${name}_FILE` : name)
if (config.gitlabToken) {
  console.log(`[server] GitLab token loaded from ${setting('GITLAB_TOKEN', config.gitlabTokenSource)}`)
} else if (sources.includes('gitlab')) {
  console.warn('[server] No GitLab token (GITLAB_TOKEN or GITLAB_TOKEN_FILE): only public projects can be read.')
}
if (usesJenkins && config.jenkinsToken) {
  console.log(`[server] Jenkins credentials loaded from ${setting('JENKINS_TOKEN', config.jenkinsTokenSource)}`)
} else if (usesJenkins) {
  console.warn('[server] No Jenkins credentials (JENKINS_USER and JENKINS_TOKEN): reading anonymously, which many Jenkins servers refuse.')
}
if (config.githubToken) {
  console.log(`[server] GitHub token loaded from ${setting('GITHUB_TOKEN', config.tokenSource)}`)
} else if (sources.length === 0 || sources.includes('github')) {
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
