import { reminderTimeAllowed } from "./reminderPolicy";
import { assertDeviceWritable } from "../activeDeviceClient";
import { localTransaction } from "../offline/db";
import { workflowPrerequisitesApplied, decodeWorkflowReceipt, LATEST_WORKFLOW_KEY, WORKFLOW_RECEIPT_PREFIX, type LocalWorkflowReceipt } from "../offline/workflowReceipts";

export type DeviceWorkflowRequest =
  | { kind: "focus"; nonce: string; minutes?: number; automatic?: boolean; backgroundAutomatic?: boolean }
  | { kind: "audio"; nonce: string }
  | { kind: "reminder"; nonce: string }
  | { kind: "inventory"; nonce: string; domain: "reminders" | "routines" };

function matchingHandoff(receipt: LocalWorkflowReceipt, request: DeviceWorkflowRequest) {
  if (request.kind === "audio") return receipt.audioAfter?.nonce === request.nonce ? receipt.audioAfter : undefined;
  if (request.kind === "reminder") return receipt.reminderAfter?.nonce === request.nonce ? receipt.reminderAfter : undefined;
  if (request.kind === "inventory") return receipt.inventoryAfter?.nonce === request.nonce && receipt.inventoryAfter.domain === request.domain ? receipt.inventoryAfter : undefined;
  const f = receipt.focusAfter;
  if (!f || f.nonce !== request.nonce || (request.minutes !== undefined && f.minutes !== request.minutes) ||
      (request.automatic && (!f.automatic || f.autoBlocked)) ||
      (request.backgroundAutomatic && (!request.automatic || !f.backgroundAutomatic))) return undefined;
  return f;
}

/** Shared admission barrier. Call inside the transaction that consumes the
 * receipt. This is not native authorization and never performs device I/O. */
export function withReadyDeviceWorkflow(tx: IDBTransaction, account: string, request: DeviceWorkflowRequest,
  current: () => boolean, clock: () => number, expected: string | undefined,
  done: (receipt: LocalWorkflowReceipt, at: number) => void): void {
  const meta = tx.objectStore("meta"), latest = meta.get(LATEST_WORKFLOW_KEY), profile = meta.get("userProfile");
  profile.onsuccess = () => {
    const id = latest.result?.value;
    if (!current() || profile.result?.value?.id !== account || typeof id !== "string" || (expected !== undefined && id !== expected)) return;
    const row = meta.get(WORKFLOW_RECEIPT_PREFIX + id);
    row.onsuccess = () => {
      const receipt = decodeWorkflowReceipt(row.result?.value, id);
      if (!receipt || !workflowPrerequisitesApplied(receipt)) return;
      const handoff = matchingHandoff(receipt, request);
      if (!handoff || handoff.state !== "waiting") return;
      const pending = receipt.steps.map(s => tx.objectStore("outbox").get(s.mutationId));
      pending[pending.length - 1].onsuccess = () => {
        const now = clock();
        if (pending.some(r => r.result) || !current() || !Number.isSafeInteger(now) || now < handoff.expires - 600_000 || now >= handoff.expires) return;
        if (request.kind === "reminder" && (!receipt.reminderAfter || !reminderTimeAllowed(receipt.reminderAfter.spec.scheduledAt, now))) return;
        done(receipt, now);
      };
    };
  };
}

/** Claim a nontransactional device continuation once. Atomic device adapters
 * instead use withReadyDeviceWorkflow inside their effect transaction. */
