#!/usr/bin/env bash
# Explicitly disposable backend acceptance. Never uses the source checkout's env files.
set -euo pipefail
umask 077
[[ $# == 0 ]] || { echo 'Usage: bash scripts/verify-rc5-backend.sh' >&2; exit 2; }
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
root=$(pwd -P)
[[ $(git rev-parse --show-toplevel) == "$root" ]] || { echo 'STOP: expected repository root.' >&2; exit 1; }
for cmd in docker node curl timeout setsid tar; do command -v "$cmd" >/dev/null || { echo "STOP: missing $cmd" >&2; exit 1; }; done
[[ -f prisma/generated/client.ts && -x node_modules/.bin/prisma && -x node_modules/.bin/next ]] || { echo 'STOP: complete checkout, dependencies and generated Prisma client required.' >&2; exit 1; }
[[ -z ${DOCKER_HOST:-} ]] || { echo 'STOP: unset DOCKER_HOST; local Unix socket context required.' >&2; exit 1; }
context=$(docker context show)
endpoint=$(docker context inspect "$context" --format '{{.Endpoints.docker.Host}}')
[[ "$endpoint" == unix:///* ]] || { echo 'STOP: remote Docker contexts are not allowed.' >&2; exit 1; }
docker image inspect postgres:16 >/dev/null 2>&1 || { echo 'STOP: local postgres:16 image missing. Pull it explicitly before retrying.' >&2; exit 1; }
logs=$(mktemp -d "${TMPDIR:-/tmp}/karma-rc5-backend-XXXXXX")
work=$(mktemp -d "${TMPDIR:-/tmp}/karma-rc5-backend-work-XXXXXX")
cid= server=
cleanup() {
  local rc=$?
  trap - EXIT
  if [[ -n $server ]]; then kill -TERM -- "-$server" 2>/dev/null || true; wait "$server" 2>/dev/null || true; fi
  if [[ -n $cid ]]; then docker rm -f -v "$cid" >/dev/null 2>&1 || echo "WARNING: disposable container cleanup failed: $cid" >&2; fi
  rm -rf -- "$work"
  echo "Evidence: $logs"
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
printf 'gate\tresult\n' > "$logs/results.tsv"
run() {
  local gate=$1; shift
  printf '\n=== %s ===\n' "$gate"
  if timeout 600 "$@" > "$logs/$gate.log" 2>&1; then
    printf '%s\tPASS\n' "$gate" >> "$logs/results.tsv"
    tail -n 10 "$logs/$gate.log"; echo "PASS: $gate"
  else
    local rc=$?; printf '%s\tFAIL (%s)\n' "$gate" "$rc" >> "$logs/results.tsv"
    tail -n 40 "$logs/$gate.log" >&2; exit "$rc"
  fi
}
# Copy only needed source/config/assets. Exclude environment files at every depth.
# No git operations or writes to the original source. Dependencies are reused read-only.
mkdir "$work/home" "$work/repo"
items=(src tests scripts prisma package.json package-lock.json tsconfig.json next.config.ts)
for path in public postcss.config.mjs postcss.config.js tailwind.config.ts next-env.d.ts; do [[ ! -e $path ]] || items+=("$path"); done
# Reject symlinked source/config to prevent loading outside environment files.
if [[ -n $(find "${items[@]}" -type l -print -quit) ]]; then echo 'STOP: symlinked source or asset in isolated copy.' >&2; exit 1; fi
tar --exclude='.env*' --exclude='*.pem' --exclude='*.key' --exclude='.git' -cf - "${items[@]}" | tar -xf - -C "$work/repo"
ln -s "$root/node_modules" "$work/repo/node_modules"
cd "$work/repo"
# Explicit config overrides any local Prisma configuration and only uses this URL.
cat > prisma.config.ts <<'CONFIG'
import { defineConfig, env } from 'prisma/config';
export default defineConfig({ schema: 'prisma/schema.prisma', migrations: { path: 'prisma/migrations' }, datasource: { url: env('DATABASE_URL') } });
CONFIG
password=$(node -e 'process.stdout.write(require("node:crypto").randomBytes(24).toString("hex"))')
secret=$(node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("hex"))')
cid=$(docker create --pull=never -e POSTGRES_PASSWORD="$password" -e POSTGRES_DB=karma_test -p 127.0.0.1::5432 postgres:16)
docker start "$cid" >/dev/null
ready=0
for ((i=0;i<60;i++)); do
  if docker exec "$cid" pg_isready -U postgres -d karma_test >/dev/null 2>&1 && docker exec "$cid" psql -U postgres -d karma_test -Atc 'SELECT 1' >/dev/null 2>&1; then ready=1; break; fi
  sleep 1
done
[[ $ready == 1 ]] || { echo 'STOP: disposable database not ready.' >&2; exit 1; }
address=$(docker port "$cid" 5432/tcp)
[[ $address =~ ^127\.0\.0\.1:([0-9]+)$ ]] || { echo 'STOP: expected exactly one loopback port.' >&2; exit 1; }
url="postgresql://postgres:$password@$address/karma_test"
# Isolate child process env; no source .env, production keys, or proxy settings.
clean=(env -i "PATH=$PATH" "HOME=$work/home" "TMPDIR=$work" NODE_ENV=development NEXT_TELEMETRY_DISABLED=1 JITI_FS_CACHE=false "DATABASE_URL=$url" "DIRECT_URL=$url" "KARMA_TEST_DATABASE_URL=$url" DATABASE_SSL_DISABLED=true "NEXTAUTH_SECRET=$secret" AI_PROVIDER=mock)
expected=$(docker exec "$cid" psql -U postgres -d karma_test -Atc 'SELECT system_identifier::text FROM pg_control_system()')
actual=$("${clean[@]}" node --input-type=module -e 'import {Pool} from "pg"; const p=new Pool({connectionString:process.env.DATABASE_URL});try{const {rows}=await p.query("SELECT current_database() AS db, system_identifier::text AS id FROM pg_control_system()");if(rows[0].db!=="karma_test")process.exitCode=1;else console.log(rows[0].id)}finally{await p.end()}')
[[ $expected =~ ^[0-9]+$ && $actual == "$expected" ]] || { echo 'STOP: TCP database identity mismatch.' >&2; exit 1; }
echo 'PASS: new container and loopback PostgreSQL identity verified.'
run migrations "${clean[@]}" ./node_modules/.bin/prisma migrate deploy --config prisma.config.ts
run migration_status "${clean[@]}" ./node_modules/.bin/prisma migrate status --config prisma.config.ts
for suite in task-transactions workflow-plan workflow-status-recovery reminder-chat routine-route rc5-reviewed-backend; do
  run "$suite" "${clean[@]}" node "tests/$suite.integration.mjs"
done
# Real HTTP tests require an isolated Next instance with active-device enforcement.
port=$("${clean[@]}" node -e 'const s=require("node:net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')
origin="http://127.0.0.1:$port"
httpenv=("${clean[@]}" "NEXTAUTH_URL=$origin" "KARMA_TEST_ORIGIN=$origin" KARMA_ENFORCE_ACTIVE_DEVICE=1)
setsid "${httpenv[@]}" node node_modules/next/dist/bin/next dev --webpack --hostname 127.0.0.1 --port "$port" > "$logs/next.log" 2>&1 &
server=$!
ready=0
for ((i=0;i<60;i++)); do
  kill -0 "$server" 2>/dev/null || { echo 'STOP: isolated Next server exited.' >&2; tail -n 30 "$logs/next.log" >&2; exit 1; }
  if curl --noproxy '*' -fsS --max-time 5 "$origin/api/mobile/health" > "$logs/health.json" 2>/dev/null && node -e 'const v=JSON.parse(require("node:fs").readFileSync(process.argv[1]));if(v.status!=="ready"||v.activeDeviceEnforced!==true)process.exit(1)' "$logs/health.json"; then ready=1; break; fi
  sleep 1
done
[[ $ready == 1 ]] || { echo 'STOP: isolated Next health gate failed.' >&2; tail -n 30 "$logs/next.log" >&2; exit 1; }
run active-device-enforcement "${httpenv[@]}" node tests/active-device-enforcement.integration.mjs
run active-device-workflow "${httpenv[@]}" node tests/active-device-workflow.integration.mjs
cat "$logs/results.tsv"
echo 'ISOLATED BACKEND GATES PASSED. No live provider, deployment, APK assembly or installation performed.'
