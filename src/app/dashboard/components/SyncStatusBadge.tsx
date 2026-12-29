"use client";

import { createPortal } from "react-dom";
import { createSyncRecovery } from "@/lib/offline/syncRecovery";
import { shouldRetryPendingSync } from "@/lib/offline/pendingSync";
import { createRealtimeSession } from "@/lib/offline/realtimeSession";
import { getDeviceBootstrap, getDeviceRealtime } from "@/lib/activeDeviceClient";

import React, { useEffect, useRef, useState } from "react";
import { Cloud, CloudOff, RefreshCw, AlertTriangle, X, Copy, Bug } from "lucide-react";
import {
  canReapplyConflict,
  getSyncStatus,
  resolveConflict,
  synchronizeNow,
  type SyncFailureCode,
  type SyncStatusSnapshot,
} from "@/lib/offline/syncEngine";
import { buildSyncDiagnosticReport, syncFailureGuidance, type RealtimeDiagnostic } from "@/lib/offline/syncDiagnostics";
import { setActiveOfflineUserId } from "./taskApi";

type BadgeProps = { userId: string; inline?: boolean; bootstrapSync?: Promise<SyncStatusSnapshot> };

export default function SyncStatusBadge({ userId, inline = false, bootstrapSync }: BadgeProps) {
  return <AccountSyncStatus key={userId} userId={userId} inline={inline} bootstrapSync={bootstrapSync} />;
}

