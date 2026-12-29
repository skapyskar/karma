import { bindWorkerSnapshot, type CachedSnapshot } from "../assistant/workerReadiness";
import type { OutboxMutation } from "./db";
import type { BackgroundSyncTransport, SyncStatusSnapshot } from "./syncEngine";

export const backgroundSyncSignalKey = (account: string) => `karma:background-sync-v1:${account}`;
export type WorkerSyncStatus = "sync_complete" | "sync_pending" | "sync_no_work" | "sync_conflict" | "sync_denied" | "sync_failed" | "sync_deferred" | "binding_mismatch" | "binding_missing" | "profile_missing" | "storage_failed";
type NativeSync = {
  allowed: (account: string, nonce: string) => boolean;
  request: (account: string, nonce: string, path: string, init?: RequestInit) => ReturnType<BackgroundSyncTransport["request"]>;
};

/** Only committed outbox entries are sent. The shared receipt transaction may
 * release a previously reviewed dependent step; no new model or transcript input. */
export async function executeWorkerSync(scope: string, storage: Pick<Storage, "getItem" | "setItem">,
  snapshot: (account: string) => Promise<CachedSnapshot>, outbox: (account: string) => Promise<OutboxMutation[]>,
  pullRequired: (account: string) => Promise<boolean | null>,
  sync: (account: string, fresh: boolean, transport: BackgroundSyncTransport) => Promise<SyncStatusSnapshot>, native: NativeSync,
  inspectAutomatic?: (account:string,nonce:string,current:()=>boolean)=>Promise<string|null>): Promise<{ status: WorkerSyncStatus; automaticFocusProof?:string }> {
  const binding = await bindWorkerSnapshot(scope, storage, snapshot);
  if (binding.status !== "bound") return binding;
  const { account, nonce } = binding;
  const current = () => binding.current() && native.allowed(account, nonce);
  if (!current()) return { status: "binding_mismatch" };
  let attempted = false;
  // Read-only preflight uses the existing binding. A failed optional inspection
  // cannot turn a completed sync into a failed sync or admit a device effect.
  const completed=async(status:WorkerSyncStatus):Promise<{status:WorkerSyncStatus;automaticFocusProof?:string}>=>{
    let proof:string|null=null;
    if (inspectAutomatic && current()) {
      try {proof=await inspectAutomatic(account,nonce,current);} catch { /* no candidate */ }
    }
    if(!current()) return {status:"binding_mismatch"};
    return proof?{status,automaticFocusProof:proof}:{status};
  };
  try {
    const allOutbox = await outbox(account);
    const hasReminderCancellation = allOutbox.some(row => row.entityType === "REMINDER" && row.operation === "CANCEL_REMINDER" && !row.rejected);
    const pending = allOutbox.filter(row => row.entityType === "TASK" && !row.rejected && !row.conflictServerTask);
    if (!current()) return { status: "binding_mismatch" };
    const needsPull = await pullRequired(account);
    if (!current()) return { status: "binding_mismatch" };
    if (!pending.length && !needsPull) return await completed(hasReminderCancellation ? "sync_pending" : "sync_no_work");
    if (!needsPull && !pending.some(row => !row.nextRetryAt || row.nextRetryAt <= Date.now())) return await completed("sync_pending");
    attempted = true;
    const result = await sync(account, false, { current, request: (path, init) => native.request(account, nonce, path, init) });
    if (!current()) return { status: "binding_mismatch" };
    const currentOutbox = await outbox(account);
    const remaining = currentOutbox.some(row => row.entityType === "TASK" && !row.rejected && !row.conflictServerTask);
    const reminderPending = currentOutbox.some(row => row.entityType === "REMINDER" && row.operation === "CANCEL_REMINDER" && !row.rejected);
    if (!current()) return { status: "binding_mismatch" };
    return await completed(remaining || reminderPending || result.state === "offline" || result.state === "delayed_warning" ? "sync_pending" : result.state === "conflict" ? "sync_conflict" : "sync_complete");
  } catch (error) {
    if (!current()) return { status: "binding_mismatch" };
    if (/HTTP (?:401|403|409)\b/.test(String(error))) return { status: "sync_denied" };
    return { status: /background sync (?:budget exhausted|lock busy|requires cross-WebView locking|cursor reset requires foreground recovery|payload too large)/i.test(String(error)) ? "sync_deferred" : "sync_failed" };
  } finally {
    if (attempted && current()) { try { storage.setItem(backgroundSyncSignalKey(account), crypto.randomUUID()); } catch { /* Refresh on UI resume. */ } }
  }
}
