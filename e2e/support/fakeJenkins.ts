/**
 * A fake Jenkins for the browser tests: a real HTTP server a test can change on the fly.
 * "team/pay" is a multibranch Pipeline with a stage view; "team/nightly" is a freestyle job without one.
 * A job's mode is one of: ok | failing | queued | approval (a job not listed is "ok").
 */

import http from 'node:http'
import type { AddressInfo } from 'node:net'

export interface FakeJenkins {
  /** Goes into JENKINS_URL */
  url: string
  /** Keyed by job name: "pay" or "nightly" */
  modes: Record<string, string>
  /** false: every request is answered 401 (the API token was revoked) */
  tokenValid: boolean
  close: () => Promise<void>
}

const minutesAgo = (minutes: number): number => Date.now() - minutes * 60_000

function jobFor(mode: string): Record<string, unknown> {
  const running = mode === 'approval'
  const build = {
    // A new situation is a new build, as in real life (the stages of a finished one are cached)
    number: mode === 'ok' ? 7 : 8,
    result: running ? null : mode === 'failing' ? 'FAILURE' : 'SUCCESS',
    building: running,
    timestamp: minutesAgo(10),
    duration: running ? 0 : 120_000,
    actions: [{ lastBuiltRevision: { SHA1: 'fed321cba987' } }],
    changeSets: [{ items: [{ commitId: 'fed321cba987', msg: 'Change built by Jenkins', timestamp: minutesAgo(11), author: { fullName: 'Dev' } }] }]
  }
  const queued = mode === 'queued'
  return { builds: queued ? [] : [build], inQueue: queued, queueItem: queued ? { inQueueSince: minutesAgo(2) } : null }
}

function stagesFor(mode: string): Record<string, unknown> {
  const test = mode === 'approval' ? 'PAUSED_PENDING_INPUT' : mode === 'failing' ? 'FAILED' : 'SUCCESS'
  const stage = (name: string, status: string) => ({ name, status, startTimeMillis: minutesAgo(9), durationMillis: 60_000 })
  return { status: mode === 'approval' ? 'PAUSED_PENDING_INPUT' : 'SUCCESS', stages: [stage('Build', 'SUCCESS'), stage('Test', test)] }
}

export async function startFakeJenkins(): Promise<FakeJenkins> {
  const fake: FakeJenkins = { url: '', modes: {}, tokenValid: true, close: async () => {} }
  const server = http.createServer((req, res) => {
    const { pathname } = new URL(req.url ?? '/', 'http://fake')
    const send = (status: number, body: unknown): void => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    if (!fake.tokenValid) return send(401, 'Unauthorized')
    // /job/team/job/<name>/...
    const name = pathname.split('/')[4] ?? ''
    const mode = fake.modes[name] ?? 'ok'
    if (pathname.endsWith('/wfapi/describe')) return name === 'pay' ? send(200, stagesFor(mode)) : send(404, 'Not found')
    if (pathname === '/job/team/job/pay/api/json') return send(200, { jobs: [{ name: 'main' }] })
    send(200, jobFor(mode))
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