function AccountSyncStatus({ userId, inline, bootstrapSync }: BadgeProps) {
  const [statusRecord, setStatusRecord] = useState<{ userId: string; snapshot: SyncStatusSnapshot } | null>(null);
  const [syncing, setSyncing] = useState(true);
  const [consecutiveFailures, setConsecutiveFailures] = useState(0);
  const [syncErrorCode, setSyncErrorCode] = useState<SyncFailureCode | null>(null);
  const [showConflicts, setShowConflicts] = useState(false);
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [realtimeDiagnostic, setRealtimeDiagnostic] = useState<RealtimeDiagnostic>({ state: "checking" });
  const [diagnosticsCopied, setDiagnosticsCopied] = useState(false);
  const [diagnosticsCopyError, setDiagnosticsCopyError] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [resolutionError, setResolutionError] = useState("");
  const announced = useRef(new Set<string>());
  const activeUserId = useRef(userId);
  const recoveryRef = useRef<ReturnType<typeof createSyncRecovery> | null>(null);

  const status = statusRecord?.userId === userId ? statusRecord.snapshot : null;
  const storeStatus = (snapshot: SyncStatusSnapshot) => setStatusRecord({ userId, snapshot });

  const refresh = async () => {
    try {
      const s = await getSyncStatus(userId);
      if (activeUserId.current !== userId) return;
      storeStatus(s);
      setSyncErrorCode(s.lastFailureCode);
      return s;
    } catch {
      // IndexedDB unavailable in restricted contexts
    }
  };

  const handleSync = async (requestFreshAfterCurrent = false, initial = false) => {
    // synchronizeNow coalesces overlapping requests and queues subscription catch-up.
    if (!initial) setSyncing(true);
    try {
      // A cold mobile launch already pulled this account to obtain its first profile.
      const ownerBootstrap = getDeviceBootstrap(userId) as Promise<SyncStatusSnapshot> | undefined;
      const s = await (initial && (ownerBootstrap || bootstrapSync) ? (ownerBootstrap || bootstrapSync)! : synchronizeNow(userId, requestFreshAfterCurrent));
      if (activeUserId.current !== userId) return false;
      storeStatus(s);
      setSyncErrorCode(null);
      setConsecutiveFailures(0);
      recoveryRef.current?.reset();
      if (s.conflicts.some(conflict => !announced.current.has(conflict.clientMutationId))) setShowConflicts(true);
      announced.current = new Set(s.conflicts.map(conflict => conflict.clientMutationId));
      return true;
    } catch {
      // Never put raw transport/server details into a tooltip or user-facing diagnostic.
      const failedStatus = await getSyncStatus(userId).catch(() => null);
      if (activeUserId.current !== userId) return false;
      if (failedStatus) {
        storeStatus(failedStatus);
        setSyncErrorCode(failedStatus.lastFailureCode ?? "UNKNOWN");
      } else {
        setSyncErrorCode("UNKNOWN");
      }
      setConsecutiveFailures(count => Math.min(count + 1, 2));
      recoveryRef.current?.failed(failedStatus?.lastFailureCode ?? "UNKNOWN");
      return false;
    } finally {
      if (activeUserId.current === userId) setSyncing(false);
    }
  };

  const handleResolve = async (clientMutationId: string, resolution: "keep_server" | "force_local") => {
    setResolving(true);
    setResolutionError("");
    try {
      const s = await resolveConflict(userId, clientMutationId, resolution);
      if (activeUserId.current !== userId) return;
      storeStatus(s);
      if (s.conflicts.length === 0) setShowConflicts(false);
    } catch (error) {
      if (activeUserId.current !== userId) return;
      setResolutionError(error instanceof Error ? error.message : "Could not update sync status.");
      await refresh();
    } finally {
      if (activeUserId.current === userId) setResolving(false);
    }
  };

  useEffect(() => {
    setActiveOfflineUserId(userId);
    activeUserId.current = userId;
    const ownedRealtime = getDeviceRealtime(userId);
    const realtime = ownedRealtime ?? createRealtimeSession(userId);
    let disposed = false;
    let initialFinished = false;
    let checkingPending = false;
    let pendingCheckTimer: number | undefined;
    let coalesceTimer: number | undefined;
    const recovery = createSyncRecovery((delay, run) => {
      const timer = window.setTimeout(run, delay);
      return () => window.clearTimeout(timer);
    }, () => {
      if (!disposed && navigator.onLine && document.visibilityState === "visible") void handleSync();
    });
    recoveryRef.current = recovery;
    const queueAuthoritativeSync = () => {
      if (disposed || !initialFinished || !realtime.hasPending() || !navigator.onLine || coalesceTimer !== undefined) return;
      coalesceTimer = window.setTimeout(() => {
        coalesceTimer = undefined;
        if (!disposed && navigator.onLine && realtime.takePending()) void handleSync(true);
      }, 125);
    };
    const unobserve = realtime.observe(() => {
      if (disposed) return;
      setRealtimeDiagnostic(realtime.diagnostic());
      queueAuthoritativeSync();
    });
    if (!ownedRealtime) realtime.start();
    // The gated client already began its baseline before mounting. Legacy
    // clients retain their existing startup pull and subscription catch-up.
    void getSyncStatus(userId).then(snapshot => {
      if (!disposed) { storeStatus(snapshot); armPendingCheck(snapshot); }
    }).catch(() => {}).then(() => {
      if (disposed) return;
      if (!ownedRealtime && !bootstrapSync) realtime.beginBaseline();
      void handleSync(false, true).then(ok => {
        if (disposed) return;
        initialFinished = true;
        if (ok) window.dispatchEvent(new CustomEvent("karma:account-snapshot-synced", { detail: { userId } }));
        queueAuthoritativeSync();
      });
    });
    // Arm slow recovery only while a durable, retryable mutation exists.
    // An empty outbox has no recurring timer or network pull.
    const armPendingCheck = (snapshot: SyncStatusSnapshot | undefined) => {
      if (disposed) return;
      if (!snapshot || !shouldRetryPendingSync(snapshot, navigator.onLine, document.visibilityState === "visible")) {
        window.clearTimeout(pendingCheckTimer);
        pendingCheckTimer = undefined;
        return;
      }
      if (pendingCheckTimer === undefined && !checkingPending) {
        pendingCheckTimer = window.setTimeout(() => {
          pendingCheckTimer = undefined;
          void checkPending();
        }, 60_000);
      }
    };
    const checkPending = async () => {
      if (disposed || checkingPending) return;
      checkingPending = true;
      try {
        const snapshot = await getSyncStatus(userId);
        if (disposed || activeUserId.current !== userId) return;
        storeStatus(snapshot);
        if (shouldRetryPendingSync(snapshot, navigator.onLine, document.visibilityState === "visible")) await handleSync();
      } catch { /* A local read failure must not cause a network pull. */ }
      finally {
        checkingPending = false;
        if (!disposed) armPendingCheck(await getSyncStatus(userId).catch(() => undefined));
      }
    };

    const onOnline = () => { recovery.reset(); void handleSync(); realtime.retry(); queueAuthoritativeSync(); };
    const onOffline = () => { void refresh().then(armPendingCheck); };
    const onSyncUpdated = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (detail?.userId && detail.userId !== userId) return;
      void refresh().then(armPendingCheck);
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible" && navigator.onLine) {
        void handleSync();
        realtime.retry();
        queueAuthoritativeSync();
        void refresh().then(armPendingCheck);
      } else {
        window.clearTimeout(pendingCheckTimer);
        pendingCheckTimer = undefined;
      }
    };

    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    window.addEventListener("karma:sync-updated", onSyncUpdated);
    document.addEventListener("visibilitychange", onVisibility);
    // Reconcile on startup, invalidation, reconnect, foreground return or explicit action.
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("karma:sync-updated", onSyncUpdated);
      document.removeEventListener("visibilitychange", onVisibility);
      activeUserId.current = "";
      disposed = true;
      recovery.reset();
      if (recoveryRef.current === recovery) recoveryRef.current = null;
      window.clearTimeout(pendingCheckTimer);
      if (coalesceTimer !== undefined) window.clearTimeout(coalesceTimer);
      unobserve();
      if (!ownedRealtime) realtime.stop();
      setActiveOfflineUserId(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  if (!status) return null;

  const isOffline = status.state === "offline" || status.state === "delayed_warning";
  const hasConflict = status.state === "conflict";
  const effectiveFailureCode = syncErrorCode ?? status.lastFailureCode;
  const hasSyncFailure = !!effectiveFailureCode;
  // Keep a first transient failure quiet only after a known successful sync.
  // Repeated or non-transient failures remain actionable warnings.
  const transientDelay = !!status.lastSyncAt && consecutiveFailures === 1
    && (effectiveFailureCode === "NETWORK" || effectiveFailureCode === "TEMPORARY_SERVER")
    && !isOffline && !hasConflict && !status.delayedWarning;
  const showSyncing = syncing && !hasSyncFailure && !hasConflict && !isOffline
    && (!status.lastSyncAt || status.pendingCount > 0);
  const diagnosticReport = buildSyncDiagnosticReport(
    status,
    typeof navigator === "undefined" || navigator.onLine,
    realtimeDiagnostic,
    effectiveFailureCode,
  );

  return (
    <>
      <button
        type="button"
        onClick={() => (hasConflict ? setShowConflicts(true) : setShowDiagnostics(open => !open))}
        aria-expanded={hasConflict ? showConflicts : showDiagnostics}
        aria-controls={hasConflict || !showDiagnostics ? undefined : "sync-diagnostics"}
        title={hasSyncFailure
          ? (transientDelay ? "Sync delayed. Tap for status and retry options." : "Sync failed. Tap to view safe diagnostics and retry.")
          : status.delayedWarning
            ? "Changes are saved on this device and will sync when you reconnect."
            : hasConflict
              ? "Click to resolve sync conflicts"
              : status.lastSyncAt
                ? `Last synced: ${new Date(status.lastSyncAt).toLocaleTimeString()}. Tap for sync status.`
                : "Tap for sync status"}
        className={(inline ? "" : "fixed top-[calc(env(safe-area-inset-top)+0.75rem)] right-3 z-40 ") + "field-sync-badge flex items-center gap-1.5 min-h-11 rounded-full border border-line px-3 py-1.5 text-xs font-medium text-ink"}
      >
        {showSyncing ? (
          <RefreshCw className="h-3.5 w-3.5 motion-safe:animate-spin text-hab" />
        ) : hasSyncFailure ? (
          <AlertTriangle className={`h-3.5 w-3.5 ${transientDelay ? "text-gold" : "text-rosy"}`} />
        ) : hasConflict || status.delayedWarning ? (
          <AlertTriangle className="h-3.5 w-3.5 text-gold" />
        ) : isOffline ? (
          <CloudOff className="h-3.5 w-3.5 text-ink3" />
        ) : (
          <Cloud className={`h-3.5 w-3.5 ${status.pendingCount > 0 ? "text-hab" : "text-acc"}`} />
        )}
        <span>
          {showSyncing
            ? "Syncing..."
            : hasSyncFailure ? (transientDelay ? "Sync delayed" : "Sync failed") : hasConflict
              ? `Conflict (${status.conflicts.length})`
              : status.delayedWarning
                ? `Saved offline (${status.pendingCount})`
                : isOffline
                  ? `Offline (${status.pendingCount})`
                  : status.pendingCount > 0
                    ? `Pending (${status.pendingCount})`
                    : "Synced"}
        </span>
      </button>

      {showDiagnostics && !showConflicts && createPortal(
        <dialog
          id="sync-diagnostics"
          aria-modal="true"
          aria-labelledby="sync-diagnostics-heading"
          ref={node => { if (node && !node.open) node.showModal(); }}
          onCancel={event => { event.preventDefault(); setShowDiagnostics(false); }}
          onClose={() => setShowDiagnostics(false)}
          style={{ width: "calc(100% - 1.5rem)", margin: "0 auto", bottom: "auto",
            background: "linear-gradient(var(--field-sheet, Canvas), var(--field-sheet, Canvas)), Canvas" }}
          className="field-sync-dialog fixed left-3 right-3 top-[calc(env(safe-area-inset-top)+4.25rem)] z-[1000] mx-auto max-h-[min(75dvh,34rem)] max-w-lg overflow-y-auto overscroll-contain r-lg border p-4 shadow-xl backdrop:bg-black/40"
        >
          <div className="mb-2 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Bug className={`h-4 w-4 ${hasSyncFailure && !transientDelay ? "text-rosy" : "text-ink2"}`} aria-hidden="true" />
              <h3 id="sync-diagnostics-heading" className="text-base font-semibold">{hasSyncFailure ? "Sync needs attention" : "Synchronization status"}</h3>
            </div>
            <button type="button" onClick={() => setShowDiagnostics(false)} aria-label="Close sync diagnostics" className="grid h-11 w-11 shrink-0 place-items-center r-md text-ink2 hover:text-ink">
              <X className="h-4 w-4" />
            </button>
          </div>
          <p className="mb-3 text-sm text-ink2">{hasSyncFailure ? syncFailureGuidance(effectiveFailureCode)
            : isOffline ? "Changes are saved on this device and will sync when you reconnect."
              : syncing ? "Checking for updates in the background."
                : status.pendingCount > 0 ? "Local changes are queued for synchronization."
                  : "No queued changes or sync failures recorded."}</p>
          <dl className="mb-3 grid grid-cols-2 gap-x-4 gap-y-2 text-xs">
            <div><dt className="text-ink3">Network</dt><dd>{typeof navigator === "undefined" || navigator.onLine ? "Online" : "Offline"}</dd></div>
            <div><dt className="text-ink3">Queued changes</dt><dd>{status.pendingCount}</dd></div>
            <div><dt className="text-ink3">Conflicts</dt><dd>{status.conflicts.length}</dd></div>
            <div><dt className="text-ink3">Realtime</dt><dd>{realtimeDiagnostic.state}</dd></div>
            <div><dt className="text-ink3">Last successful sync</dt><dd>{status.lastSyncAt ? new Date(status.lastSyncAt).toLocaleString() : "Not recorded"}</dd></div>
            <div><dt className="text-ink3">Last attempt</dt><dd>{status.lastAttemptAt ? new Date(status.lastAttemptAt).toLocaleString() : "Not recorded"}</dd></div>
          </dl>
          <details className="mb-3">
            <summary className="min-h-11 cursor-pointer content-center text-sm text-ink2">Safe diagnostics to share</summary>
            <pre tabIndex={0} className="max-h-40 overflow-auto whitespace-pre-wrap select-text rounded-md border border-line bg-[var(--field-well)] p-3 text-xs">{diagnosticReport}</pre>
          </details>
          {diagnosticsCopied && <p role="status" className="mb-2 text-xs text-ink2">Safe diagnostics copied.</p>}
          {diagnosticsCopyError && <p role="status" className="mb-2 text-xs text-ink2">Copy is unavailable here. Expand the report above and select its text.</p>}
          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="button"
              onClick={() => void (async () => {
                setDiagnosticsCopied(false);
                setDiagnosticsCopyError(false);
                try {
                  if (!navigator.clipboard?.writeText) throw new Error("Clipboard unavailable");
                  await navigator.clipboard.writeText(diagnosticReport);
                  setDiagnosticsCopied(true);
                } catch {
                  setDiagnosticsCopyError(true);
                }
              })()}
              className="chip chip-hover inline-flex min-h-11 items-center gap-2 r-md px-3"
            >
              <Copy className="h-4 w-4" aria-hidden="true" /> Copy diagnostics
            </button>
            <button
              type="button"
              disabled={syncing || (typeof navigator !== "undefined" && !navigator.onLine)}
              onClick={() => { setShowDiagnostics(false); void handleSync(); }}
              className="grad-primary inline-flex min-h-11 items-center gap-2 r-md px-4 font-semibold disabled:opacity-50"
            >
              <RefreshCw className={`h-4 w-4 ${syncing ? "motion-safe:animate-spin" : ""}`} aria-hidden="true" />
              {syncing ? "Syncing…" : hasSyncFailure ? "Retry sync" : "Sync now"}
            </button>
          </div>
        </dialog>, document.body
      )}

      {showConflicts && createPortal(
        <div className="field-overlay fixed inset-0 z-[1000] flex items-center justify-center p-4">
          <div role="dialog" aria-modal="true" aria-labelledby="sync-heading" className="field-sync-dialog w-full max-w-md r-lg border p-4">
            <div className="mb-3 flex items-center justify-between">
              <h3 id="sync-heading" className="text-base font-semibold">Review sync changes</h3>
              <button type="button" onClick={() => setShowConflicts(false)} aria-label="Close sync changes" className="grid h-11 w-11 place-items-center r-md text-ink2 hover:text-ink">
                <X className="h-4 w-4" />
              </button>
            </div>
            {resolutionError && <p role="alert" className="mb-3 text-sm text-rosy">{resolutionError}</p>}
            <div className="flex max-h-72 flex-col gap-3 overflow-y-auto text-xs">
              {status.conflicts.map((c) => (
                <div key={c.clientMutationId} className="r-md border border-line p-3">
                  <p className="font-medium text-gold">{c.entityType === "REMINDER" ? "Reminder cancellation needs review" : c.rejected ? "Change rejected" : "Changed on another device"}</p>
                  <p>{c.lastError}</p>
                  {c.entityType === "REMINDER" ? <p className="mt-1 text-ink2">{c.reminderLocalState === "confirmed"
                    ? "This device’s notification was cancelled. Refresh reminders to review the saved schedule."
                    : "The local notification cancellation is still unconfirmed. Discard this stale queued change and refresh reminders before trying again."}</p> : <>
                    <p className="mt-1 text-ink2">Local title: {String(c.payload.title ?? "(unchanged)")}</p>
                    <p className="text-ink2">Server title: {String(c.conflictServerTask?.title ?? "(unknown)")}</p>
                  </>}
                  <div className="mt-2.5 flex gap-2">
                    <button
                      type="button"
                      onClick={() => void handleResolve(c.clientMutationId, "keep_server")}
                      disabled={resolving}
                      className="chip chip-hover min-h-11 r-md px-3 disabled:opacity-50"
                    >
                      {c.rejected ? "Discard change" : "Keep Server"}
                    </button>
                    {canReapplyConflict(c) && <button
                      type="button" disabled={resolving}
                      onClick={() => void handleResolve(c.clientMutationId, "force_local")}
                      className="grad-primary min-h-11 r-md px-3 font-semibold disabled:opacity-50"
                    >
                      Reapply my change
                    </button>}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>, document.body
      )}
    </>
  );
}
