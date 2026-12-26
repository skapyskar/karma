import { assertDeviceWritable } from "../activeDeviceClient";
import { claimDeviceWorkflow, acknowledgeDeviceWorkflow } from "./deviceWorkflowAdmission";
import { localTransaction } from "../offline/db";
import { workflowPrerequisitesApplied, decodeWorkflowReceipt, LATEST_WORKFLOW_KEY, WORKFLOW_RECEIPT_PREFIX, type LocalWorkflowReceipt } from "../offline/workflowReceipts";
import { reminderTimeAllowed } from "./reminderPolicy";

export const REMINDER_HANDOFF_GUIDANCE = "Check workflow status and type save reviewed reminder in the active Android app within the original ten-minute review window. This saves a server record only. If its acknowledgement is uncertain, type reconcile reviewed reminder within that same window. After a confirmed save, type schedule reviewed reminder to separately authorize Android scheduling, or reconcile reviewed reminder schedule to check its server receipt.";
export const reservedReminderHandoff = (text: string) => /^(?:please\s+)?(?:save|reconcile|schedule)\s+reviewed\b/i.test(text.trim());
export const explicitReminderHandoff = (text: string) => /^save reviewed reminder[.!]?$/i.test(text.trim());

/** One-shot account-fenced save using the immutable proposal UUID as the API idempotency key.
 * No OS scheduling here; a lost acknowledgement remains uncertain, never blindly replayed. */
export async function saveReviewedReminder(account: string, nonce: string, current: () => boolean, request: typeof fetch = fetch): Promise<string> {
  const uncertain = "The reviewed reminder save could not be durably confirmed. Type reconcile reviewed reminder within the original review window, or check saved reminders before making a new request. This handoff will not be replayed; no Android notification is confirmed.";
  try {
    const receipt = await claimDeviceWorkflow(account, {kind:"reminder", nonce}, current);
    if (!receipt?.reminderAfter) return "No matching ready reminder save. Check workflow status; no reminder request was sent.";
    const h = receipt.reminderAfter;
    const eligible = () => {
      if (!current() || Date.now() >= h.expires) return false;
      try { assertDeviceWritable(account); return true; } catch { return false; }
    };
    if (!eligible() || !reminderTimeAllowed(h.spec.scheduledAt)) return uncertain;
    const response = await request("/api/assistant/reminders", {method:"POST", headers:{"Content-Type":"application/json","X-Karma-Account":account}, body:JSON.stringify({...h.spec,clientRequestId:receipt.proposalId})});
    if (!eligible() || !response.ok) return uncertain;
    const data: unknown = await response.json();
    if (!eligible() || !data || typeof data !== "object" || Array.isArray(data)) return uncertain;
    const record = (data as Record<string, unknown>).reminder;
    if (!record || typeof record !== "object" || Array.isArray(record)) return uncertain;
    const p = record as Record<string, unknown>;
    if (typeof p.id !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(p.id) || p.title !== h.spec.title || p.scheduledAt !== h.spec.scheduledAt || p.timeZone !== h.spec.timeZone || p.taskId !== null || p.repeatDays !== null) return uncertain;
    if (!await acknowledgeDeviceWorkflow(account,receipt,{kind:"reminder",at:Date.now(),reminderId:p.id},eligible) || !eligible()) return uncertain;
    return `Saved reviewed reminder “${h.spec.title}” at ${h.spec.scheduledAt} (UTC). Server save acknowledged and recorded. Android notification scheduling and delivery are not confirmed.`;
  } catch { return uncertain; }
}

export const explicitReminderReconciliation = (text: string) => /^reconcile reviewed reminder[.!]?$/i.test(text.trim());

/** Inspect only an already admitted claim. Recovery cannot create a new effect. */
async function readUncertainReminder(account: string, nonce: string, current: () => boolean): Promise<LocalWorkflowReceipt | null> {
  if (!current()) return null;
  assertDeviceWritable(account);
  return localTransaction(account, ["meta", "outbox"], "readonly", tx => {
    let found: LocalWorkflowReceipt | null = null;
    const meta = tx.objectStore("meta"), latest = meta.get(LATEST_WORKFLOW_KEY), profile = meta.get("userProfile");
    profile.onsuccess = () => {
      const id = latest.result?.value;
      if (!current() || profile.result?.value?.id !== account || typeof id !== "string") return;
      const row = meta.get(WORKFLOW_RECEIPT_PREFIX + id);
      row.onsuccess = () => {
        const receipt = decodeWorkflowReceipt(row.result?.value, id), h = receipt?.reminderAfter;
        if (!receipt || !h || h.state !== "claimed" || h.nonce !== nonce || h.claimedAt === undefined || !workflowPrerequisitesApplied(receipt)) return;
        const pending = receipt.steps.map(s => tx.objectStore("outbox").get(s.mutationId));
        pending[pending.length - 1].onsuccess = () => {
          const now = Date.now();
          if (!current() || pending.some(r => r.result) || now < h.claimedAt! || now >= h.expires) return;
          found = receipt;
        };
      };
    };
    return () => found;
  });
}

/** Recover only positive evidence for the exact original request. A missing
 * record is not evidence of failure; an in-flight POST may still commit. */
export async function reconcileReviewedReminder(account: string, nonce: string, current: () => boolean, request: typeof fetch = fetch): Promise<string> {
  const uncertain = "The reviewed reminder save remains uncertain. No creation request was replayed and no Android notification is confirmed.";
  try {
    const receipt = await readUncertainReminder(account, nonce, current);
    if (!receipt?.reminderAfter) return "No matching uncertain reminder save in the original review window. No reminder request was sent.";
    const h = receipt.reminderAfter;
    const eligible = () => {
      if (!current() || Date.now() >= h.expires) return false;
      try { assertDeviceWritable(account); return true; } catch { return false; }
    };
    if (!eligible()) return uncertain;
    const response = await request(`/api/assistant/reminders?clientRequestId=${encodeURIComponent(receipt.proposalId)}`, {method:"GET", headers:{"X-Karma-Account":account}});
    if (!eligible() || !response.ok) return uncertain;
    const data: unknown = await response.json();
    if (!eligible() || !data || typeof data !== "object" || Array.isArray(data)) return uncertain;
    const record = (data as Record<string, unknown>).reminder;
    if (!record || typeof record !== "object" || Array.isArray(record)) return uncertain;
    const p = record as Record<string, unknown>;
    if (p.clientRequestId !== receipt.proposalId || typeof p.id !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(p.id) || p.title !== h.spec.title || p.scheduledAt !== h.spec.scheduledAt || p.timeZone !== h.spec.timeZone || p.taskId !== null || p.repeatDays !== null || !["PENDING_DELIVERY", "SCHEDULED", "FAILED"].includes(String(p.status))) return uncertain;
    if (!await acknowledgeDeviceWorkflow(account, receipt, {kind:"reminder",at:Date.now(),reminderId:p.id}, eligible, true) || !eligible()) return uncertain;
    return `Reconciled reviewed reminder “${h.spec.title}” at ${h.spec.scheduledAt} (UTC). The original server save is confirmed and recorded; no new reminder was created. Android notification scheduling and delivery are not confirmed.`;
  } catch { return uncertain; }
}
