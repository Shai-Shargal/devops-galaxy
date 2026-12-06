/**
 * Runtime configuration, read from environment variables.
 * Pure function of `env` so tests can pass their own.
 */

import { readFileSync } from 'node:fs'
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

const DEFAULT_STUCK_AFTER_MINUTES = 60

function parseStuckAfter(raw) {
  if (raw === undefined || raw === '') return DEFAULT_STUCK_AFTER_MINUTES * 60_000
  // 5 minutes to 7 days: shorter flags every ordinary build, longer is not "stuck" any more
  return parseInteger('STUCK_AFTER_MINUTES', raw, { min: 5, max: 10_080 }) * 60_000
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

/**
 * A usable PUBLIC_API_URL: "" (the page's own origin), a path prefix ("/galaxy") or an http(s) URL,
 * without trailing slashes. Anything else stops the start: it is handed to every browser, so a typo
 * must not turn into a broken page. (Same rules as cleanApiUrl in the frontend's runtimeConfig.ts.)
 */
function parsePublicApiUrl(raw) {
  const text = (raw ?? '').trim()
  if (/^\/*$/.test(text)) return ''
  const valid =
    (text.startsWith('/') && !text.startsWith('//') && !/\s/.test(text)) || /^https?:\/\/\S+$/i.test(text)
  if (!valid) {
    throw new Error(`PUBLIC_API_URL must be empty, a path like "/galaxy", or an http(s) URL (got "${raw}")`)
  }
  return text.replace(/\/+$/, '')
}

function parseDataSource(raw) {
  const value = (raw ?? '').trim()
  if (value === '') return null
  if (value !== 'mock' && value !== 'real') throw new Error(`DATA_SOURCE must be "mock" or "real" (got "${raw}")`)
  return value
}

/**
 * The GitHub token, and where it came from. GITHUB_TOKEN_FILE (a Docker/Kubernetes secret mounted as a
 * file) wins over GITHUB_TOKEN, so a deployment can keep the token out of the environment, where
 * `docker inspect` would show it. Errors name the setting and the path, never the content.
 */
function loadGithubToken(env, readFile) {
  const file = env.GITHUB_TOKEN_FILE?.trim()
  if (file) {
    let content
    try {
      content = readFile(file)
    } catch (err) {
      throw new Error(`GITHUB_TOKEN_FILE "${file}" could not be read: ${err.code ?? 'unknown error'}`, { cause: err })
    }
    const token = String(content).trim()
    if (token === '') throw new Error(`GITHUB_TOKEN_FILE "${file}" is empty`)
    if (/\s/.test(token)) throw new Error(`GITHUB_TOKEN_FILE "${file}" must contain just the token, on one line`)
    return { githubToken: token, tokenSource: 'file' }
  }
  const token = env.GITHUB_TOKEN?.trim() || null
  return { githubToken: token, tokenSource: token ? 'env' : null }
}

export function loadConfig(env = process.env, { readFile = (file) => readFileSync(file, 'utf8') } = {}) {
  const { githubToken, tokenSource } = loadGithubToken(env, readFile)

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
    tokenSource,
    // Serve the built frontend from this directory (the Docker image sets it); unset = API only
    staticDir: env.STATIC_DIR?.trim() || null,
    // What the browser is told about the backend (GET /config.js): see frontend utils/runtimeConfig.ts
    publicApiUrl: parsePublicApiUrl(env.PUBLIC_API_URL),
    dataSource: parseDataSource(env.DATA_SOURCE),
    githubApiUrl: (env.GITHUB_API_URL || 'https://api.github.com').replace(/\/+$/, ''),
    refreshIntervalMs,
    // An unfinished run older than this is flagged "stuck" (settings are in minutes, held in ms)
    stuckAfterMs: parseStuckAfter(env.STUCK_AFTER_MINUTES),
    // One or more services files (comma-separated), merged in order
    servicesFiles: parseFileList(env.SERVICES_FILE, DEFAULT_SERVICES_FILE),
    // Comma-separated list of browser origins allowed to call the API.
    corsOrigins: (env.CORS_ORIGINS || 'http://localhost:5173')
      .split(',')
      .map((o) => o.trim())
      .filter(Boolean)
  }
}
