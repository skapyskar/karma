import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      const candidate = fileURLToPath(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url));
      if (existsSync(candidate)) return nextResolve(candidate);
    }
    if (specifier.startsWith(".") && !specifier.endsWith(".ts") && context.parentURL) {
      const candidate = fileURLToPath(new URL(`${specifier}.ts`, context.parentURL));
      if (existsSync(candidate)) return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
});

const { buildSyncDiagnosticReport, syncFailureGuidance } = await import("../src/lib/offline/syncDiagnostics.ts");

test("sync diagnostics expose actionable categories without identifiers or raw failure content", () => {
  const report = buildSyncDiagnosticReport({
    state: "error",
    pendingCount: 2,
    lastSyncAt: "2026-12-19T07:00:00.000Z",
    lastAttemptAt: 1797663900000,
    offlineSince: null,
    delayedWarning: false,
    conflicts: [{
      clientMutationId: "private-mutation-id",
      payload: { title: "private task title" },
      lastError: "secret provider response https://private.example/credential",
    }],
    lastError: "raw server response",
    lastFailureCode: "NETWORK",
  }, false, { state: "reconnecting", failureCode: "TEMPORARY_SERVER" });

  assert.match(report, /Network: offline/);
  assert.match(report, /Queued changes: 2/);
  assert.match(report, /Failure category: NETWORK/);
  assert.match(report, /Realtime: reconnecting \(TEMPORARY_SERVER\)/);
  assert.match(report, /Last successful sync: 2026-12-19T07:00:00.000Z/);
  assert.doesNotMatch(report, /private-mutation-id|private task title|private\.example|credential|raw server response|secret provider response/);
  assert.match(syncFailureGuidance("NETWORK"), /queued changes stay on this device/i);
  assert.match(syncFailureGuidance("AUTHENTICATION"), /sign-in/i);
});

test("sync diagnostic formatter tolerates absent or invalid timestamps", () => {
  const report = buildSyncDiagnosticReport({
    state: "synced", pendingCount: 0, lastSyncAt: "not-a-date", offlineSince: null,
    delayedWarning: false, conflicts: [], lastError: null, lastAttemptAt: null, lastFailureCode: null,
  }, true, { state: "disabled" });
  assert.match(report, /Last successful sync: Not recorded/);
  assert.match(report, /Last attempt: Not recorded/);
  assert.match(report, /Failure category: none/);
  assert.match(report, /Realtime: disabled/);
});
