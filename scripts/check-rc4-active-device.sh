#!/usr/bin/env bash
set -euo pipefail
cd "$HOME/karma-rc2-repair"
test "$(git branch --show-current)" = integration/v3.2-rc4
test -f src/lib/offline/syncRecovery.ts

export JITI_NATIVE_MODULES='["@prisma/client","@prisma/adapter-pg","@prisma/client-runtime-utils"]'
export JITI_REBUILD_FS_CACHE=true

echo '=== Generate client from additive lease schema (no database connection) ==='
DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:1/karma_test DIRECT_URL=postgresql://postgres:postgres@127.0.0.1:1/karma_test ./node_modules/.bin/prisma generate --no-hints

echo '=== Focused and full unit verification ==='
node --test tests/sync-recovery.test.mjs tests/sync-diagnostics.test.mjs
./node_modules/.bin/tsc --noEmit
npm run lint
LOG=$(mktemp /tmp/karma-rc4-unit-XXXXXX.log)
if ! npm test > "$LOG" 2>&1; then tail -n 100 "$LOG"; exit 1; fi
tail -n 10 "$LOG"
git diff --check -- . ":(exclude)prisma/generated/**"

echo '=== Compile mobile test bundle ==='
: "${KARMA_API_ORIGIN:?Set the Karma HTTPS origin}"
npm run mobile:build

CID=''
SERVER_PID=''
SERVER_LOG=$(mktemp /tmp/karma-rc4-next-XXXXXX.log)
cleanup() {
  if [[ -n "$SERVER_PID" ]]; then kill -- "-$SERVER_PID" 2>/dev/null || true; fi
  if [[ -n "$CID" ]]; then docker rm -f "$CID" >/dev/null 2>&1 || true; fi
}
trap cleanup EXIT

echo '=== Start disposable loopback database ==='
CID=$(docker run --rm -d -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=karma_test -p 127.0.0.1::5432 postgres:16)
for i in {1..60}; do
  if docker exec "$CID" pg_isready -h 127.0.0.1 -U postgres -d karma_test >/dev/null 2>&1; then break; fi
  sleep 1
done
docker exec "$CID" pg_isready -h 127.0.0.1 -U postgres -d karma_test
DB_PORT=$(docker port "$CID" 5432/tcp | awk -F: 'NR==1 {print $NF}')
export DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:${DB_PORT}/karma_test"
export DIRECT_URL="$DATABASE_URL" KARMA_TEST_DATABASE_URL="$DATABASE_URL"

echo '=== Configure disposable database TLS ==='
docker exec --user postgres "$CID" sh -ec '
  openssl req -new -x509 -nodes -days 1 -subj /CN=localhost \
    -addext "subjectAltName=DNS:localhost,IP:127.0.0.1" \
    -keyout "$PGDATA/server.key" -out "$PGDATA/server.crt" >/dev/null 2>&1
  chmod 600 "$PGDATA/server.key"
  psql -d karma_test -c "ALTER SYSTEM SET ssl = on"
  psql -d karma_test -c "SELECT pg_reload_conf()"
'
export DATABASE_CA_CERT="$(docker exec --user postgres "$CID" sh -c 'cat "$PGDATA/server.crt"')"
./node_modules/.bin/prisma migrate deploy
env KARMA_ENFORCE_ACTIVE_DEVICE=0 node tests/assistant-calendar-search.integration.mjs

APP_PORT=$(python3 - <<'PY'
import socket
with socket.socket() as s:
    s.bind(('127.0.0.1', 0))
    print(s.getsockname()[1])
PY
)
export KARMA_TEST_ORIGIN="http://127.0.0.1:$APP_PORT"
export NEXTAUTH_URL="$KARMA_TEST_ORIGIN"
export NEXTAUTH_SECRET="$(python3 -c 'import secrets; print(secrets.token_hex(32))')"
# Do not inherit credentials for unrelated external services.
unset SUPABASE_URL SUPABASE_ANON_KEY SUPABASE_JWT_SECRET GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET GITHUB_ID GITHUB_SECRET
export CHROMIUM_PATH="${CHROMIUM_PATH:-$(command -v chromium || command -v google-chrome || command -v google-chrome-stable || true)}"
if [[ -z "$CHROMIUM_PATH" ]]; then
  echo 'No Chromium/Chrome executable found; set CHROMIUM_PATH explicitly.' >&2; exit 1
