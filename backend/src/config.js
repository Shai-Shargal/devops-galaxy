/**
 * Runtime configuration, read from environment variables.
 * Pure function of `env` so tests can pass their own.
 */

import { fileURLToPath } from 'node:url'

const DEFAULT_SERVICES_FILE = fileURLToPath(new URL('../data/services.json', import.meta.url))

// GitHub allows 60 requests/hour unauthenticated vs 5000/hour with a token, so
// poll far less often when there is no token.
const DEFAULT_INTERVAL_WITH_TOKEN_MS = 30_000
const DEFAULT_INTERVAL_WITHOUT_TOKEN_MS = 300_000
const MIN_INTERVAL_MS = 1_000
const DEFAULT_HOST = '127.0.0.1'

function parseInteger(name, raw, { min, max }) {
  const value = Number(raw)
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max} (got "${raw}")`)
  }
  return value
}

/** Split a comma-separated list, dropping blanks; use `fallback` when nothing is left. */
function parseFileList(raw, fallback) {
  const files = (raw ?? '')
    .split(',')
    .map((file) => file.trim())
    .filter(Boolean)
  return files.length > 0 ? files : [fallback]
}

/** Is `host` an address that only this machine can reach? (Anything else exposes the API.) */
export function isLoopbackHost(host) {
  const h = host.toLowerCase()
  return h === 'localhost' || h === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h)
}

export function loadConfig(env = process.env) {
  const githubToken = env.GITHUB_TOKEN?.trim() || null

  const refreshIntervalMs =
    env.REFRESH_INTERVAL === undefined || env.REFRESH_INTERVAL === ''
      ? githubToken
        ? DEFAULT_INTERVAL_WITH_TOKEN_MS
        : DEFAULT_INTERVAL_WITHOUT_TOKEN_MS
      : parseInteger('REFRESH_INTERVAL', env.REFRESH_INTERVAL, {
          min: MIN_INTERVAL_MS,
          max: 86_400_000
        })

  return {
    nodeEnv: env.NODE_ENV || 'development',
    port: env.PORT ? parseInteger('PORT', env.PORT, { min: 0, max: 65535 }) : 3000,
    // Loopback by default: the API has no authentication, so reaching it from other machines must be
    // a decision (HOST=0.0.0.0, e.g. inside a container), never an accident of a bare listen(port).
    host: env.HOST?.trim() || DEFAULT_HOST,
    githubToken,
    githubApiUrl: (env.GITHUB_API_URL || 'https://api.github.com').replace(/\/+$/, ''),
    refreshIntervalMs,
    // One or more services files (comma-separated), merged in order
    servicesFiles: parseFileList(env.SERVICES_FILE, DEFAULT_SERVICES_FILE),
    // Comma-separated list of browser origins allowed to call the API.
    corsOrigins: (env.CORS_ORIGINS || 'http://localhost:5173')
      .split(',')
      .map((o) => o.trim())
      .filter(Boolean)
  }
}
