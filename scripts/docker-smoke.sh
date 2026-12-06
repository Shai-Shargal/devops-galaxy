#!/usr/bin/env bash
# Smoke test of the real Docker setup: builds the image with docker-compose.yml, starts it WITHOUT a token
# (the demo path), and checks what the README promises. Run it locally or in CI:
#
#   scripts/docker-smoke.sh
#
# It needs Docker, curl and awk, makes no call that depends on GitHub being reachable, and prints no environment
# (never use `docker compose config` here: it would print env_file contents, token included).
set -euo pipefail

cd "$(dirname "$0")/.."
export GALAXY_PORT="${GALAXY_PORT:-3000}"
unset GITHUB_TOKEN GITHUB_TOKEN_FILE DATA_SOURCE PUBLIC_API_URL   # a stray shell value must not change the test
BASE="http://127.0.0.1:${GALAXY_PORT}"
CONTAINER=devops-galaxy-galaxy-1
FAILED=0

dc() { docker compose -f docker-compose.yml -f scripts/docker-smoke.override.yml "$@"; }
ok() { echo "  ok    $1"; }
bad() { echo "  FAIL  $1"; FAILED=1; }
check() { local what=$1; shift; if "$@" >/dev/null 2>&1; then ok "$what"; else bad "$what"; fi; }

cleanup() {
  if [ "$FAILED" -ne 0 ]; then echo '--- container log'; dc logs --no-log-prefix 2>&1 | tail -30 || true; fi
  dc down --timeout 15 >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo '== build and start'
dc up -d --build >/dev/null

echo '== health'
status=starting
for _ in $(seq 1 40); do
  status=$(docker inspect "$CONTAINER" --format '{{.State.Health.Status}}' 2>/dev/null || echo missing)
  [ "$status" = healthy ] && break
  sleep 2
done
[ "$status" = healthy ] && ok "HEALTHCHECK reports healthy" || bad "HEALTHCHECK is '$status', not healthy"

echo '== what is served'
live=$(curl -s "$BASE/api/health/live" || true)
[ "$live" = '{"status":"alive"}' ] && ok "/api/health/live answers" || bad "/api/health/live gave '$live'"
check "/api/health is JSON and says no token is configured" \
  bash -c "curl -sf '$BASE/api/health' | grep -q '\"githubAuthenticated\":false'"
check "the page is served and loads /config.js before the app" \
  bash -c "curl -sf '$BASE/' | grep -q '<script src=\"/config.js\">'"
check "/config.js is served uncached" \
  bash -c "curl -sfi '$BASE/config.js' | grep -qi '^cache-control: no-store'"
check "/api/services answers" curl -sf "$BASE/api/services"
code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/does-not-exist" || true)
[ "$code" = 404 ] && ok "an unknown /api path is a 404, not the page" || bad "/api/does-not-exist gave $code"
check "responses carry nosniff" bash -c "curl -sfi '$BASE/' | grep -qi '^x-content-type-options: nosniff'"

echo '== the container is locked down and holds no secret'
uid=$(docker exec "$CONTAINER" id -u)
[ "$uid" != 0 ] && ok "runs as a non-root user (uid $uid)" || bad "runs as root"
check "the root filesystem is read-only (even where the user owns the directory)" \
  bash -c "! docker exec $CONTAINER touch /app/backend/src/x"
check "/tmp is writable" docker exec "$CONTAINER" touch /tmp/x
# CapBnd, the bounding set: CapEff is 0 for any non-root process, so it would pass without cap_drop
cap=$(docker exec "$CONTAINER" sh -c "grep CapBnd /proc/self/status | tr -d '[:space:]'")
[ "$cap" = CapBnd:0000000000000000 ] && ok "no Linux capabilities (bounding set empty)" || bad "capabilities left: $cap"
nnp=$(docker exec "$CONTAINER" sh -c "grep NoNewPrivs /proc/self/status | tr -d '[:space:]'")
[ "$nnp" = NoNewPrivs:1 ] && ok "no-new-privileges is on" || bad "$nnp"
check "the image environment has no GitHub token" \
  bash -c "! docker image inspect devops-galaxy:local --format '{{json .Config.Env}}' | grep -qi 'GITHUB_TOKEN'"
check "no .env file inside the image" \
  bash -c "[ -z \"\$(docker run --rm --entrypoint sh devops-galaxy:local -c 'find /app -name \".env*\"')\" ]"

echo '== graceful shutdown'
start=$(date +%s.%N)
dc stop >/dev/null
elapsed=$(awk -v a="$start" -v b="$(date +%s.%N)" 'BEGIN { printf "%.2f", b - a }')
exit_code=$(docker inspect "$CONTAINER" --format '{{.State.ExitCode}}')
[ "$exit_code" = 0 ] && ok "SIGTERM ends the server cleanly (exit 0)" || bad "exit code $exit_code after stop (137 = killed, 1 = forced exit)"
# The server forces an exit after 5 s; a clean stop takes a fraction of that.
awk -v e="$elapsed" 'BEGIN { exit !(e < 4) }' && ok "stopped in ${elapsed}s" || bad "stop took ${elapsed}s"

echo
[ "$FAILED" -eq 0 ] && echo 'Docker smoke test passed' || { echo 'Docker smoke test FAILED'; exit 1; }
