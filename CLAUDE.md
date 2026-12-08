# DevOps Galaxy: working notes

A dashboard that shows CI/CD health as planets in a rotating spiral galaxy: **React + Vite + TypeScript**
frontend, **Node + Express (plain JS, ES modules)** backend that reads GitHub Actions, GitLab CI and Jenkins. No database: the
backend keeps status in memory. `README.md` and `backend/README.md` describe the product; **`docs/` are the
original design intent and have drifted** (e.g. canvas/SVG vs GalaxyJS + DOM), so trust the code and the READMEs.

## Commands

```bash
# backend (http://localhost:3000)
cd backend && npm run dev          # restarts on change; loads backend/.env
cd backend && npm test             # ~4 s; includes tests that spawn the real server against a fake GitHub

# frontend (http://localhost:5173)
cd frontend && npm run dev                              # mock data
cd frontend && VITE_DATA_SOURCE=real npm run dev        # real backend (or open ?api=real)
cd frontend && npm run typecheck && npm test && npm run build

# contract (golden API answers) and end-to-end
cd backend && npm run contract:update    # after an INTENDED API change: regenerates contract/*.golden.json; review the diff
cd frontend && npm run build && cd ../e2e && npm ci && npx playwright test   # needs frontend/dist; ~50 s for 20 tests
```

