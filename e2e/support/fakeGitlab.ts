/**
 * A fake GitLab for the browser tests, like the fake GitHub: a real HTTP server a test can change on the fly.
 * A project's mode is one of: ok | failing (a project not listed is "ok").
 */

import http from 'node:http'
import type { AddressInfo } from 'node:net'

export interface FakeGitlab {
  /** Goes into GITLAB_API_URL */
  url: string
  /** Keyed by project path, e.g. "acme/platform/web" */
  modes: Record<string, string>
  close: () => Promise<void>
}

const minutesAgo = (minutes: number): string => new Date(Date.now() - minutes * 60_000).toISOString()

export async function startFakeGitlab(): Promise<FakeGitlab> {
  const fake: FakeGitlab = { url: '', modes: {}, close: async () => {} }
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://fake')
    const project = decodeURIComponent(url.pathname.split('/')[4] ?? '')
    const status = fake.modes[project] === 'failing' ? 'failed' : 'success'
    const web = `https://gitlab.com/${project}`
    const body = url.pathname.endsWith('/jobs')
      ? ['build', 'test'].map((stage, index) => ({
          id: index + 1,
          name: `${stage}-job`,
          stage,
          status: stage === 'test' ? status : 'success',
          allow_failure: false,
          started_at: minutesAgo(29),
          finished_at: minutesAgo(27),
          web_url: `${web}/-/jobs/${index + 1}`,
          user: { username: 'dev' },
          commit: { id: 'def456abc123', title: 'Change on GitLab', author_name: 'Dev', committed_date: minutesAgo(31), web_url: `${web}/-/commit/def456abc123` }
        }))
      : [
          {
            // A new status is a new pipeline, as in real life (the jobs of a finished one are cached)
            id: status === 'failed' ? 902 : 901,
            iid: 7,
            sha: 'def456abc123',
            ref: 'main',
            status,
            source: 'push',
            created_at: minutesAgo(30),
            updated_at: status === 'failed' ? '2026-01-02T00:00:00Z' : '2026-01-01T00:00:00Z',
            web_url: `${web}/-/pipelines/901`
          }
        ]
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(body))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  fake.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v4`
  fake.close = () =>
    new Promise<void>((resolve) => {
      server.closeAllConnections()
      server.close(() => resolve())
    })
  return fake
}