fi

# Optional focused rerun: full unit/type/lint checks, mobile compilation and
# disposable migrations still run; only already-passing legacy browser checks
# are skipped. The default remains the complete regression suite.
if [[ "${KARMA_ACTIVE_DEVICE_FOCUSED:-0}" != 1 ]]; then
echo '=== Start local test server (legacy regression mode) ==='
export KARMA_ENFORCE_ACTIVE_DEVICE=0
setsid npm run dev -- --hostname 127.0.0.1 --port "$APP_PORT" > "$SERVER_LOG" 2>&1 &
SERVER_PID=$!
READY=0
for i in {1..60}; do
  if curl --fail --silent --max-time 5 "$KARMA_TEST_ORIGIN/api/mobile/health" | python3 -c 'import json,sys; assert json.load(sys.stdin)["status"] == "ready"' 2>/dev/null; then
    READY=1; break
  fi
  if ! kill -0 "$SERVER_PID" 2>/dev/null; then break; fi
  sleep 1
done
if [[ "$READY" != 1 ]]; then tail -n 80 "$SERVER_LOG"; exit 1; fi

echo '=== Active-device lease integration ==='
KARMA_LEASE_TEST_CONTAINER="$CID" node tests/active-device.integration.mjs

echo '=== Browser diagnostics, automatic retry, Focus layout ==='
node tests/browser-sync-diagnostics.mjs

echo '=== Compiled mobile cache and Focus layout ==='
node tests/mobile-local-first.integration.mjs

echo '=== Restart isolated server with lease enforcement enabled ==='
kill -- "-$SERVER_PID"
wait "$SERVER_PID" 2>/dev/null || true
SERVER_PID=''
else
  echo '=== Focused ownership rerun: legacy browser stage skipped ==='
fi
export KARMA_ENFORCE_ACTIVE_DEVICE=1
setsid npm run dev -- --hostname 127.0.0.1 --port "$APP_PORT" > "$SERVER_LOG" 2>&1 &
SERVER_PID=$!
READY=0
for i in {1..60}; do
  if curl --fail --silent --max-time 5 "$KARMA_TEST_ORIGIN/api/mobile/health" | python3 -c 'import json,sys; assert json.load(sys.stdin)["status"] == "ready"' 2>/dev/null; then
    READY=1; break
  fi
  if ! kill -0 "$SERVER_PID" 2>/dev/null; then break; fi
  sleep 1
done
if [[ "$READY" != 1 ]]; then tail -n 80 "$SERVER_LOG"; exit 1; fi
node tests/active-device-enforcement.integration.mjs
node tests/active-device-settings.integration.mjs
if ! node tests/active-device-fam.integration.mjs; then
  printf 'Fam integration failed. Local server log (review privately): %s\n' "$SERVER_LOG" >&2
  exit 1
fi
if ! node tests/active-device-assistant-crud.integration.mjs; then
  printf 'Assistant CRUD integration failed. Local server log (review privately): %s\n' "$SERVER_LOG" >&2
  exit 1
fi
echo "=== Restart isolated server to preserve signup rate limits ==="
kill -- "-$SERVER_PID"
wait "$SERVER_PID" 2>/dev/null || true
SERVER_PID=""
export KARMA_ENFORCE_ACTIVE_DEVICE=1
setsid npm run dev -- --hostname 127.0.0.1 --port "$APP_PORT" > "$SERVER_LOG" 2>&1 &
SERVER_PID=$!
READY=0
for i in {1..60}; do
  if curl --fail --silent --max-time 5 "$KARMA_TEST_ORIGIN/api/mobile/health" | python3 -c 'import json,sys; assert json.load(sys.stdin)["status"] == "ready"' 2>/dev/null; then
    READY=1; break
  fi
  if ! kill -0 "$SERVER_PID" 2>/dev/null; then break; fi
  sleep 1
done
if [[ "$READY" != 1 ]]; then tail -n 80 "$SERVER_LOG"; exit 1; fi
if ! node tests/active-device-workflow.integration.mjs; then
  printf 'Workflow integration failed. Local server log (review privately): %s\n' "$SERVER_LOG" >&2
  exit 1
fi
node tests/active-device-client.integration.mjs

git diff --check -- . ":(exclude)prisma/generated/**"
git status --short
echo 'PASS: RC4 browser checks complete (temporary database removed on exit)'
