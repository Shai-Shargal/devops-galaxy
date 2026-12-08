# DevOps Galaxy

[![CI](https://github.com/Shai-Shargal/devops-galaxy/actions/workflows/ci.yml/badge.svg)](https://github.com/Shai-Shargal/devops-galaxy/actions/workflows/ci.yml)

An interactive dashboard that shows the CI/CD health of many software services at once: each service is a **planet** in a rotating spiral galaxy, coloured by its pipeline state, with arrows showing which services depend on which.

## Project vision

DevOps Galaxy is a **visualization and aggregation layer** over real DevOps environments. It does not replace CI/CD systems (GitHub Actions, Jenkins, GitLab, …); it reads their status and shows it in one place.

- 🟢 **green**: the latest pipeline run passed
- 🟠 **orange**: a run is in progress
- 🔴 **red**: the latest run failed
- ⚪ **unknown**: status could not be determined (never fetched, no runs, or the upstream call failed)
- **Arrows** point from a service to the services it depends on. An arrow into a red planet is itself red: whoever depends on a failing service is affected.

## Quick start

### One command, with Docker

```bash
docker compose up -d --build     # then open http://localhost:3000
docker compose down              # stop it
```

That builds one image (the React app plus the Express backend, which serves both) and starts it. **It needs no GitHub token**: without one the galaxy shows this repo and the other public sample services from `backend/data/services.json`, refreshing every 5 minutes (GitHub allows 60 unauthenticated requests/hour). Add `?api=mock` to the URL for the in-browser demo with editable fake data, or start with `DATA_SOURCE=mock docker compose up -d --build` to make that the default.

```bash
docker compose ps                          # STATUS shows (healthy) once /api/health/live answers
docker compose logs -f                     # one line per change, not per refresh
curl http://localhost:3000/api/health      # ok | starting | degraded | down, with the reasons
GALAXY_PORT=8080 docker compose up -d      # another host port (the container always listens on 3000)
```

**Your own services.** Edit `backend/data/services.json` (public repositories only: it is committed) or `backend/data/services.local.json` (git-ignored; set `SERVICES_FILE=data/services.json,data/services.local.json`), then `docker compose restart`. The folder is mounted read-only, so no rebuild is needed.

**A GitHub token** (private repositories, 30 s refresh, a limit that is 5 000/hour instead of 60). Two ways, both keep it out of the image and out of git:

1. *Env file* (simplest, and what `npm run dev` reads): put `GITHUB_TOKEN=…` in `backend/.env`. Compose loads it if the file exists. Anyone who can run `docker inspect` on the host can read an environment variable.
2. *Docker secret* (the token never appears in the environment or `docker inspect`):

   ```bash
   mkdir -p secrets && printf '%s' 'github_pat_…' > secrets/github_token && chmod 600 secrets/github_token
   docker compose -f docker-compose.yml -f docker-compose.secrets.yml up -d --build
   ```

   The backend reads the file named by `GITHUB_TOKEN_FILE` (which wins over `GITHUB_TOKEN`). The log says which one it used, never the value. On Linux the file must be readable by uid 1000, the user the container runs as.

> **Never run `docker compose config` to "check" your setup: it prints the resolved contents of `env_file`, token included.** Use `docker compose config --no-env-resolution` (or `-q` to only validate).

**What to know about the container**
- **Why the log warns about `HOST=0.0.0.0`.** Inside a container the server must listen on all interfaces, or the published port could not reach it. The warning is expected there. What matters is where the port is *published*: `docker-compose.yml` publishes it on `127.0.0.1` only, because the API has **no authentication** and serves CI status and commit messages (including those of private repositories). To share the dashboard, put a reverse proxy with authentication in front of it rather than changing `127.0.0.1` to `0.0.0.0`.
- **The healthcheck uses `/api/health/live`**, not `/ready`: it answers whenever the process does, so an outage at GitHub can never make Docker restart a healthy container. Whether the data is current is what `/api/health` is for.
- **Hardened by default:** runs as the non-root `node` user, read-only filesystem (only `/tmp` is writable), all Linux capabilities dropped, `no-new-privileges`, and PID 1 is `init` so `SIGTERM` reaches Node (a clean stop takes well under a second).
- **Stop time.** The server exits by itself 5 s after `SIGTERM` if a client will not let go, so compose allows 10 s. A bare `docker stop` or `docker run` uses *Docker's* default, which can be as short as 1 s (it was on the Docker Desktop this was verified on): add `-t 10` there.
- **The browser finds the API at runtime**, not at build time: the server answers `/config.js` from `PUBLIC_API_URL` (default: the same origin) and `DATA_SOURCE`, so one image runs anywhere. You only need `PUBLIC_API_URL` if the API lives on a different origin from the page.
- The animated star background is GalaxyJS loaded from `edwson.com` (not bundled), so the page needs internet for it.

### Demo mode (no backend needed)

```bash
cd frontend
npm install
npm run dev          # http://localhost:5173, in-memory mock data, editable
```

### Live mode (real GitHub Actions status)

```bash
# Terminal 1: backend (http://localhost:3000)
cd backend
npm install
npm run dev

# Terminal 2: frontend, reading from the backend
cd frontend
npm install
VITE_DATA_SOURCE=real npm run dev     # or open http://localhost:5173/?api=real
```

In live mode the galaxy is read-only (services are configured in `backend/data/services.json`), refreshes at the backend's own interval (30 s with a token; the browser follows whatever `REFRESH_INTERVAL` is set to, kept between 5 s and 5 min), and shows a notice if the backend becomes unreachable. Without `VITE_DATA_SOURCE` or `?api=`, `npm run dev` uses mock data and production builds use the backend.

**GitLab** projects can sit in the same galaxy: add services with `"dataSource": "gitlab"` and, for private projects, a `GITLAB_TOKEN`. **Jenkins** jobs too: `"dataSource": "jenkins"`, `JENKINS_URL` and usually `JENKINS_USER` with an API token; build / test / deploy stages need the Pipeline Stage View plugin (see [backend/README.md](backend/README.md)). Each system has its own rate-limit pause and token handling.

**Use a GitHub token for anything beyond a few services.** Without one GitHub allows 60 requests/hour, which is about 5 services at the default 5-minute refresh. Put `GITHUB_TOKEN=…` in `backend/.env` (read-only access is enough); the default refresh then becomes 30 s, and because requests are conditional (`ETag`), a refresh where nothing changed costs nothing against the limit. See [backend/README.md](backend/README.md) for every setting and for how to add your own services.

### Tests and checks

```bash
cd backend  && npm test                      # backend unit + HTTP tests, no network
cd frontend && npm run typecheck && npm test # TypeScript, then the frontend tests
cd frontend && npm run build
cd e2e      && npm ci && npx playwright install chromium && npx playwright test   # real browser, after the build above
```

The same steps run in CI ([.github/workflows/ci.yml](.github/workflows/ci.yml)); the frontend tests run on Node 22 and 24, the backend tests too. This repo is also the first service in `backend/data/services.json`, so the dashboard shows its own pipeline.

**What the tests prove, by layer.**
- *Backend and frontend unit tests* cover the logic, including tests that start the real server against a fake GitHub.
- *The contract* (`contract/*.golden.json`) is what the real backend answers for eight situations (green, red, running, queued too long, waiting, no runs, repository gone, went stale). A backend test checks the API still produces exactly that file, and a frontend test maps the same file, so the two sides cannot drift apart unnoticed. After an intended API change run `cd backend && npm run contract:update` and review the diff.
- *End-to-end tests* (`e2e/`, Playwright, Chromium only) load the built page from the real backend, which talks to an in-process fake GitHub. They check what a person sees (colours, badges, words, the one Tab stop, focus return, reduced motion, a backend that dies and comes back, a revoked token, the third-party star-field host being down). `e2e/` is a separate package with its own lockfile so Playwright never reaches the backend or the Docker image.

## How it works

```
Browser (React)  ──GET /api/services?include=pipeline──▶  Backend (Express)  ──HTTPS──▶  GitHub Actions API
 polls at the backend's interval                                        in-memory status cache
                                                           refreshed in the background
```

The browser never talks to GitHub. The backend refreshes status on its own schedule and keeps it in memory, so a page load is a cheap read and GitHub's rate limit does not depend on how many people look at the dashboard. If GitHub fails, the last good data keeps being served and is marked stale, and an operator can always tell a healthy system from a failing one: `/api/health` reports `ok`, `degraded` or `down` with the reasons (an expired token, a rate limit, a service that cannot be fetched, data nobody is refreshing), `/api/health/ready` answers `503` when it is down, and the log says what changed rather than repeating itself. The backend listens on `127.0.0.1` only unless you set `HOST`, because its API has no authentication (see [backend/README.md](backend/README.md)).

## Project structure

```
devops-galaxy/
├── .github/                        ci.yml (backend, frontend, Docker, end-to-end jobs), dependabot.yml
├── contract/                       golden API answers shared by a backend and a frontend test
├── e2e/                            Playwright end-to-end tests (own package)
├── Dockerfile, docker-compose*.yml one image (frontend + backend), compose files (+ the secrets variant)
├── backend/                        Node + Express API (plain JavaScript, ES modules)
│   ├── data/services.json          which services to track
│   ├── src/
│   │   ├── server.js               entry point: wires everything together
│   │   ├── app.js, routes/         HTTP layer
│   │   ├── services/               registry, in-memory aggregator, scheduler
│   │   └── adapters/               GitHub Actions integration (+ pure mapping logic)
│   └── tests/
├── frontend/                       React 18 + Vite + TypeScript
│   ├── index.html                  loads GalaxyJS, mounts src/main.jsx
│   └── src/
│       ├── components/             Galaxy, planets, dependency lines, detail panel, modals
│       ├── hooks/                  useServices (state + polling), useAnimation (frame loop)
│       ├── services/               data access: mock and real repositories, HTTP client, API mapper
│       ├── utils/                  spiral geometry, dependency edges, line geometry
│       └── config/, errors/, types/, data/
└── docs/                           design documents 01–09
```

## Current status

**Working**
- Galaxy visualization with planets on a rotating spiral, status colours, header counters
- Up to 50 services, laid out so no two planets ever crowd each other (the backend refuses more; the frontend shows the first 50 and says how many are hidden)
- The galaxy fits its window: it shrinks to fit phones and short landscape windows (nothing is cut off or drawn over the header) and is centred on the star background. On a small window planets keep their size, so many services sit closer together
- Running pipelines (orange planets) pulse, so "in progress" does not rely on colour alone; the pulse holds still on hover, selection and keyboard focus, and when reduced motion is requested
- A freshness indicator under the title ("Updated 12s ago") showing how old the data is, not just when the browser last asked. It is measured on the server's clock, so a wrong browser clock cannot skew it; it follows the oldest service, so one failing refresh shows up; and it turns amber with "overdue" once more than two refresh intervals have passed
- Works from the keyboard: Tab reaches the galaxy in ONE stop (the planet focused last), and the arrow keys move between planets in spiral order (Right/Down next, Left/Up previous, Home and End the first and last, PageUp and PageDown ten at a time; it stops at the ends instead of wrapping). Enter or Space opens a planet's panel (focus moves into it), Escape closes it and puts focus back on the planet. The focused planet shows a ring and its name, and the galaxy holds still while a planet has keyboard focus. Planet names also show on hover and selection (they were clipped and never visible before)
- Reduced motion (`prefers-reduced-motion: reduce`): the galaxy does not rotate, the star background is a still picture (redrawn after a resize), and nothing animates or transitions (no sliding panel or dialog, no fades, pulses or blinks; things just appear). Planets, hover, selection, keyboard navigation, dependency lines and data updates all work as usual. It follows the system setting live. The one limit: GalaxyJS reads the setting once when it loads, so a page opened with reduced motion keeps its stars still until reloaded, even if the setting is switched off
- A planet whose own data is overdue (its refreshes stopped keeping up: more than two intervals old, judged per service on the server's clock) is dimmed and desaturated, stops pulsing, and says "data overdue" in its accessible name, its tooltip and the detail panel. Hover, selection and keyboard focus restore it to full strength. The header indicator still reports the oldest service
- The Add Service dialog is a proper modal: it is announced as a dialog with a label, Escape closes it (not while a save is in flight), Tab and Shift+Tab wrap around inside it, and focus goes back to the button that opened it
- Dependency arrows between planets (highlighted for the selected service, red when the dependency is failing)
- Detail panel: pipeline stages with durations, last commit, dependencies in both directions
- Live GitHub Actions, GitLab CI and Jenkins status via the backend, with stale-data handling, rate-limit backoff, token-expiry handling, and an "unknown" state
- A planet says more than its colour, and never by colour alone (a small badge, plus the words in its accessible name, tooltip and detail panel): **loading** while the backend is warming up (the header says "Loading status…" and the counters show "–" instead of zeros), **no runs yet** (a hollow dot), **unreachable** (the upstream failed and there is nothing earlier to show), **out of date** (the last refresh failed, so this is the last known status), **waiting for approval**, **queued**, and **stuck** (an unfinished run older than `STUCK_AFTER_MINUTES`, 60 by default: "queued for 3 days"). The demo data shows a stale, a stuck and a no-runs service
- Operator health: `ok` / `degraded` / `down` with reasons, separate live and ready endpoints, one log line per change
- The browser polls at the backend's `refreshIntervalMs` (bounded to 5 s – 5 min; 30 s until the backend has said)
- Conditional requests to GitHub (`ETag`): with a token, a refresh where nothing changed costs nothing against the rate limit
- One-command Docker setup (`docker compose up -d --build`) with runtime configuration, a healthcheck, secrets support and a hardened container
- Demo mode with editable mock data
- Click empty space to clear the selection

**Not built yet** (measured against [docs/02-requirements.md](docs/02-requirements.md))
- Zoom/pan
- Authentication, a database, alerting and history (all deliberately out of scope for now)

## Documentation

The `docs/` folder holds the design documents, written before the code. They describe intent, and the code has diverged in places (for example GalaxyJS plus DOM planets instead of a canvas/SVG renderer), so treat them as the original plan, not a description of the current system. For current behaviour use the code and the backend README.

- [01-project-overview](docs/01-project-overview.md), [02-requirements](docs/02-requirements.md), [03-system-design](docs/03-system-design.md), [04-architecture](docs/04-architecture.md)
- [05-data-model](docs/05-data-model.md), [06-api-design](docs/06-api-design.md) (with notes on what the backend actually does), [07-ui-design](docs/07-ui-design.md), [08-svg-design](docs/08-svg-design.md), [09-prototype-plan](docs/09-prototype-plan.md)

## Technology

- **Frontend:** React 18, Vite, TypeScript, plain CSS, [GalaxyJS](https://edwson.com/GalaxyJS/) for the star background (loaded from its website, not bundled)
- **Backend:** Node 22+, Express 5, no database (state lives in memory)
- **Testing:** Node's built-in test runner on both sides
