#!/usr/bin/env bash
# Local integrated acceptance only. Does not install, sign, deploy, or migrate.
set -euo pipefail
umask 077
if (( $# != 0 )); then echo 'Usage: bash scripts/verify-rc5-integrated.sh' >&2; exit 2; fi
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
root=$(pwd -P)
[[ "$(git rev-parse --show-toplevel)" == "$root" ]] || { echo 'STOP: expected repository root.' >&2; exit 1; }
for cmd in node npm; do command -v "$cmd" >/dev/null || { echo "STOP: missing $cmd" >&2; exit 1; }; done
[[ -x node_modules/.bin/tsc && -x android/gradlew ]] || { echo 'STOP: complete checkout, installed dependencies and Gradle wrapper required.' >&2; exit 1; }
[[ -f prisma/generated/client.ts ]] || { echo 'STOP: generate the project Prisma client first.' >&2; exit 1; }
sherpa=${NOVA_SHERPA_DIR:-$HOME/nova-kws-test}
[[ -f "$sherpa/sherpa-onnx-2.0.2.aar" ]] || { echo 'STOP: existing Sherpa assets required (NOVA_SHERPA_DIR).' >&2; exit 1; }
chromium=${CHROMIUM_PATH:-$(command -v chromium || command -v google-chrome || true)}
[[ -n "$chromium" && -x "$chromium" ]] || { echo 'STOP: set CHROMIUM_PATH to an existing Chromium executable.' >&2; exit 1; }
# Do not run if production DB/AI configuration is exported into this shell.
# The local suites use synthetic responses, no database, and no credentials.
for name in DATABASE_URL DIRECT_URL KARMA_TEST_DATABASE_URL AI_API_KEY OPENAI_API_KEY ANTHROPIC_API_KEY OPENROUTER_API_KEY; do
  if [[ -n "${!name:-}" ]]; then echo "STOP: unset $name in this shell before running local acceptance." >&2; exit 1; fi
done
logs=$(mktemp -d "${TMPDIR:-/tmp}/karma-rc5-integrated-XXXXXX")
echo "Local verification logs: $logs"
report="$logs/results.tsv"
printf 'gate\tresult\n' > "$report"
run() {
  local gate=$1; shift
  printf '\n=== %s ===\n' "$gate"
  if "$@" > "$logs/$gate.log" 2>&1; then
    printf '%s\tPASS\n' "$gate" >> "$report"
    tail -n 12 "$logs/$gate.log"
    echo "PASS: $gate"
  else
    local rc=$?
    printf '%s\tFAIL (%s)\n' "$gate" "$rc" >> "$report"
    tail -n 50 "$logs/$gate.log" >&2
    echo "STOP: $gate failed; see $logs/$gate.log" >&2
    exit "$rc"
  fi
}
run typescript ./node_modules/.bin/tsc --noEmit --pretty false
run lint npm run lint -- --max-warnings=0
run regression node --test --test-reporter=spec tests/*.test.mjs
run reconciliation node --test --test-reporter=spec tests/workflow-reconciliation-sync.integration.mjs
run graph_browser env CHROMIUM_PATH="$chromium" node tests/local-graph-indexeddb.integration.mjs
run legacy_browser env CHROMIUM_PATH="$chromium" node tests/local-workflow-indexeddb.integration.mjs
run focus_browser env PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH="$chromium" node tests/skar-focus-authority-browser-acceptance.mjs
run android android/gradlew -p android "-PnovaSherpaDir=$sherpa" -PnovaSherpaRelease=true -PkarmaRc5Preview6=true :app:testDebugUnitTest :app:compileReleaseJavaWithJavac --console=plain
printf '\n=== Local candidate gate ===\n'
cat "$report"
echo 'LOCAL GATES PASSED. Live backend, full APK assembly/signing and physical acceptance remain pending.'
echo "Evidence: $logs"
