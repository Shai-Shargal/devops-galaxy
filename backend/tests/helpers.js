/** Shared test fixtures and fakes. */

export const silentLogger = { log() {}, warn() {}, error() {}, info() {} }

/** A GitHub workflow run shaped like the real API, with overrides. */
export function makeRun(overrides = {}) {
  return {
    id: 1001,
    run_number: 42,
    status: 'completed',
    conclusion: 'success',
    event: 'push',
    head_branch: 'main',
    head_sha: 'abc123def456',
    html_url: 'https://github.com/acme/api/actions/runs/1001',
    created_at: '2026-09-04T10:00:00Z',
    run_started_at: '2026-09-04T10:00:00Z',
    updated_at: '2026-09-04T10:25:00Z',
    head_commit: {
      id: 'abc123def456',
      message: 'Fix API response parsing\n\nLonger body that should be dropped',
      timestamp: '2026-09-04T09:55:00Z',
      author: { name: 'Alice Chen', email: 'alice@example.com' }
    },
    actor: { login: 'alice' },
    triggering_actor: { login: 'alice-bot' },
    repository: { html_url: 'https://github.com/acme/api' },
    head_repository: { full_name: 'acme/api' },
    ...overrides
  }
}

/** A GitHub job, with overrides. */
export function makeJob(overrides = {}) {
  return {
    name: 'build',
    status: 'completed',
    conclusion: 'success',
    started_at: '2026-09-04T10:00:00Z',
    completed_at: '2026-09-04T10:05:30Z',
    html_url: 'https://github.com/acme/api/actions/runs/1001/job/1',
    ...overrides
  }
}

export function makeService(overrides = {}) {
  return {
    id: 'api',
    name: 'API',
    description: 'Backend API',
    team: 'Backend',
    repository: 'https://github.com/acme/api',
    documentation: '',
    dataSource: 'github',
    dataSourceId: 'acme/api',
    branch: 'main',
    workflow: undefined,
    dependsOn: [],
    ...overrides
  }
}

export function jsonResponse(body, { status = 200, headers = {} } = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers }
  })
}