export async function claimDeviceWorkflow(account: string, request: DeviceWorkflowRequest, current: () => boolean): Promise<LocalWorkflowReceipt | null> {
  if (!current()) return null;
  assertDeviceWritable(account);
  return localTransaction(account, ["meta", "outbox"], "readwrite", tx => {
    let result: LocalWorkflowReceipt | null = null;
    withReadyDeviceWorkflow(tx, account, request, current, Date.now, undefined, (receipt, claimedAt) => {
      try {
        assertDeviceWritable(account);
        if (request.kind === "focus" && receipt.focusAfter) result = { ...receipt, focusAfter: { ...receipt.focusAfter, state: "claimed", claimedAt } };
        else if (request.kind === "audio" && receipt.audioAfter) result = { ...receipt, audioAfter: { ...receipt.audioAfter, state: "claimed", claimedAt } };
        else if (request.kind === "reminder" && receipt.reminderAfter) result = { ...receipt, reminderAfter: { ...receipt.reminderAfter, state: "claimed", claimedAt } };
        else if (request.kind === "inventory" && receipt.inventoryAfter) result = { ...receipt, inventoryAfter: { ...receipt.inventoryAfter, state: "claimed", claimedAt } };
        else return;
        tx.objectStore("meta").put({ key: WORKFLOW_RECEIPT_PREFIX + receipt.proposalId, value: result });
      } catch { tx.abort(); }
    });
    return () => result;
  });
}

/** Acknowledge only the exact durable claim, without reopening admission or
 * replaying the external effect. Contradictory outbox evidence stays uncertain. */
export async function acknowledgeDeviceWorkflow(account: string, receipt: LocalWorkflowReceipt,
  evidence: { kind: "focus"; at: number } | { kind: "audio"; at: number } | { kind: "reminder"; at: number; reminderId: string } | { kind: "inventory"; at: number; domain: "reminders" | "routines"; count: number }, current: () => boolean, requireLatest = false): Promise<boolean> {
  const h = evidence.kind === "focus" ? receipt.focusAfter : evidence.kind === "audio" ? receipt.audioAfter : evidence.kind === "reminder" ? receipt.reminderAfter : receipt.inventoryAfter;
  if (evidence.kind === "reminder" && !/^[A-Za-z0-9_-]{1,100}$/.test(evidence.reminderId)) return false;
  if (evidence.kind === "inventory" && (receipt.inventoryAfter?.domain !== evidence.domain || !Number.isSafeInteger(evidence.count) || evidence.count < 0 || evidence.count > (evidence.domain === "reminders" ? 100 : 50))) return false;
  if (!h || h.state !== "claimed" || h.claimedAt === undefined || !Number.isSafeInteger(evidence.at) || evidence.at < h.claimedAt || evidence.at >= h.expires || evidence.at > Date.now() || !current()) return false;
  return localTransaction(account, ["meta", "outbox"], "readwrite", tx => {
    const meta = tx.objectStore("meta"), key = WORKFLOW_RECEIPT_PREFIX + receipt.proposalId, row = meta.get(key), profile = meta.get("userProfile");
    const latest = requireLatest ? meta.get(LATEST_WORKFLOW_KEY) : undefined;
    const pending = receipt.steps.map(s => tx.objectStore("outbox").get(s.mutationId));
    let saved = false;
    pending[pending.length - 1].onsuccess = () => { try {
      const live = decodeWorkflowReceipt(row.result?.value, receipt.proposalId);
      const now = Date.now();
      if (evidence.at > now || (evidence.kind !== "focus" && now >= h.expires)) return;
      if ((latest && latest.result?.value !== receipt.proposalId) || !live || JSON.stringify(live) !== JSON.stringify(receipt) || pending.some(r => r.result) || profile.result?.value?.id !== account || !current()) return;
      assertDeviceWritable(account);
      const updated: LocalWorkflowReceipt | null = evidence.kind === "focus" && live.focusAfter ? { ...live, focusAfter: { ...live.focusAfter, state: "started", startedAt: evidence.at } } :
        evidence.kind === "audio" && live.audioAfter ? { ...live, audioAfter: { ...live.audioAfter, state: "acknowledged", acknowledgedAt: evidence.at } } :
        evidence.kind === "reminder" && live.reminderAfter ? { ...live, reminderAfter: { ...live.reminderAfter, state: "acknowledged", acknowledgedAt: evidence.at, reminderId: evidence.reminderId } } :
        evidence.kind === "inventory" && live.inventoryAfter ? { ...live, inventoryAfter: { ...live.inventoryAfter, state: "acknowledged", acknowledgedAt: evidence.at, count: evidence.count } } : null;
      if (!updated) return;
      meta.put({ key, value: updated }); saved = true;
    } catch { tx.abort(); } };
    return () => saved;
  });
}