- `?api=mock` / `?api=real` in the URL overrides `VITE_DATA_SOURCE`; dev defaults to mock, production to real.
- **Docker:** `docker compose up -d --build` (http://localhost:3000), `docker compose down`. Secrets variant:
  `docker compose -f docker-compose.yml -f docker-compose.secrets.yml up -d --build` with `secrets/github_token`.
  **Never run `docker compose config` without `--no-env-resolution`: it prints `env_file` contents, i.e. the token**
  (it happened once; the token had to be rotated). `scripts/docker-smoke.sh` is the whole Docker check (also CI job
  `Test Docker image`): builds, no token (it ignores `backend/.env` via `scripts/docker-smoke.override.yml`), then healthy,
  page and `/config.js`, non-root, read-only, `CapBnd` empty, `NoNewPrivs`, no token in the image, `stop` exit 0 under 4 s.
  Mutation-tested: each of those fails when its protection is removed. Two checks first passed vacuously (`touch /app/x`
  fails for a non-root user anyway; `CapEff` is 0 for any non-root process): test the thing the protection changes.
  The image was also scanned for the token by hand (a canary as positive control).
- **CI** (`.github/workflows/ci.yml`): backend tests and frontend typecheck + tests + build on Node **22 and 24**.
  The local Node may be newer, and **Node 22 has caught what a newer Node hid** (an unref'd `AbortSignal.timeout`
  timer). Before pushing, run both suites on both versions without installing anything:
  `npx -y node@22 -e "console.log(process.execPath)"` prints a binary; run `<that> --test` in `backend/` and
  `<that> --test "src/**/*.test.ts"` in `frontend/`. Node 22 prints TAP (`# pass 263`), Node 24 the spec reporter
  (`ℹ pass 263`): grep for both, or an empty result looks like success.
- After every push, watch CI: `gh run list --workflow ci.yml --limit 1`, then `gh run view <id> --json jobs`.

## How we work (the user's preferences, learned the hard way)

- **Ask before committing or pushing.** The user says "commit and push it" when ready; one commit per feature,
  conventional style (`feat:`, `fix:`, `ci:`, `test:`), a body explaining *why* with the measured numbers, and
  the `Co-Authored-By` trailer the harness asks for.
- **Tests first, then the code, then watch the new tests fail for the right reason.** Then **mutation-test** the
  guards: break each protected behaviour on purpose and confirm the suite fails. Twice a "guard" test passed
  while testing nothing (frozen fixtures that the adapter never touched; a one-element array that `reverse()` cannot
  mutate). A test that cannot fail is not a test.
- **Measure before and after**, and verify in a real browser, not just with unit tests. Several real bugs were
  found only that way (labels clipped by CSS containment; a panel covering the header; focus lost on Edit).
- **Report faithfully:** say what was not verified, and correct yourself when a first reading was wrong.
- Never print the GitHub token. See "Secrets".

## Architecture in one screen

```
Browser ── GET /api/services?include=pipeline ──▶ Express ── conditional GETs (ETag) ──▶ GitHub, GitLab, Jenkins
 polls at refreshIntervalMs (30s fallback)                    in-memory status, refreshed in the background
```

- **Adapters** (`backend/src/adapters`): GitHub, GitLab and Jenkins, each an HTTP adapter plus a pure mapping module; all use
  `conditionalGet.js` and `stages.js`. An adapter has `id`, `label`, `fetchPipeline(service)` (the SAME pipeline shape,
  or null), `stats()`, and throws `AuthError` / `RateLimitError` / `AdapterError`. Its `services.json` rules live in its
  mapping module (`githubServiceRules`, `gitlabServiceRules`, `jenkinsServiceRules`). GitLab is registered only when a
  service or a token asks, Jenkins only when a service does.
- **Backend** (`backend/src`): `server.js` wires everything; `services/serviceRegistry.js` validates the service
  list; `services/pipelineAggregator.js` owns status (stale-on-failure, rate-limit pause); `adapters/githubAdapter.js`
  does HTTP; `adapters/githubMapping.js` is pure (status rules, stage grouping). A request **never** triggers a
  GitHub call; it reads the cache.
- **Frontend** (`frontend/src`): UI -> `hooks/useServices` -> `services/serviceRepository` (mock or real, chosen in
  `services/index.ts`) -> `services/apiMapper` (validates the API response). Components never fetch directly.
- **Pure, import-free modules are tested directly by Node** (no Vitest, no jsdom): `utils/spiralLayout.ts`,
  `planetState.ts`, `pollInterval.ts`, `freshness.ts`, `keyboard.ts`, `roving.ts`, `edgeGeometry.ts`, `dependencyEdges.ts`, and `services/apiMapper.ts`. To keep
  them runnable that way: only `import type` plus **explicit `.ts` extensions** for runtime imports; everything else
  in the app uses extensionless imports and the aliases in `vite.config.ts` / `tsconfig.json`. Put new logic in a
  pure module like these so it can be unit-tested; there are no component tests.
- **Runtime config, not build-time:** the server answers `/config.js` (`window.__GALAXY_CONFIG__ = {apiUrl, dataSource?}`)
  from `PUBLIC_API_URL` and `DATA_SOURCE`; `index.html` loads it before the app, and `frontend/public/config.js` is the
  `{}` default for dev. Resolvers live in `utils/runtimeConfig.ts` (pure, tested). API URL: runtime value (even `''`) >
  `VITE_API_URL` > dev `http://localhost:3000` / prod same origin. Data source: `?api=` > runtime > `VITE_DATA_SOURCE` >
  dev mock / prod real. `STATIC_DIR` (set in the image) makes Express serve the built frontend
  (`backend/src/staticFrontend.js`): hashed `/assets` immutable, `index.html` and `/config.js` never cached, `/api/*`
  never falls through to a file, dotfiles ignored.
- **TypeScript 7 does not load `@types/*` implicitly:** test files need `/// <reference types="node" />`.

## Code structure and maintainability

- **One responsibility per module, judged by cohesion, not line count.** A file is a problem when unrelated reasons
  make you change it, or you must read all of it to change one part. A long cohesive file is fine; so is not splitting
  one into tiny files that only make sense together. Give each module a small, clear interface.
- **Keep the layers apart:** adapters (HTTP), mappings (pure: upstream data to our model, plus that system's
  services.json rules), aggregation (state, scheduling, health), configuration (env parsing), routes (response
  shape), presentation (React renders; decisions live in pure utils). New logic goes in the layer that owns it.
- **Before adding significant behaviour to an already complex file,** say whether it should be split first, and propose
  that as its own step.
- **No abstraction for a single or hypothetical use.** Share code when the copies must change together, not because they
  look alike: each CI system's error and status rules differ on purpose. Delete unused code.
- **A rule duplicated between backend and frontend needs a test that fails when the copies differ** (like MAX_SERVICES).
- **Refactors change structure only:** a separate commit from behaviour changes, existing tests pass without weakened
  assertions, golden files unchanged. If nothing tests the behaviour being moved, add that test first.

## Rules that are easy to break

- **The animation loop writes the DOM directly** (`hooks/useAnimation.ts`: planet `transform`, dependency-line
  endpoints). Do not move per-frame work into React state; that is what caused the old "shaking" bug.
- **Planet positions are slots, not wrapped angles.** `SPIRAL_CONFIG.MAX_THETA` is *derived* from
  `INITIAL_THETA + LIST_THETA_STEP * MAX_SERVICES`. Never reintroduce `% MAX_THETA` (service 46 landed on 1).
  The layout test asserts no two planets are closer than 24px for every count up to the cap.
- **`MAX_SERVICES` (50) exists twice** (`backend/src/services/serviceRegistry.js` and
  `frontend/src/config/spiral.config.ts`); a backend test fails if they differ. Raising it means re-verifying the layout.
- **`.service-planet` uses `contain: layout`, not `paint`:** paint containment clips the name label.
- **Planets are ONE Tab stop** (roving tabindex, `utils/roving.ts`): only the last-focused planet has `tabIndex=0`, the
  rest `-1`, and the arrow keys move by LIST order (the order along the spiral). Deliberately not "nearest planet in that
  direction": that can leave a planet no arrow reaches, which with one Tab stop would be an accessibility hole. Keys
  pressed in the detail panel are not ours (a planet's `data-service-id` is how a key is traced to a planet).
- **Modal focus return:** `useModalDialog` reads the opener in the very render that opens the dialog. An effect is too
  late: React has already applied the dialog's `autoFocus`, so `document.activeElement` is its own first field, which is
  gone when it closes.
- **Reduced motion has two halves.** (1) CSS: ONE rule at the end of `index.css` (`*, *::before, *::after` with
  `animation: none !important; transition: none !important`, inside the media query) switches off every animation and
  transition, so a new one needs nothing extra. `src/reducedMotionCss.test.ts` guards it by reading the CSS; keep its
  expected animation names and per-file transition counts in step when you add one. (2) JS (`utils/motion.ts`):
  `rotationStep()` is 0 under `prefers-reduced-motion`, and the loop still places planets and lines every frame, so
  resize, data and interaction keep working. **GalaxyJS reads the setting once, when its script loads**
  (`Galaxy.prefersReducedMotion`, never re-read) and a resize erases its one start-up frame, so the stars are frozen with
  `resume()` then `pause()` two frames later (`showStill` in `Galaxy.tsx`) and redrawn on resize. Limit: a page opened with
  reduced motion keeps its stars still until reloaded, even if the setting is switched off.
- **Testing reduced motion:** the built-in browser pane cannot emulate the media query. Use the Playwright MCP
  (`browser_emulate_media`); its page can reset to `about:blank` between calls, so re-emulate, then navigate, then measure
  at once (`document.getAnimations()`, computed `transitionDuration`, planet transforms over time, canvas pixels). It leaves
  a `.playwright-mcp/` folder in the repo: delete it.
- **`.main { position: relative }` is load-bearing:** the planet layer and the detail panel are absolutely
  positioned inside it. Without it they fill the whole page, planets sit off-centre and cover the header.
- The planet layer is `pointer-events: none`, so click-away deselect uses a document listener with
  `event.composedPath()` (React removes buttons mid-click, which makes `event.target.closest()` unreliable).
- **Never trust a number you compute from the browser clock.** Data age is measured on the *server's* clock
  (`timestamp - lastUpdated`); see `utils/freshness.ts`.
- GitHub **ETags depend on request headers**; the adapter builds identical headers every time. A 304 costs nothing
  against the rate limit **only with a token**; unauthenticated it still counts.
- **Failures must be visible, and quiet when nothing changed.** An operator has to be able to tell healthy from
  failing, degraded or stale from `/api/health` and the log alone (`healthSummary.js`: `starting` / `ok` / `degraded` /
  `down`, with reasons). Log **changes, not cycles**: a service failing (and a change of reason), recovering, a pause
  starting and ending, the token rejected and accepted again, the overall status changing. Expected upstream failures
  are `warn`; `error` is only a rejected token and real bugs (with a stack). A test counts the lines over many cycles.
- **One pause, one reason, PER ADAPTER** (`pipelineAggregator.js`): `pauses` and `authFailures` are maps keyed by
  `service.dataSource`, each pause `{ until, reason: 'rate_limit' | 'auth', cause }`. Never add process-wide pause state:
  one system's limit or rejected token must not stop, or be blamed on, another. Messages take `adapter.label` (else
  the id), never a literal "GitHub". `/api/health` has `adapters.<id>` plus the old top-level `rateLimitedUntil` (the
  latest) and `auth` (first rejected, with `adapter`) as rollups; `down` needs no fresh service or EVERY system in use
  rejected. A cycle where everything is held does not move `lastRefreshAt`.
  A 401 is `AuthError`, a condition of the whole system it came from (all its services, retried every 5 minutes, cleared
  by that system's first success); a 404 or
  plain 403 is about one repository and must stay a plain `AdapterError`. Every service a pause holds back records
  *why* in its `error`, so nothing looks untouched. An adapter's resume time is never trusted (`githubRateLimit.js` and
  `usableResumeTime`): a bad value used to be an Invalid Date that threw inside the `catch`.
- **Scheduling is PER ADAPTER too** (`pipelineAggregator.js`): `refreshAll` keeps one pool (5) and one in-flight promise
  per `service.dataSource`. Never put a process-wide queue or promise back: measured, 20 hung Jenkins jobs listed first
  meant GitHub was first asked after 40 s and next after 100 s (30 s interval, 10 s timeout); per system it is asked at
  0, 30, 60, 90, 120 s. Per-system pools alone are not enough, the shared promise held the next cycle too. `lastRefreshAt` (and so
  `warmingUp` / `starting`) moves only when EVERY system has finished since it last moved; `lastSuccessAt` takes the
  newest attempt, as a slow request can succeed after a later one. The `[health]` line is checked whenever any system
  finishes. Guarded by `tests/refreshIsolation.test.js` (real HTTP).
- **Health thresholds mirror the UI.** `healthSummary.js` calls data stale when age > 2 x interval + 10 s, the same
  rule as `frontend/src/utils/freshness.ts`; change one, change the other. `server.js` must pass `refreshIntervalMs` to
  the aggregator (a test reads the source: no running process can show it).
- **`/api/health` is 200 even when `down`**; `/live` is the restart check and touches nothing else (an outage at GitHub
  must never get a healthy process restarted); `/ready` is 503 while `starting` or `down`.
- **The container** (`Dockerfile`, `docker-compose.yml`): non-root `node`, read-only fs + `/tmp` tmpfs, `cap_drop: ALL`,
  `no-new-privileges`, `init: true`, exec-form `CMD` (so `SIGTERM` reaches Node), port published on `127.0.0.1` only.
  `HOST=0.0.0.0` is required inside a container and the warning is expected; keep it. The HEALTHCHECK hits
  `/api/health/live`, never `/ready` (a GitHub outage must not restart a healthy container). Docker Desktop's
  default stop timeout was **1 s** here (a bare `docker stop` SIGKILLs a stuck server before its own 5 s forced exit;
  compose sets `stop_grace_period: 10s`; verified with `docker stop -t 10`: exit 1 at 5.25 s).
- **`GITHUB_TOKEN_FILE` wins over `GITHUB_TOKEN`** (Docker secrets). Errors name the setting and path, never content; the
  log says only the source. On Linux the mounted file must be readable by uid 1000 (not verified there; on Docker
  Desktop for Mac it works with mode 600).
- **A planet says more than its colour** (`utils/planetState.ts`, pure): ONE function decides the `kind`
  (`warming`, `no_runs`, `unreachable`, `stale`, `stuck`, `waiting`, `queued`, `unknown`, `normal`) and its words, and the
  planet's aria-label and tooltip and the detail panel all read it, so they cannot disagree. Never colour alone: a badge
  AND words. Precedence: nothing known (warming / reason) > stale > stuck > waiting > queued. `overdue` is a separate,
  older signal (dimming) and is not a kind. New states need no new animation (dashed or hollow shapes), so the reduced
  motion rule stays untouched.
- **`stuck` is worked out when the response is built**, on the server's clock (`services/stuckRuns.js`), because a run keeps
  getting older after it was fetched. It never mutates the cached pipeline (shared by every request) and is never
  `true` for stale data (the run may have finished since). `STUCK_AFTER_MINUTES` (default 60, 5 to 10080) is global.
- **Warming up is not unknown:** the list carries `warmingUp` (true until the first refresh finishes, same moment health
  stops saying `starting`) and `unknownReason` (`not_fetched` / `no_runs` / `error`). While warming up the browser polls
  every 2 s (`WARMING_POLL_MS`), not every refresh interval: measured, without that "Loading status…" was still up
  51 s after load although the data existed after 5 s (it would be up to 5 min without a token).
- Every value the frontend maps from the API (`stale`, `unknownReason`, `runState`, `activeForSeconds`, `stuck`,
  `warmingUp`) is accepted only when exactly right and dropped otherwise (`apiMapper.ts`): a bad value must never make a
  planet claim "stuck" or "unreachable".
- **Nothing private in responses.** The API has no authentication, so no commit author email is served (name only), and
  `HOST` defaults to `127.0.0.1`. Binding wider is a decision (`HOST=0.0.0.0`) and the server warns when you do.

## Secrets and config

- `backend/.env` (git-ignored, mode 600) holds `GITHUB_TOKEN` (fine-grained, **Actions: read-only**) and
  `SERVICES_FILE`. **Never print, echo or log it and never prefix it `VITE_`** (that ships it to the browser).
  To check it, read the *length* or *names* only. Other variables: see `backend/.env.example`, `frontend/.env.example`.
- `backend/data/services.json` is **committed and the repo is public**, so list only public repos there. Private
  ones go in `backend/data/services.local.json` (git-ignored); load both with
  `SERVICES_FILE=data/services.json,data/services.local.json` in `backend/.env`.

## The sample repos (so the dashboard has real pipelines to show)

| Repo | Local clone | What it is |
|---|---|---|
| `Shai-Shargal/galaxy-demo` (public) | `~/galaxy-demo` | `payment-service`, `api-service`, `frontend-service`, each with Build / Test / Deploy (simulated) |
| `Shai-Shargal/galaxy-demo-private` (private) | `~/galaxy-demo-private` | `reports-service`; exercises the token's private-repo path |

Every workflow takes a `scenario` input, so you can turn a planet green, red or orange on demand:
`gh workflow run payment-service.yml -f scenario=fail` (or `slow` for ~90s orange, `pass` to restore). **Always
restore to `pass` afterwards.** Job names ("Build ...", "Test ...", "Deploy ...") matter: the backend groups jobs into
stages by those words.

## Verifying in the browser pane (Claude_Browser tools)

- **The pane does not run animation frames, CSS transitions or `requestAnimationFrame` until something forces a
  repaint** (a screenshot does). A reading taken straight after JS-driven changes can be stale or nonsense
  (planets all at the origin, opacity stuck at 0, lines still hidden). **Take a screenshot, then measure.** If a
  result looks impossible, suspect this first.
- Screenshot coordinates are in an 800x600 frame; scale by `800 / innerWidth` for page pixels. `zoom` does not magnify.
- To drive scenarios without a real outage: patch `window.fetch` for `/api/services`, then
  `document.dispatchEvent(new Event('visibilitychange'))` forces an immediate poll.
- `resize_window` emulates phones; **reset it with `preset: "desktop"` when done.** Stop dev servers when done.
- The tab's console keeps old `ERR_CONNECTION_REFUSED` lines from earlier restarts; check whether the *count* moves.

## Shell gotchas (zsh)

- Never use `path` as a variable name in a loop (it is tied to `$PATH` and breaks every command).
- Quote any argument containing `?` or `*` (an unquoted `--include=*.js` silently matched nothing and gave a false "none found").
- `${PIPESTATUS[0]}` does not survive this harness; capture `$?` directly.
- `.env` has no trailing newline: append with a leading `\n`.
- macOS: `sed -i` needs a suffix argument (`sed -i ''`), and there is no `timeout` command: use `node --test --test-timeout=...`.
  Edit files with an asserted Python replace instead.
- Tests that start servers: `closeAllConnections()` before `close()`, or open keep-alive sockets and hung requests make
  the suite wait forever. Spawn the real server (`tests/serverProcess.test.js`) with a minimal env and never `--env-file`,
  so the real `.env` and token cannot reach it.

## Proof: contract tests and end-to-end (`contract/`, `e2e/`)

- **One golden file, two tests.** `contract/services.golden.json` (and `.warming.`) is produced by the REAL path (fake GitHub
  `fetch` -> adapter -> aggregator -> Express, fixed clock) in `backend/tests/contract.test.js`; `frontend/src/services/contract.test.ts`
  maps the same file. A change to the API shape fails one or both. Never hand-edit the golden files: `npm run contract:update`,
  then read the diff. A test asserts no email appears in them (`authorEmail` is gone from the frontend types too).
- **R9:** the jobs cache in `githubAdapter.js` is keyed `${run.id}:${run.run_attempt ?? 1}`. "Re-run all jobs" keeps the run id
  and raises `run_attempt`; keyed by id alone, the old jobs were shown for a re-run. The `etag` and `rerun` modes of the fake GitHub in
  `failureScenarios.test.js` cover 304 (with a token it costs nothing) and re-runs over real HTTP.
- **`e2e/` is its own package** (own lockfile, `@playwright/test` pinned exactly: the version decides the Chromium revision).
  Each test gets a fresh in-process fake GitHub and a fresh backend child process (minimal env, `REFRESH_INTERVAL=1000`,
  `STATIC_DIR=frontend/dist`; `support/fixtures.ts`), and `https://edwson.com/**` is aborted so the GalaxyJS host is never contacted.
  Set the situations with `initialModes` (a fixture option) so they are in place BEFORE the backend's first refresh; setting them
  afterwards races it. `pollNow(page)` forces an immediate browser poll (the browser's poll floor is 5 s).
- **Not covered by e2e:** a token that is accepted again after a revoke (the backend retries a rejected token every 5 minutes,
  not configurable, so the test would take that long). It is covered by backend tests with a fake clock.
- **A test that cannot fail is not a test:** each e2e scenario was proven by breaking the feature it guards (roving tabindex,
  focus return, the reduced-motion rule, the badge, the warming-up quick poll) and watching it fail.
- A mutant that survives may be a bad mutant: `animation: initial` is `none`, and `Services.css` has its own (redundant)
  reduced-motion rule for the planet glow, so removing only the `index.css` rule changed nothing until the test also
  checked the detail panel's slide-in (`animationName`). Check that a mutation changes behaviour before trusting it.
- Playwright leaves `e2e/test-results/` and `e2e/playwright-report/` (git-ignored). Delete a stray `.playwright-mcp/` too.
- **CI:** job `Test end-to-end` (browser download cached by the e2e lockfile hash; the report is uploaded only on failure).
  The frontend suite runs on Node 22 and 24. Dependabot (`.github/dependabot.yml`) opens weekly grouped updates for npm
  (backend, frontend, e2e), GitHub Actions and Docker; Actions stay pinned to commit SHAs, so review those PRs, don't just merge.

## GitLab (checked against the real gitlab.com API without a token)

- Token goes as `Authorization: Bearer`, NOT `PRIVATE-TOKEN`: fetch drops `Authorization` on a cross-origin redirect
  but would forward a custom header.
- Retrying a job keeps the pipeline id (like GitHub's re-run): the jobs cache is keyed `id:updated_at`.
  It also keeps `created_at`, so "active since" comes from the running/pending jobs' `created_at` (else a retried old
  pipeline claims "stuck").
- `created` jobs have not started; a stage made only of them is left out. Found with real data, not by the fake.
- `GITLAB_API_URL` and `GITLAB_TOKEN` / `_FILE` mirror GitHub's. Default refresh is 30 s unless GitHub services have no token.
- Not verified: a private project with a real token, a self-hosted instance, pipelines over 100 jobs (only the first
  page is read). A manual job's planet says "waiting for approval".

## Jenkins (public data checked on a real server; no credentials ever used against one)

- `ci.jenkins.io` is useless for shapes: anonymous `*/api/json` answers **200 `{}`** (even for a job that does not
  exist) and `wfapi` 403. So an answer without `builds` or `jobs` is an error, never "no runs". Shapes were checked
  anonymously on `ci-builds.apache.org`.
- A Jenkins behind Tomcat answers **400 to raw `[ ] { }`** in the query, and `fetch` does not encode them: pass `tree`
  through `URLSearchParams`.
- A branch `a/b` is the job `a%2Fb`, so its URL carries `%252F`.
- After a failure, a **Declarative Pipeline reports every later stage FAILED** (same error, ~5 ms) though none ran;
  shown as skipped. `Declarative: ...` stages and a plain checkout are not "build". Both found with real data, not the fake.
- **Never request a URL Jenkins sends** (`build.url`): the Basic credentials would go with it. Build every URL from
  `JENKINS_URL`.
- 401 is `AuthError`; **403 is not** (it can be one job the user may not read).
- No stage view (freestyle, no plugin: 404) means `stages: {}` and a sentence in the panel (`utils/detailRows.ts`, only
  for `jenkins`), never an invented stage.
- Not verified on a real server: authentication, `input` steps, queued builds, a self-hosted instance with a path
  prefix, self-signed TLS (unsupported).

## Known gaps / next steps

- On small windows planets keep their size, so many services sit closer together (50 on a phone: ~19px apart).
- `STUCK_AFTER_MINUTES` is one global value (no per-service override). Real GitHub `waiting` / `queued` values were only
  checked against documented payload shapes and a fake, not against a real repository (the sample repos have no
  approval gate).
- The header's "N unknown" counts `no_runs` and `unreachable` planets together.
- No startup probe of the token: the first refresh, a second after start, reports a rejected token (error log, `down`).
- The Docker CI job (`Test Docker image`) runs on GitHub (Linux) and passes; what is still unverified on Linux is the Docker-secrets token file being readable by uid 1000.
- GalaxyJS loads from `edwson.com` in a synchronous `<script>` in `<head>` (not pinned or bundled); a slow host delays first paint.
- An answer with neither `Content-Length` nor chunked encoding that is cut off early cannot be told from invalid JSON
  (a `SyntaxError`, measured on Node 22, 24, 25): logged as a bug for GitHub and GitLab, "not JSON" for Jenkins. Other
  breaks while a body arrives (stall, drop, reset) are ordinary upstream failures (`conditionalGet.js`).
- `/api/dependencies` and `/api/refresh` from the design docs are not built.
- The 3MB `Trace-*.json.gz` is still in git history (untracked and ignored now).
