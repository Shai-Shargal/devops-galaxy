/**
 * A fake GitHub for the browser tests: a real HTTP server in the test's own process, so a test can change
 * what GitHub says (a repository turns red, goes 502, the token is revoked) by assigning a value.
 *
 * A repository's mode is one of: ok | failing | running | queued:<minutes> | waiting:<minutes> | empty | 404 | 502
 */

import http from 'node:http'
import type { AddressInfo } from 'node:net'

export interface FakeGithub {
  url: string
  /** What GitHub says about each repository; a repository not listed is "ok" */
  modes: Record<string, string>
  /** false: every request that carries a token is answered 401 (the token was revoked) */
  tokenValid: boolean
  /** Every answer waits this long (ms): GitHub being slow, e.g. while the backend is still warming up */
  delayMs: number
  /** true: every request is answered 429 (rate limited for ten minutes) */
  limited: boolean
  close: () => Promise<void>
}

const minutesAgo = (minutes: number): string => new Date(Date.now() - minutes * 60_000).toISOString()

function runFor(repo: string, mode: string): Record<string, unknown> {
  const [kind, minutes] = mode.split(':')
  const startedAt = minutesAgo(Number(minutes) || 2)
  const unfinished = kind === 'running' || kind === 'queued' || kind === 'waiting'
  const status = kind === 'queued' ? 'queued' : kind === 'waiting' ? 'waiting' : kind === 'running' ? 'in_progress' : 'completed'
  return {
    id: 1000 + [...repo].reduce((sum, ch) => sum + ch.charCodeAt(0), 0),
    run_number: 12,
    status,
    conclusion: unfinished ? null : kind === 'failing' ? 'failure' : 'success',
    event: 'push',
    head_branch: 'main',
    head_sha: 'abc123def456',
    html_url: `https://github.com/${repo}/actions/runs/1`,
    created_at: unfinished ? startedAt : minutesAgo(30),
    run_started_at: unfinished ? startedAt : minutesAgo(30),
    updated_at: minutesAgo(unfinished ? 1 : 25),
    head_commit: { id: 'abc123def456', message: 'Change something', timestamp: minutesAgo(31), author: { name: 'Dev' } },
    actor: { login: 'dev' },
    repository: { html_url: `https://github.com/${repo}` },
    head_repository: { full_name: repo }
  }
}

export async function startFakeGithub(): Promise<FakeGithub> {
  const fake: FakeGithub = { url: '', modes: {}, tokenValid: true, delayMs: 0, limited: false, close: async () => {} }
  const server = http.createServer((req, res) => {
    const send = (status: number, body: unknown): void => {
      const write = (): void => {
        res.writeHead(status, { 'content-type': 'application/json' })
        res.end(JSON.stringify(body))
      }
      if (fake.delayMs > 0) setTimeout(write, fake.delayMs)
      else write()
    }
    if (fake.limited) {
      res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '600' })
      return void res.end(JSON.stringify({ message: 'rate limited' }))
    }
    if (req.headers.authorization && !fake.tokenValid) return send(401, { message: 'Bad credentials' })

    const repo = new URL(req.url ?? '/', 'http://fake').pathname.split('/').slice(2, 4).join('/')
    const mode = fake.modes[repo] ?? 'ok'
    if (mode === '404') return send(404, { message: 'Not Found' })
    if (mode === '502') return send(502, { message: 'Bad gateway' })

    if ((req.url ?? '').includes('/jobs')) {
      const unfinished = /^(running|queued|waiting)/.test(mode)
      const job = (name: string, over: Record<string, unknown> = {}) => ({
        name, status: 'completed', conclusion: 'success', started_at: minutesAgo(29), completed_at: minutesAgo(27),
        html_url: `https://github.com/${repo}/actions/runs/1/job/1`, ...over
      })
      return send(200, {
        jobs: unfinished
          ? mode.startsWith('running') ? [job('Build'), job('Test', { status: 'in_progress', conclusion: null, completed_at: null })] : []
          : [job('Build'), job('Test', mode === 'failing' ? { conclusion: 'failure' } : {})]
      })
    }
    send(200, { workflow_runs: mode === 'empty' ? [] : [runFor(repo, mode)] })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  fake.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  fake.close = () =>
    new Promise<void>((resolve) => {
      server.closeAllConnections()
      server.close(() => resolve())
    })
  return fake
}
