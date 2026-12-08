# DevOps Galaxy Backend

Express API that aggregates CI/CD pipeline status for the services listed in
[`data/services.json`](data/services.json). It supports **GitHub Actions**, **GitLab CI** (see "GitLab")
and **Jenkins** (see "Jenkins").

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
| `HOST` | `127.0.0.1` | The interface to listen on. The default means only this machine can connect, because **the API has no authentication** and serves CI status and commit messages (including those of private repositories). Set `0.0.0.0` to accept other machines (for example inside a container), and then put it behind a reverse proxy or network rule you control; the server prints a warning when you do. |
| `GITHUB_TOKEN` | _unset_ | Optional for public repos, required for private ones. Read-only access is enough. |
| `GITHUB_TOKEN_FILE` | _unset_ | A file holding just the token (a Docker secret: `/run/secrets/github_token`). Wins over `GITHUB_TOKEN`, keeps the token out of the process environment (where `docker inspect` shows it), and stops the start if the file is missing, empty or holds more than the token. The log says which source was used, never the token. |
| `GITLAB_TOKEN`, `GITLAB_TOKEN_FILE` | _unset_ | Optional for public projects, required for private ones: a token with the `read_api` scope. The `_FILE` form works like GitHub's. |
| `GITLAB_API_URL` | `https://gitlab.com/api/v4` | For a self-hosted GitLab. Repository links follow it. User, password or query in the URL are refused. |
| `JENKINS_URL` | _unset_ | Your Jenkins, path prefix included (`https://example.com/jenkins`). Required when a service uses `"dataSource": "jenkins"`. User, password or query in the URL are refused. Use `https`: over plain `http` the token travels unencrypted. |
| `JENKINS_USER`, `JENKINS_TOKEN`, `JENKINS_TOKEN_FILE` | _unset_ | A user with read access and that user's **API token** (not the password). Set both or neither; one alone stops the start. The `_FILE` form works like GitHub's. |
| `REFRESH_INTERVAL` | `30000`; `300000` when GitHub services have no token | Milliseconds between refreshes. Unauthenticated GitHub allows only 60 requests/hour, hence the slower default. |
| `STUCK_AFTER_MINUTES` | `60` | A queued, waiting or running run older than this is reported as `stuck` (5 to 10080). One value for every service: a legitimately long pipeline needs a larger one. |
| `CORS_ORIGINS` | `http://localhost:5173` | Comma-separated browser origins allowed to call the API. |
| `SERVICES_FILE` | `data/services.json` | The service registry file, or several separated by commas (merged in order; see "Private repositories"). |
| `GITHUB_API_URL` | `https://api.github.com` | For GitHub Enterprise. |
| `STATIC_DIR` | _unset_ | Serve the built frontend (`frontend/dist`) from this directory, on the same port as the API: one process, one origin, no CORS. Unset (the default) means API only, which is what `npm run dev` wants. The Docker image sets it. The start fails if the directory has no `index.html`. |
| `PUBLIC_API_URL` | _empty_ | Where the **browser** finds the API, told to the page at load time (`GET /config.js`), so one built image runs anywhere with no rebuild. Empty means the page's own origin. A path (`/galaxy`, behind a reverse proxy prefix) or an `http(s)` URL; anything else stops the start. |
| `DATA_SOURCE` | _unset_ | `real` or `mock`: what the page opens with. `mock` is the in-browser demo (no GitHub). `?api=mock` or `?api=real` in the URL always wins. |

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

### GitLab

```json
{
  "id": "web",
  "name": "Web",
  "team": "Web Team",
  "dataSource": "gitlab",
  "dataSourceId": "my-group/platform/web",
  "branch": "main"
}
```

`dataSourceId` is the project path, subgroups included. There is no `workflow`: GitLab has one pipeline per
branch, and setting it is refused. How it is read:

- **Colour:** `success` green, `failed` red; `canceled` and `skipped` are passed over for an older pipeline; anything
  else is orange. `manual` is shown as waiting; `pending`, `created`, `scheduled` and the like as queued.
  Merge-request, child and on-demand scan pipelines are ignored.
- **Stages:** GitLab's own stage name is sorted into build / test / deploy, with the job name as a fallback; a stage
  that matches neither is not shown. A job that is allowed to fail does not fail its stage. A stage in which nothing
  has started yet is left out.
- **Cost:** two requests per service per refresh, one when the pipeline is finished and unchanged. On gitlab.com
  without a token, a `304` still counted against the limit (500 requests/minute when measured).
- **Limits:** only the first 100 jobs of a pipeline are read, so a larger one can miss jobs in its stages.
  Self-hosted instances and private projects have been exercised only against a fake.

### Jenkins

```json
{
  "id": "billing",
  "name": "Billing",
  "team": "Billing Team",
  "dataSource": "jenkins",
  "dataSourceId": "billing-team/billing",
  "branch": "main",
  "repository": "https://github.com/my-org/billing"
}
```

`dataSourceId` is the job's path, folders included (`folder/job`, which is `/job/folder/job/job/` on Jenkins). For a
multibranch project give the project's path; `branch` picks the branch job. There is no `workflow`. Jenkins does not say
where the code lives, so there is a repository link only if you set `repository`. How it is read:

- **Colour:** `SUCCESS` green; `FAILURE` and `UNSTABLE` (tests failed) red; a running or queued build orange;
  `ABORTED` and `NOT_BUILT` are passed over for an older build. A build paused on an `input` step shows as waiting.
  While a build runs, it is shown rather than the next one queued behind it.
- **Stages:** from the **Pipeline Stage View** plugin (`wfapi/describe`), sorted into build / test / deploy by name.
  Jenkins' own `Declarative: ...` stages and a plain checkout do not count as building. After a failure, a Declarative
  Pipeline reports every later stage as failed although none ran; those are shown as skipped (recognised by the same
  error and under 100 ms of run time).
- **Without that plugin, or for a freestyle job:** the planet shows the build's status and the panel says there are no
  stages. None is made up.
- **Cost:** two requests per service per refresh (three for multibranch), one less once a finished build's stages have
  been read. Jenkins sends no ETags, so every refresh is a full read.
- **Errors:** `401` means the credentials are rejected, so all of Jenkins pauses. `403` and `404` are about one job. An
  answer with no build list (for example `{}`) is an error, not "no runs".
- **Security:** every request URL is built from `JENKINS_URL`; links in Jenkins' answers are never followed. No email
  addresses are requested, and a name that looks like one is dropped.
- **Limits:** polling only (no webhooks); self-signed TLS certificates are not supported (Node can be told to trust
  your CA with `NODE_EXTRA_CA_CERTS`, not tried here); only the 20 newest builds are looked at; with shared libraries the
  commit shown can be the library's. Authentication, `input` steps, queued builds and self-hosted setups have been
  exercised only against a fake: the reading of public jobs was checked on a real server.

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

An unfinished run also says what it is doing and for how long, because orange alone cannot tell "working"
from "queued behind a dead runner" or "waiting for someone to approve it":

| Field on `pipeline` | Meaning |
|---------------------|---------|
| `runState` | `running`, `queued` (queued, requested, pending) or `waiting` (an approval or deployment gate); `completed` for a finished run |
| `activeForSeconds` | Only on an unfinished run: how long since it started, on the **server's** clock, worked out when the response is built |
| `stuck` | Only on an unfinished run: `activeForSeconds` is past `STUCK_AFTER_MINUTES`. Never `true` for **stale** data: the last refresh failed, so the run may have finished since |

Pull-request runs and runs from forks are ignored: a failing PR from an outside
contributor must not turn your service red.

Jobs are grouped into `build` / `test` / `deploy` stages by name (for example
`test (node 20)` is `test`). Stages with no matching job are omitted, and every
job is still listed under `jobs` so nothing is hidden.

