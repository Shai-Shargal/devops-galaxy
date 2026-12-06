/**
 * Runtime configuration
 *
 * Where the backend is and which data source to use, decided when the page LOADS, not when the app is
 * built. The server hands the page a small `window.__GALAXY_CONFIG__` object (`/config.js`), so one
 * built image runs anywhere, with or without a GitHub token, without a rebuild. Pure and import-free,
 * so it is unit-tested directly with Node; `config/api.config.ts` and `services/index.ts` apply it.
 */

export type DataSource = 'mock' | 'real'

/** What the server handed the page. Every field is optional; invalid ones were dropped. */
export interface RuntimeConfig {
  apiUrl?: string
  dataSource?: DataSource
}

/** The dev-server default: the backend started with `npm run dev` in backend/. */
const DEV_API_URL = 'http://localhost:3000'

/**
 * A usable API base URL, or undefined for anything else.
 *  - "" (or "/"): the page's own origin, which is how the server-hosted build works
 *  - "/galaxy":   the same origin under a path prefix (behind a reverse proxy)
 *  - "https://host[:port][/path]": another origin
 * Trailing slashes are removed. Anything else ("localhost:3000", "//host", "javascript:...") is rejected
 * rather than turned into a broken or hostile base URL.
 */
export function cleanApiUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  if (/^\/*$/.test(text)) return ''
  if (text.startsWith('//')) return undefined
  if (text.startsWith('/')) return /\s/.test(text) ? undefined : text.replace(/\/+$/, '')
  if (/^https?:\/\/\S+$/i.test(text)) return text.replace(/\/+$/, '')
  return undefined
}

function cleanDataSource(value: unknown): DataSource | undefined {
  return value === 'mock' || value === 'real' ? value : undefined
}

/** Validate what `window.__GALAXY_CONFIG__` holds: fields are kept or dropped one by one. */
export function readRuntimeConfig(raw: unknown): RuntimeConfig {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {}
  const { apiUrl, dataSource } = raw as Record<string, unknown>
  const config: RuntimeConfig = {}
  const cleanUrl = cleanApiUrl(apiUrl)
  if (cleanUrl !== undefined) config.apiUrl = cleanUrl
  const source = cleanDataSource(dataSource)
  if (source !== undefined) config.dataSource = source
  return config
}

/**
 * The backend's base URL, highest priority first:
 *   1. the runtime value (even "", which means the page's own origin)
 *   2. VITE_API_URL, baked in at build time (still works, for anyone who sets it)
 *   3. development: http://localhost:3000; a production build: the page's own origin
 */
export function resolveApiBaseUrl({ runtime, build, dev }: { runtime: RuntimeConfig; build: unknown; dev: boolean }): string {
  return runtime.apiUrl ?? cleanApiUrl(build) ?? (dev ? DEV_API_URL : '')
}

/**
 * Where services come from, highest priority first:
 *   1. ?api=mock | ?api=real in the page URL (demo mode is always one query away)
 *   2. the server's runtime choice (e.g. a demo container without a token)
 *   3. VITE_DATA_SOURCE at build time
 *   4. development builds use mock; production builds use real
 */
export function resolveDataSource({
  query,
  runtime,
  build,
  dev
}: {
  query: string | null
  runtime: RuntimeConfig
  build: unknown
  dev: boolean
}): DataSource {
  return cleanDataSource(query) ?? runtime.dataSource ?? cleanDataSource(build) ?? (dev ? 'mock' : 'real')
}
