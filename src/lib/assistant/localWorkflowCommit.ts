import { reminderTimeAllowed } from "./reminderPolicy";
import { assertDeviceWritable } from "../activeDeviceClient";
import { localTransaction, type OutboxMutation } from "../offline/db";
import { projectTasks } from "../offline/taskProjection";
import { appendBackgroundChat, BACKGROUND_CHAT_KEY, decodeBackgroundInbox, type BackgroundChat, type SaveBackgroundResult } from "./backgroundChatJournal";
import { COMPLETION_DRAFT_KEY, decodeCompletionDraft, matchesCompletionProof, type CompletionProof } from "./durableCompletion";
import { AUDIO_PAUSE_SUFFIX, CONFIRMED_CHANGE_SUFFIX, CONFIRMED_CHANGES_SUFFIX, automaticFocusWorkflow, backgroundAutomaticFocusWorkflow, focusWorkflowMinutes, parseLocalWorkflow, workflowFields } from "./localWorkflow";

import { LATEST_WORKFLOW_KEY, WORKFLOW_RECEIPT_PREFIX, type LocalWorkflowReceipt } from "../offline/workflowReceipts";
export { WORKFLOW_RECEIPT_PREFIX };
export type { LocalWorkflowReceipt };
const MAX_RECEIPTS = 4096;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
export const WORKFLOW_QUEUED_REPLY = "Both reviewed edits were queued together on this device. Server synchronization may apply them separately. Ask for workflow status to check each result.";
export const WORKFLOW_SEQUENTIAL_REPLY = "The first reviewed edit was queued. The second will be queued only after the server confirms the first and the second task still matches the review. Ask for workflow status to check each result.";
export const WORKFLOW_READ_REPLY = "The reviewed edit was queued. Ask for workflow status to read the confirmed change after the server acknowledges it. No change is confirmed yet.";
export const WORKFLOW_FOCUS_REPLY = "The reviewed work was queued. After all prerequisite edits receive server confirmation, check workflow status and explicitly start the reviewed Focus timer in Karma, or through authorized background Nova. No timer has started.";
export const WORKFLOW_AUTO_FOCUS_REPLY = "The reviewed work was queued. After all prerequisite edits receive server confirmation, the reviewed Focus timer may start automatically while the Android app is active in this session, within ten minutes. An existing timer will not be replaced. Ask for workflow status; no timer has started.";
export const WORKFLOW_BACKGROUND_AUTO_FOCUS_REPLY = "The reviewed work was queued. After all prerequisite edits receive server confirmation, the reviewed Focus timer may start automatically in the foreground or during an eligible background Nova sync in this session, within ten minutes. An existing timer will not be replaced. Ask for workflow status; no timer has started.";
const REMINDER_SAVE_REPLY = "After all prerequisite edits receive server confirmation, type save reviewed reminder in the active Android app within the original ten-minute review window. No reminder save or notification is confirmed yet.";
const terminalQueuedReply = (command:string) => parseLocalWorkflow(command)?.reminderAfter ? "The reviewed work was queued. " + REMINDER_SAVE_REPLY : / and then list (reminders|routines)$/.test(command) ? `The reviewed work was queued. After all prerequisite edits are confirmed, check workflow status and type read reviewed ${command.endsWith("list reminders") ? "reminders" : "routines"} in the active Android app, within ten minutes of confirmation. No inventory has been read yet.` : command.endsWith(AUDIO_PAUSE_SUFFIX) ? "The reviewed work was queued. After all prerequisite edits are confirmed, check workflow status and type pause reviewed music in the active Android app within ten minutes of confirmation. No playback change is confirmed yet." : backgroundAutomaticFocusWorkflow(command) ? WORKFLOW_BACKGROUND_AUTO_FOCUS_REPLY : automaticFocusWorkflow(command) ? WORKFLOW_AUTO_FOCUS_REPLY : focusWorkflowMinutes(command) ? WORKFLOW_FOCUS_REPLY : command.endsWith(CONFIRMED_CHANGES_SUFFIX) ? "Both reviewed edits were queued locally. Ask for workflow status after both server acknowledgements. No change is confirmed yet." : command.endsWith(CONFIRMED_CHANGE_SUFFIX) ? WORKFLOW_READ_REPLY : /\band then\b/i.test(command) ? WORKFLOW_SEQUENTIAL_REPLY : WORKFLOW_QUEUED_REPLY;
export const workflowQueuedReply = (command:string) => {
  const plan = parseLocalWorkflow(command);
  if (plan?.sequential && (plan.readAfter || plan.focusAfter || plan.audioAfter || plan.inventoryAfter || plan.reminderAfter)) return WORKFLOW_SEQUENTIAL_REPLY + " The terminal action remains gated until both edits are confirmed. " + (plan.readAfter ? "No read result is confirmed yet." : plan.reminderAfter ? REMINDER_SAVE_REPLY : plan.inventoryAfter ? `Type read reviewed ${plan.inventoryAfter} in the active Android app after both confirmations, within the review window.` : plan.audioAfter ? "Type pause reviewed music in the active Android app after both confirmations, within the review window." : plan.automaticFocus ? "The reviewed automatic start remains subject to its original consent and ten-minute review window." : "Use the reviewed Focus handoff within the original review window.");
  return terminalQueuedReply(command);
};
export type WorkflowCommitStatus = SaveBackgroundResult | "receipt_full" | "stale";