## Behavior under failure

- A failed refresh never discards good data: the last pipeline keeps being served,
  marked `"stale": true` with the error message.
- **A pause and a rejected token belong to one CI system.** Each adapter has its own, so one system being limited
  or rejecting its token never stops, or is blamed on, another. The examples below are GitHub's; GitLab behaves the
  same, with its own `Retry-After` / `RateLimit-Reset` headers and `GITLAB_TOKEN`, and Jenkins with its credentials.
- **A system that hangs delays only itself.** Each CI system has its own pool of 5 requests at a time and its own
  refresh, so with GitHub, GitLab and Jenkins up to 15 requests can be out at once (at most 5 to each). While one
  system's refresh is still running (a request is given up after 10 s), the others keep being refreshed on
  schedule, and that system is not asked again until it is done. Services of the same system still queue behind
  each other.
- **Rate limit:** that system's refreshing pauses until GitHub's reset time (`Retry-After`, given as seconds or as
  an HTTP date, or `x-ratelimit-reset`; an unusable value means 60 s, and nothing is believed beyond
  2 hours). Every service the pause holds back says so in its `error`
  (`Refresh paused: GitHub rate limit reached. Refreshing resumes at ...`) instead of looking untouched.
  It resumes by itself.
- **Rejected token (401):** this is not one broken service, it is all of that system's, so it is handled as one
  condition. Its refreshing pauses and the token is tried again every 5 minutes rather than every cycle, it is
  reported in `/api/health` (`auth.rejected`), and it is logged once. It clears by itself the first time a
  request succeeds. A 404 or a plain 403 is about one repository, so it only affects that service.
- Completed runs never change, so their jobs are fetched once and reused.
- A service that has never been fetched successfully is listed with
  `status: "unknown"` and an `error`, rather than failing the whole list.
- Grey is not one thing, so an `unknown` service says why in `unknownReason`: `not_fetched` (nobody has asked
  yet), `no_runs` (the repository has no usable runs) or `error` (the upstream call failed; see `error`). A
  service with a status, even a stale one, has none.
- `warmingUp: true` on the list means the first refresh has not finished: some CI system has not been through all
  its services once (the same moment `/api/health` stops saying `starting`). A planet that is grey then is grey for
  lack of an answer, not because of one; systems that answer faster already show their status.
- Commit author **email addresses are not served**: the API is unauthenticated, so anything in a response
  is public. The author's name is.

## Is it healthy? (for operators)

A healthy system, a failing one and one serving old data must look different. Three endpoints, three questions:

| Endpoint | Question | Answers |
|---|---|---|
| `GET /api/health` | What is going on? | Always `200`; read `status` and `reasons` in the body |
| `GET /api/health/live` | Is the process up? (use this for a restart decision) | `200 {"status":"alive"}` and nothing else: an outage at GitHub must never get a healthy process restarted |
| `GET /api/health/ready` | Can it serve current data? | `200` when `ok` or `degraded`, **`503`** while `starting` or `down`, with the same body |

`status` is one of:

| Status | Meaning |
|---|---|
| `starting` | The first refresh has not finished (in every CI system). |
| `ok` | Every service has current data and nothing is paused. |
| `degraded` | Something is wrong (a service failing or showing old data, a rate-limit pause, one system's token rejected) but some data is current. |
| `down` | It cannot produce current data: no service has current data, or every CI system in use has its token rejected. |

A service shows **old data** when its last refresh failed, or when nobody has refreshed it for longer than
`2 x REFRESH_INTERVAL + 10 s` (the same rule the UI uses to dim a planet). That second case needs no error at
all, so a stopped refresh loop is noticed by its silence.

```json
{
  "status": "degraded",
  "reasons": ["1 of 3 services show old data (oldest 4m)."],
  "counts": { "total": 3, "fresh": 2, "stale": 1, "failing": 0, "pending": 0 },
  "oldestDataAgeMs": 240000,
  "lastRefreshAt": "2026-12-06T16:20:30.000Z",
  "lastSuccessAt": "2026-12-06T16:20:30.000Z",
  "rateLimitedUntil": null,
  "auth": { "rejected": false },
  "adapters": { "github": { "rateLimitedUntil": null, "auth": { "rejected": false } } },
  "githubAuthenticated": true
}
```

`githubAuthenticated` only says that a token is *configured*; `auth.rejected` says whether GitHub *accepts* it
(`auth` also carries `since`, `retryAt` and `message` when it is rejected). `failing` is a service with no data
at all; `stale` has data, but old.

`lastRefreshAt` moves when every CI system has finished a refresh since it last moved, so a slow system holds it
back even though the others are being refreshed; `lastSuccessAt` is the latest successful request to any of them.

`adapters` has the pause and token state of each CI system that has services. The top-level `rateLimitedUntil`
and `auth` sum them up: the latest time any pause ends, and the first rejected token (`auth.adapter` says whose).

**The log says what changed, not what persists.** One line per event, never one per cycle:

```
[aggregator] "payments" cannot be refreshed: GitHub API responded with 500     a service starts failing (or its reason changes)
[aggregator] "payments" recovered
[aggregator] GitHub API rate limit reached; pausing GitHub refreshes until 2026-12-06T17:00:00.000Z
[aggregator] GitHub rate limit window is over; refreshing has resumed
[aggregator] GitHub rejected the token (401). Check GITHUB_TOKEN: ...          error level, once per episode
[aggregator] GitHub token accepted again; refreshing has resumed
[health] ok -> degraded: 1 of 3 services show old data (oldest 30s).           the overall status changed
```

Expected upstream failures are `warn`; `error` is for a rejected token and for bugs (with a stack trace).
The token is never logged or served.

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

- `GET /api/health`, `GET /api/health/live`, `GET /api/health/ready` (see "Is it healthy?")
- `GET /api/services` (also returns `warmingUp`, the server's `timestamp` and `refreshIntervalMs`, so a client can tell how old each service's `lastUpdated` is and whether a refresh is overdue; add `?include=pipeline` to embed each service's pipeline: one request instead of one per service; every item also lists `dependsOn`)
- `GET /api/services/:id`
- `GET /api/services/:id/pipeline`

Not yet implemented: `GET /api/dependencies`, `POST /api/refresh`,
persistence (state lives in memory and is rebuilt on start).

## Layout

```
src/
├── server.js                    entry point: wiring, listen, graceful shutdown
├── app.js                       Express app factory (CORS, routes, error handling)
├── config.js                    environment -> config
├── errors.js                    HttpError, AdapterError, AuthError, RateLimitError
├── routes/services.js           /api/services routes
├── services/
│   ├── serviceRegistry.js       load + validate data/services.json
│   ├── pipelineAggregator.js    in-memory status, refresh, stale/rate-limit/token handling, change logs
│   ├── healthSummary.js         pure: ok / degraded / down and why
│   └── dataRefresh.js           scheduler
└── adapters/
    ├── adapterRegistry.js       dataSource -> adapter
    ├── conditionalGet.js        shared: ETag requests, timeout, request counters
    ├── stages.js                shared, pure: the build / test / deploy stages
    ├── githubAdapter.js         HTTP: runs + jobs, auth, rate limits, jobs cache
    ├── githubRateLimit.js       pure: when may we ask again (Retry-After seconds or date, reset epoch)
    ├── githubMapping.js         pure: run/job -> status, stages, pipeline shape, services.json rules
    ├── gitlabAdapter.js         HTTP: pipelines + jobs, auth, rate limits, jobs cache
    ├── gitlabMapping.js         pure: the same for GitLab
    ├── jenkinsAdapter.js        HTTP: job, queue, stage view, auth, stages cache
    └── jenkinsMapping.js        pure: the same for Jenkins
tests/                           node:test, one file per module
```
