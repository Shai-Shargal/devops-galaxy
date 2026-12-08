/**
 * GitLab payloads shaped like the real API (field names checked against gitlab.com's
 * /pipelines and /pipelines/:id/jobs responses).
 */

export function makeGlPipeline(overrides = {}) {
  return {
    id: 5001,
    iid: 42,
    project_id: 7,
    sha: 'abc123def456',
    ref: 'main',
    status: 'success',
    source: 'push',
    created_at: '2026-09-04T10:00:00.000Z',
    updated_at: '2026-09-04T10:25:00.000Z',
    web_url: 'https://gitlab.com/acme/platform/api/-/pipelines/5001',
    name: null,
    ...overrides
  }
}

export function makeGlJob(overrides = {}) {
  return {
    id: 1,
    name: 'compile',
    stage: 'build',
    status: 'success',
    allow_failure: false,
    created_at: '2026-09-04T10:00:00.000Z',
    started_at: '2026-09-04T10:00:00.000Z',
    finished_at: '2026-09-04T10:05:30.000Z',
    web_url: 'https://gitlab.com/acme/platform/api/-/jobs/1',
    user: { username: 'alice' },
    commit: {
      id: 'abc123def456',
      title: 'Fix API response parsing',
      message: 'Fix API response parsing\n\nLonger body that should be dropped\n',
      author_name: 'Alice Chen',
      author_email: 'alice@example.com',
      committed_date: '2026-09-04T09:55:00.000Z',
      web_url: 'https://gitlab.com/acme/platform/api/-/commit/abc123def456'
    },
    ...overrides
  }
}
