import type { SyncFailureCode, SyncStatusSnapshot } from "./syncEngine";

export type RealtimeDiagnostic = {
  state: "checking" | "connected" | "reconnecting" | "disabled" | "unavailable";
  failureCode?: SyncFailureCode | null;
};

const failureGuidance: Record<SyncFailureCode, string> = {
  NETWORK: "The sync service could not be reached. Queued changes stay on this device.",
  AUTHENTICATION: "Your sign-in may need refreshing. Queued changes stay on this device.",
  ACCESS_DENIED: "The server denied this account’s sync request. Check which account is signed in.",
  TEMPORARY_SERVER: "The sync service is temporarily unavailable. Queued changes will be retried.",
  SERVER_REJECTED: "The server rejected a change. Review any listed conflicts before retrying.",
  INVALID_RESPONSE: "The sync response could not be verified. No unverified changes were reported as synced.",
  LOCAL_STORAGE: "Local sync storage could not be read or written. Keep the app installed and retry.",
  UNKNOWN: "Sync could not be verified. Pending changes remain queued where available.",
};

function timestamp(value: string | number | null): string {
  if (value === null) return "Not recorded";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Not recorded" : date.toISOString();
}

export function syncFailureGuidance(code: SyncFailureCode | null): string {
  return code ? failureGuidance[code] : "No recent sync failure is recorded.";
}

/** Deliberately excludes account IDs, mutation payloads, raw errors and server response text. */
export function buildSyncDiagnosticReport(
  status: SyncStatusSnapshot,
  online: boolean,
  realtime: RealtimeDiagnostic,
  failureCode: SyncFailureCode | null = status.lastFailureCode,
): string {
  return [
    "Karma sync diagnostics",
    `Network: ${online ? "online" : "offline"}`,
    `Sync state: ${status.state}`,
    `Failure category: ${failureCode ?? "none"}`,
    `Queued changes: ${status.pendingCount}`,
    `Conflicts: ${status.conflicts.length}`,
    `Last successful sync: ${timestamp(status.lastSyncAt)}`,
    `Last attempt: ${timestamp(status.lastAttemptAt)}`,
    `Realtime: ${realtime.state}${realtime.failureCode ? ` (${realtime.failureCode})` : ""}`,
  ].join("\n");
}
