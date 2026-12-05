# DevOps Galaxy Backend

Express API that aggregates CI/CD pipeline status for the services listed in
[`data/services.json`](data/services.json). Today it supports **GitHub Actions**;
Jenkins and GitLab are planned (see `docs/04-architecture.md`).

## Run it

Requires Node >= 22.9.

```bash
cd backend
npm install
cp .env.example .env     # optional; every setting has a default
npm run dev              # http://localhost:3000, restarts on file changes
npm test                 # unit + HTTP tests, no network needed
```

Check it works:

```bash
curl localhost:3000/api/health
curl localhost:3000/api/services
curl localhost:3000/api/services/vite/pipeline
```

## Configuration

| Variable | Default | Notes |
|----------|---------|-------|
| `PORT` | `3000` | |
| `GITHUB_TOKEN` | _unset_ | Optional for public repos, required for private ones. Read-only access is enough. |
| `REFRESH_INTERVAL` | `30000` with a token, `300000` without | Milliseconds between refreshes. Unauthenticated GitHub allows only 60 requests/hour, hence the slower default. |
| `CORS_ORIGINS` | `http://localhost:5173` | Comma-separated browser origins allowed to call the API. |
| `SERVICES_FILE` | `data/services.json` | The service registry file, or several separated by commas (merged in order; see "Private repositories"). |
| `GITHUB_API_URL` | `https://api.github.com` | For GitHub Enterprise. |

## Tracking a service

Add an entry to `data/services.json`. The checked-in entries are this repo's own
CI plus the three services of [galaxy-demo](https://github.com/Shai-Shargal/galaxy-demo),
a sample project made for this dashboard (its README explains how to turn each
pipeline green, red or orange on demand). Replace them with your own:

```json
{
  "id": "payments",
  "name": "Payments",
  "team": "Payments Team",
  "dataSource": "github",
  "dataSourceId": "my-org/payments",
  "branch": "main",
  "workflow": "ci.yml",
  "dependsOn": ["api"]
}
```

`id`, `name`, `team`, `dataSource` and `dataSourceId` are required. The file is
validated at startup, so mistakes fail fast with a clear message.

### How many services

At most **50**. The backend refuses to start with more, and says so, because the galaxy layout is
built and tested for exactly that many (the closest two planets stay at least 24 px apart, checked
for every count up to 50). The number lives in two places that a test keeps equal:
`MAX_SERVICES` in `src/services/serviceRegistry.js` and in `frontend/src/config/spiral.config.ts`.
Raising it means re-checking the layout, since the spiral's length is derived from it.

### Private repositories

If this repo is public, don't list a private repo in the committed `data/services.json`: that
publishes its name. Put private services in `data/services.local.json` instead (same format,
git-ignored) and load both files:

```
SERVICES_FILE=data/services.json,data/services.local.json
```

Relative paths are resolved from where the backend is started (`backend/`). Ids must be unique
across the files, and a local entry can `dependsOn` a service from the committed file. The
committed file must stand on its own, so it must not depend on anything that is only in a local file.

The token needs access to the private repo. For a fine-grained token that means adding the repo
under "Repository access" and keeping **Actions: Read-only**. A **404** on a private repo means
the token cannot see it; a **403** usually means the Actions permission is missing.

**Set `workflow`.** Without it, the newest run of *any* workflow counts, so a
labeler or a nightly job can decide your service's colour. Name the workflow
file that represents CI health.

## How status is decided

For the configured branch, the newest workflow run that says something about
health wins:

| Run | Status |
|-----|--------|
| queued / in progress | `orange` |
| success | `green` |
| failure, timed out, startup failure, action required | `red` |
| cancelled, skipped, neutral | ignored, look at the next older run |
| no usable runs | `unknown` |

Pull-request runs and runs from forks are ignored: a failing PR from an outside
contributor must not turn your service red.

Jobs are grouped into `build` / `test` / `deploy` stages by name (for example
`test (node 20)` is `test`). Stages with no matching job are omitted, and every
job is still listed under `jobs` so nothing is hidden.

## Behavior under failure

- A failed refresh never discards good data: the last pipeline keeps being served,
  marked `"stale": true` with the error message.
- On a GitHub rate limit, all refreshing pauses until the reset time
  (visible as `rateLimitedUntil` in `/api/health`).
- Completed runs never change, so their jobs are fetched once and reused.
- A service that has never been fetched successfully is listed with
  `status: "unknown"` and an `error`, rather than failing the whole list.

## Staying within GitHub's rate limit

Every request to GitHub is **conditional** (`ETag` / `If-None-Match`). When nothing changed,
GitHub answers `304 Not Modified` with no body and the backend reuses what it already has.
Measured against the real API:

| | 304 response costs | Effect |
|---|---|---|
| **With `GITHUB_TOKEN`** | **0** requests | An idle refresh is free. Cost follows how often pipelines *change*, not how often you poll. |
| **Without a token** | 1 request (it still counts) | Only bandwidth is saved; the 60/hour budget is unchanged. |

In a test with 5 services over 6 refresh cycles, 35 requests were sent and 25 were 304s: the
rate limit was charged 10 instead of 35. So **use a token**: it is what makes frequent polling affordable.

Each service's run list and the jobs of its current run have one cached ETag, so memory is bounded
at two entries per service. An ETag is only reused for the identical request (same URL and headers),
and a changed run list always comes back as a normal 200, so a 304 can never hide a real change.

`/api/health` shows how it is going:

```json
"upstream": { "github": { "requests": 35, "notModified": 25,
  "rateLimit": { "limit": 5000, "remaining": 4793, "resetAt": "2026-12-05T14:33:46.000Z" } } }
```

## Endpoints

Implemented (details in [`docs/06-api-design.md`](../docs/06-api-design.md)):

- `GET /api/health` (status, last refresh, rate-limit pause, and GitHub request stats)
- `GET /api/services` (also returns the server's `timestamp` and `refreshIntervalMs`, so a client can tell how old each service's `lastUpdated` is and whether a refresh is overdue; add `?include=pipeline` to embed each service's pipeline: one request instead of one per service; every item also lists `dependsOn`)
- `GET /api/services/:id`
- `GET /api/services/:id/pipeline`

Not yet implemented: `GET /api/dependencies`, `POST /api/refresh`, the Jenkins
adapter, persistence (state lives in memory and is rebuilt on start).

## Layout

```
src/
├── server.js                    entry point: wiring, listen, graceful shutdown
├── app.js                       Express app factory (CORS, routes, error handling)
├── config.js                    environment -> config
├── errors.js                    HttpError, AdapterError, RateLimitError
├── routes/services.js           /api/services routes
├── services/
│   ├── serviceRegistry.js       load + validate data/services.json
│   ├── pipelineAggregator.js    in-memory status, refresh, stale/rate-limit handling
│   └── dataRefresh.js           scheduler
└── adapters/
    ├── adapterRegistry.js       dataSource -> adapter
    ├── githubAdapter.js         HTTP: runs + jobs, auth, rate limits, jobs cache
    └── githubMapping.js         pure: run/job -> status, stages, pipeline shape
tests/                           node:test, one file per module
```