/** Pure admission, called using the actual account transaction's snapshot.
 * The queued receipt describes local admission, never server completion. */
export function planWorkflowCommit(account: string, nonce: string, proof: CompletionProof, rawDraft: unknown,
  confirmed: Record<string, unknown>[], pending: OutboxMutation[], last: number, now: number, turnId: string, ids: string[]) {
  if (!UUID.test(turnId) || (ids.length !== 1 && ids.length !== 2) || new Set(ids).size !== ids.length || !ids.every(id => UUID.test(id)) ||
      !Number.isSafeInteger(last) || last < 0 || !Number.isSafeInteger(now) || now <= 0 || Math.max(now,last+1) >= Number.MAX_SAFE_INTEGER) return null;
  const draft = decodeCompletionDraft(rawDraft,nonce,now);
  if (!draft || draft.plan.kind !== "workflow" || !draft.proof.targets || ids.length !== draft.plan.steps.length || !matchesCompletionProof(draft,proof)) return null;
  if (draft.plan.reminderAfter && !reminderTimeAllowed(draft.plan.reminderAfter.scheduledAt, now)) return null;
  const targetIds = new Set(draft.proof.targets.map(t => t.taskId));
  if (draft.proof.targets.some(t => !confirmed.some(row => row.id === t.taskId && row.userId === account))) return null;
  if (pending.some(m => targetIds.has(m.entityId ?? "") || targetIds.has(String(m.payload.instanceId ?? "")) || targetIds.has(String(m.payload.taskId ?? "")) || ids.includes(m.clientMutationId))) return null;
  const changes = workflowFields(draft.plan,draft.proof.targets,projectTasks(confirmed,[...pending].sort((a,b)=>a.createdAt-b.createdAt),account),new Date(now));
  if (!changes) return null;
  const queuedAt = Math.max(now,last+1);
  const mutations: OutboxMutation[] = changes.map(({target,fields},i)=>({clientMutationId:ids[i],operation:"UPDATE_TASK",entityType:"TASK",entityId:target.taskId,workflowProposalId:proof.proposalId,
    payload:{taskId:target.taskId,expectedVersion:target.version,...fields,timeZone:Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"},createdAt:queuedAt+i,retries:0}));
  const receipt: LocalWorkflowReceipt = {proposalId:proof.proposalId,turnId,queuedAt,...(changes.length===2 && (draft.plan.readAfter || draft.plan.focusAfter || draft.plan.audioAfter || draft.plan.inventoryAfter || draft.plan.reminderAfter) && {terminalAfterAll:true as const}),...(draft.plan.readAfter && {readAfter:draft.plan.readAfter}),...(draft.plan.reminderAfter && {reminderAfter:{spec:draft.plan.reminderAfter,nonce,expires:now+600_000,state:"waiting" as const}}),...(draft.plan.inventoryAfter && {inventoryAfter:{domain:draft.plan.inventoryAfter,nonce,expires:now+600_000,state:"waiting" as const}}),...(draft.plan.audioAfter && {audioAfter:{action:draft.plan.audioAfter,nonce,expires:now+600_000,state:"waiting" as const}}),...(draft.plan.focusAfter && {focusAfter:{minutes:draft.plan.focusAfter,nonce,expires:now+600_000,state:"waiting" as const,...(draft.plan.automaticFocus && {automatic:true as const}),...(draft.plan.backgroundAutomaticFocus && {backgroundAutomatic:true as const})}}),...(draft.plan.sequential && {dependency:"after_first_applied" as const, release:"waiting" as const}),steps:changes.map(({target},i)=>({taskId:target.taskId,mutationId:ids[i],expectedVersion:target.version,reviewedPayload:mutations[i].payload,label:target.title}))};
  return {mutations:draft.plan.sequential ? mutations.slice(0,1) : mutations,receipt};
}

/** Same draft key, account DB, outbox order and local projection used by the
 * existing action system. A successful IDB commit consumes the approval,
 * queues all independent edits or only the first sequential edit, stores per-step IDs and (if background) the
 * corresponding chat. No network request or additional scheduler here. */
export async function commitReviewedWorkflow(account: string, nonce: string, proof: CompletionProof, turnId: string,
  current: () => boolean, chat?: BackgroundChat): Promise<WorkflowCommitStatus> {
  if (!current()) return "binding_mismatch";
  if (!proof || !UUID.test(proof.proposalId) || !UUID.test(turnId) || (chat && chat.id !== turnId)) return "journal_invalid";
  try {
    assertDeviceWritable(account);
    const countTargets = proof.targets?.length;
    if (countTargets !== 1 && countTargets !== 2) return "journal_invalid";
    const ids = Array.from({length:countTargets},()=>crypto.randomUUID());
    return await localTransaction<WorkflowCommitStatus>(account,["meta","tasks","outbox"],"readwrite",tx=>{
      const meta=tx.objectStore("meta"), outbox=tx.objectStore("outbox"), draft=meta.get(COMPLETION_DRAFT_KEY);
      const receiptKey=WORKFLOW_RECEIPT_PREFIX+proof.proposalId, receipt=meta.get(receiptKey);
      const count=meta.count(IDBKeyRange.bound(WORKFLOW_RECEIPT_PREFIX,WORKFLOW_RECEIPT_PREFIX+"\uffff"));
      const profile=meta.get("userProfile"), sequence=meta.get("lastEnqueuedAt"), since=meta.get("offlineSince");
      const inbox=chat ? meta.get(BACKGROUND_CHAT_KEY) : null;
      const tasks=tx.objectStore("tasks").getAll(), pending=outbox.getAll();
      let status:WorkflowCommitStatus="journal_invalid";
      pending.onsuccess=()=>{
        try {
          if (!current() || profile.result?.value?.id!==account) {status="binding_mismatch";return;}
          assertDeviceWritable(account);
          if (receipt.result!==undefined) {status="duplicate";return;}
          if (count.result>=MAX_RECEIPTS) {status="receipt_full";return;}
          const plan=planWorkflowCommit(account,nonce,proof,draft.result?.value,tasks.result,pending.result,Number(sequence.result?.value??0),Date.now(),turnId,ids);
          if (!plan) {status="stale";return;}
          if (chat && inbox) {
            const box=decodeBackgroundInbox(inbox.result?.value);
            if (!box) return;
            const next=appendBackgroundChat(box,chat);
            if (next.status!=="saved") {status=next.status;return;}
            if (!current()) {status="binding_mismatch";return;}
            meta.put({key:BACKGROUND_CHAT_KEY,value:next.inbox});
          }
          if (!current()) {tx.abort();return;}
          for (const mutation of plan.mutations) outbox.add(mutation);
          meta.put({key:"lastEnqueuedAt",value:plan.mutations[plan.mutations.length-1].createdAt});
          if (!since.result?.value) meta.put({key:"offlineSince",value:plan.receipt.queuedAt});
          meta.add({key:receiptKey,value:plan.receipt});
          meta.put({key:LATEST_WORKFLOW_KEY,value:proof.proposalId});
          meta.delete(COMPLETION_DRAFT_KEY);
          status="saved";
        } catch {tx.abort();}
      };
      return ()=>status;
    });
  } catch {return current()?"journal_invalid":"binding_mismatch";}
}
