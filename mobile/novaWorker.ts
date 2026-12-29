import { reservedOfflineTaskCommand } from "../src/lib/assistant/localCommands";
import { reservedTaskGraph, TASK_GRAPH_GUIDANCE } from "../src/lib/assistant/localTaskGraph";
import { reservedInventoryGraph, INVENTORY_GRAPH_GUIDANCE } from "../src/lib/assistant/localInventoryGraph";
import { reservedReviewedRoutine, REVIEWED_ROUTINE_GUIDANCE } from "../src/lib/assistant/reviewedRoutineHandoff";
import { reservedReminderHandoff, REMINDER_HANDOFF_GUIDANCE } from "../src/lib/assistant/reminderWorkflowHandoff";
import { reservedInventoryHandoff, INVENTORY_HANDOFF_GUIDANCE } from "../src/lib/assistant/inventoryWorkflowHandoff";
import { reservedAudioHandoff, AUDIO_HANDOFF_GUIDANCE } from "../src/lib/assistant/audioWorkflowHandoff";
import { reservedWorkflowCancellation, workflowCancellationGuidance } from "../src/lib/assistant/workflowCancellation";
import { inspectBoundAutomaticFocus, executeWorkerAutomaticFocus } from "../src/lib/assistant/workerAutomaticFocus";
import { createFocusAlarmPort, type FocusAlarmOperation } from "../src/lib/assistant/focusAlarmPort";
import { reservedFocusHandoff } from "../src/lib/assistant/focusWorkflowHandoff";
import { executeWorkerReviewedFocus, inspectWorkerReviewedFocus, executeWorkerFocus, workerFocusCommand } from "../src/lib/assistant/workerFocusCommand";
import { executeAccountFocus } from "../src/lib/assistant/focusAuthority";
import { isWorkflowEnvelope, localWorkflowCandidate, parseLocalWorkflow } from "../src/lib/assistant/localWorkflow";
import { commitReviewedWorkflow, workflowQueuedReply } from "../src/lib/assistant/localWorkflowCommit";
import { batchCommand, isBatchEnvelope, parseReviewedBatch, reviewedBatchCandidate } from "../src/lib/assistant/compoundEdit";
import { actionPlannerQuestion, backgroundActionToProposal, compoundActionCandidate } from "../src/lib/assistant/backgroundActionPlan";
import { namedActionCommand, parseNamedAction, reviewActionRequest, resolveNamedAction } from "../src/lib/assistant/namedAction";
import { explicitAIQuestion, sameCompletionTarget, type CompletionTarget } from "../src/lib/assistant/namedCompletion";
import { completionControl, completionDrafts, type CompletionProof } from "../src/lib/assistant/durableCompletion";
import { controlWorkerCompletion, prepareWorkerCompletion } from "../src/lib/assistant/workerCompletionProposal";
import { cleanSpokenText } from "../src/lib/voice/spokenSummary";
import { bindWorkerTextContext } from "../src/lib/assistant/workerTextContext";
import { saveWorkerText } from "../src/lib/assistant/workerTextSave";
import { isRecitationCommand } from "../src/lib/voice/recitation";
import { executeWorkerRecitation } from "../src/lib/assistant/workerRecitation";
import { bindWorkerSnapshot, inspectWorkerReadiness, restoreWorkerIdentity } from "../src/lib/assistant/workerReadiness";
import { executeWorkerCreate, executeWorkerMutation, commitWorkerCreate, offlineTaskCommand, isWorkerCreateCandidate, isWorkerMutationCandidate } from "../src/lib/assistant/workerCreateCommand";
import { executeWorkerRead } from "../src/lib/assistant/workerReadCommand";
import { executeWorkerSync } from "../src/lib/offline/workerSync";
import { getOfflineSnapshot, getSyncStatus, synchronizeNow, BACKGROUND_PULL_REQUIRED, type SyncResponse } from "../src/lib/offline/syncEngine";
import { makeBackgroundChat, BACKGROUND_CHAT_SIGNAL, saveBackgroundChat, readBackgroundChats, groupBackgroundTurn, type BackgroundChat } from "../src/lib/assistant/backgroundChatJournal";
import { readLatestWorkflowStatus } from "../src/lib/offline/workflowReceipts";
import { getOutbox, getMeta } from "../src/lib/offline/db";

// No React or generic native network access. Sync has a mode-scoped two-route native bridge.
const host = globalThis as typeof globalThis & {
  NovaWorkerResult: { complete: (token: string, payload: string) => void; mutationAllowed: (token: string, account: string) => boolean;
    focusAlarm: (token:string,account:string,nonce:string,operation:FocusAlarmOperation,alarmToken:string,deadline:number)=>string;
    syncAllowed: (token: string, account: string, nonce: string) => boolean;
    syncRequest: (token: string, account: string, nonce: string, id: string, path: string, method: string, body: string) => void };
  __novaSyncReply: (id: string, status: number, body: string, error: string) => void;
  __novaRun: (token: string, scope: string, mode: string, transcript: string, turnId: string, account: string, answer: string, conversationId: string) => void;
};
/** Scoped worker adapter; only the native grant can authorize it. */
export function workerFocusAlarmPort(requestToken:string,account:string,nonce:string,current:()=>boolean) {
  return createFocusAlarmPort(current,async(operation,alarmToken,deadline)=>host.NovaWorkerResult.focusAlarm(requestToken,account,nonce,operation,alarmToken,deadline));
}
let pendingSyncReply: { id: string; resolve: (value: SyncResponse) => void; reject: (reason: Error) => void } | null = null;
host.__novaSyncReply = (id, status, body, error) => {
  if (!pendingSyncReply || pendingSyncReply.id !== id) return;
  const pending = pendingSyncReply; pendingSyncReply = null;
  if (error || status < 100 || status > 599) pending.reject(new Error(error || "Invalid background sync response"));
  else pending.resolve({ status, ok: status >= 200 && status < 300, json: async () => JSON.parse(body) });
};
host.__novaRun = (token, scope, mode, transcript, turnId, account, answer, conversationId) => {
  const finish = (result: object) => {
    const reply = result as { status?: string; text?: unknown };
    const spokenText = (reply.status === "read_complete" || reply.status === "create_complete") && typeof reply.text === "string"
      ? cleanSpokenText(reply.text, Infinity) : "";
    host.NovaWorkerResult.complete(token, JSON.stringify(spokenText && spokenText.length <= 5000 ? { ...result, spokenText } : result));
  };
  // Dedicated native-only offline mode: never enters the generic mutation, Focus,
  // completion, provider, or synchronization dispatch paths.
  if (mode === "create_offline") {
    const command = offlineTaskCommand(transcript);
    if (!command || !account || answer) { finish({status:"unsupported"}); return; }
    void executeWorkerCreate(scope, command, turnId, localStorage, {
      readSnapshot: getOfflineSnapshot, readSync: getSyncStatus, readOutbox: getOutbox,
    }, async (id, current, plan) => {
      const saved = await commitWorkerCreate(id, current, {...plan, chat:groupBackgroundTurn(plan.chat, conversationId)});
      if (saved === "saved" && current()) { try { localStorage.setItem(BACKGROUND_CHAT_SIGNAL, plan.chat.id); } catch { /* Import on resume. */ } }
      return saved;
    }, {account, current:()=>host.NovaWorkerResult.mutationAllowed(token,account)}).then(finish,()=>finish({status:"command_failed"}));
    return;
  }
  if (reservedOfflineTaskCommand(transcript)) { finish({status:"unsupported"}); return; }
  // This control is intentionally foreground-only; no provider or write grant.
  if (reservedReminderHandoff(transcript)) {
    finish(mode === "dispatch_read" ? {status:"read_complete",text:REMINDER_HANDOFF_GUIDANCE} : {status:"command_failed"});
    return;
  }
  if (reservedTaskGraph(transcript)) {
    finish(mode === "dispatch_read" ? {status:"read_complete",text:TASK_GRAPH_GUIDANCE} : {status:"command_failed"});
    return;
  }
  if (reservedInventoryGraph(transcript)) {
    finish(mode === "dispatch_read" ? {status:"read_complete",text:INVENTORY_GRAPH_GUIDANCE} : {status:"command_failed"});
    return;
  }
  if (reservedReviewedRoutine(transcript)) {
    finish(mode === "dispatch_read" ? {status:"read_complete",text:REVIEWED_ROUTINE_GUIDANCE} : {status:"command_failed"});
    return;
  }
  if (reservedInventoryHandoff(transcript)) {
    finish(mode === "dispatch_read" ? {status:"read_complete",text:INVENTORY_HANDOFF_GUIDANCE} : {status:"command_failed"});
    return;
  }
  if (reservedAudioHandoff(transcript)) {
    finish(mode === "dispatch_read" ? {status:"read_complete",text:AUDIO_HANDOFF_GUIDANCE} : {status:"command_failed"});
    return;
  }
  if (reservedWorkflowCancellation(transcript)) {
    finish(mode === "dispatch_read" ? {status:"read_complete",text:workflowCancellationGuidance(transcript)} : {status:"command_failed"});
    return;
  }
  const explicit = mode === "dispatch_read" ? explicitAIQuestion(transcript) : null;
  const review = mode === "dispatch_read" ? reviewActionRequest(transcript) : null;
  const batchInput = review ?? explicit ?? transcript;
  const workflow = mode === "dispatch_read" && !isWorkflowEnvelope(transcript) ? parseLocalWorkflow(batchInput) : null;
  const batchRequest = mode === "dispatch_read" && (!isBatchEnvelope(transcript) || review !== null || explicit !== null) && (localWorkflowCandidate(batchInput) || reviewedBatchCandidate(batchInput) || compoundActionCandidate(batchInput));
  const batch = batchRequest ? parseReviewedBatch(batchInput) : null;
  const actionQuestion = mode === "dispatch_read" && !batch && !workflow ? actionPlannerQuestion(transcript) : null;
  const structured = mode === "completion_prepare" && answer.startsWith("{");
  // Never trust a provider's command string. Rebind the typed proposal to the
  // original transcript before entering the same read-only proposal path.
  const planned = structured ? backgroundActionToProposal(answer, reviewActionRequest(transcript) ?? explicitAIQuestion(transcript) ?? transcript) : null;
  const proposalCommand = mode === "completion_prepare" ? structured ? planned ? planned.kind === "workflow" ? planned.command : namedActionCommand(planned) : "" : answer :
    workflow ? workflow.command : actionQuestion !== null ? null : batchRequest ? (batch ? batchCommand(batch) : "") : review !== null ? review : explicit && parseNamedAction(explicit) ? explicit : null;
  let confirmedTarget: CompletionTarget | undefined;
  let proof: CompletionProof | undefined;
  if (mode === "create_authorized" && answer && !reservedFocusHandoff(transcript)) {
    try { proof = JSON.parse(answer) as CompletionProof; confirmedTarget = proof.target; }
    catch { finish({ status: "command_failed" }); return; }
    if (!proof?.proposalId || proof.command !== transcript || !confirmedTarget || typeof confirmedTarget.taskId !== "string" || !(isWorkerMutationCandidate(transcript) || isWorkflowEnvelope(transcript) && !!parseLocalWorkflow(transcript))) { finish({ status: "command_failed" }); return; }
  }
  const saveProposalChat = async (id: string, current: () => boolean, chat: BackgroundChat) => {
    const saved = await saveBackgroundChat(id, current, groupBackgroundTurn(chat, conversationId));
    if (saved === "saved" && current()) { try { localStorage.setItem(BACKGROUND_CHAT_SIGNAL, chat.id); } catch { /* Import on resume. */ } }
    return saved;
  };
  const control = mode === "dispatch_read" ? completionControl(transcript) : null;
  async function run() {
    if (mode === "automatic_focus") {
      return executeWorkerAutomaticFocus(scope,answer,localStorage,getOfflineSnapshot,{
        account,current:()=>host.NovaWorkerResult.mutationAllowed(token,account),
        alarmPort:(nonce,current)=>workerFocusAlarmPort(token,account,nonce,current),
      });
    }
    if (reservedFocusHandoff(transcript)) {
      if (mode === "dispatch_read") return inspectWorkerReviewedFocus(scope,transcript,localStorage,getOfflineSnapshot,Date.now,true);
      if (mode === "create_authorized") {
        const result=await executeWorkerReviewedFocus(scope,transcript,turnId,conversationId,answer,localStorage,getOfflineSnapshot,
          {account,current:()=>host.NovaWorkerResult.mutationAllowed(token,account),alarmPort:(nonce,current)=>workerFocusAlarmPort(token,account,nonce,current)});
        if (result.status==="create_complete") {
          try {localStorage.setItem(BACKGROUND_CHAT_SIGNAL,turnId);} catch { /* Import on resume. */ }
        }
        return result;
      }
      if (mode === "create_probe") return {status:"unsupported"};
    }
    // Reuse the existing one-use native grant; the read classifier has no write path.
    // Never interpret a workflow proof or synthetic create probe as a Focus grant.
    if (workerFocusCommand(transcript)) {
      if (mode === "dispatch_read") return {status:"create_candidate"};
      if (mode === "create_authorized" && !answer) {
        const result=await executeWorkerFocus(scope,transcript,turnId,conversationId,localStorage,getOfflineSnapshot,
          {account,current:()=>host.NovaWorkerResult.mutationAllowed(token,account),alarmPort:(nonce,current)=>workerFocusAlarmPort(token,account,nonce,current)});
        if (result.status==="create_complete") {
          try {localStorage.setItem(BACKGROUND_CHAT_SIGNAL,turnId);} catch { /* Import on next resume. */ }
        }
        return result;
      }
      if (mode === "create_authorized" || mode === "create_probe") return {status:"unsupported"};
    }
    // Native dispatch of an internal workflow envelope is classification only.
    // No effect is reachable without the exact durable proof and native grant.
    if (mode === "dispatch_read" && isWorkflowEnvelope(transcript)) return {status:parseLocalWorkflow(transcript)?"create_candidate":"command_failed"};
    if (mode === "create_authorized" && isWorkflowEnvelope(transcript) && !proof) return {status:"command_failed"};
    if (proof) {
      const binding = await bindWorkerSnapshot(scope, localStorage, getOfflineSnapshot);
      if (binding.status !== "bound" || binding.account !== account) return { status: "binding_mismatch" };
      const current = () => binding.current() && host.NovaWorkerResult.mutationAllowed(token, account);
      if (isWorkflowEnvelope(transcript)) {
        const reply=workflowQueuedReply(proof.command);
        const chat=makeBackgroundChat(turnId,"Confirm action",reply);
        if (!chat) return {status:"command_failed"};
        const saved=await commitReviewedWorkflow(account,binding.nonce,proof,turnId,current,groupBackgroundTurn(chat,conversationId));
        if (!current()) return {status:"binding_mismatch"};
        if (saved==="saved") {
          try {localStorage.setItem(BACKGROUND_CHAT_SIGNAL,chat.id);} catch { /* Import on resume. */ }
          return {status:"create_complete",text:reply};
        }
        return saved==="stale" ? {status:"command_failed",text:"The workflow expired or a task changed. Review the affected tasks before trying again."} : {status:saved};
      }
      const claimed = await completionDrafts.claim(account, binding.nonce, proof, current);
      if (!claimed || claimed.plan.kind === "workflow" || !current()) return { status: "command_failed", text: "That action proposal expired or was already consumed. Check the task before requesting a new proposal." };
      const resolved = resolveNamedAction(claimed.plan, binding.snapshot.tasks);
      if (!("target" in resolved) || !sameCompletionTarget(claimed.proof.target, resolved.target)) return { status: "command_failed", text: "The proposed entry changed. Request a fresh action proposal. Nothing changed." };
    }
    if (actionQuestion !== null) {
      const binding = await bindWorkerSnapshot(scope, localStorage, getOfflineSnapshot);
      if (binding.status !== "bound") return binding;
      // A new explicit planning attempt supersedes an older saved proposal.
      await completionDrafts.discard(binding.account, binding.nonce, binding.current);
      return { status: binding.current() ? "action_plan_candidate" : "binding_mismatch" };
    }
    const operation = mode === "sync_outbox" ? executeWorkerSync(scope, localStorage, getOfflineSnapshot, getOutbox, id => getMeta<boolean>(id, BACKGROUND_PULL_REQUIRED), synchronizeNow, {
      allowed: (id, nonce) => host.NovaWorkerResult.syncAllowed(token, id, nonce),
      request: (id, nonce, path, init) => new Promise<SyncResponse>((resolve, reject) => {
        if (pendingSyncReply) { reject(new Error("Background sync request already in flight")); return; }
        const body = typeof init?.body === "string" ? init.body : "";
        if (body.length > 256 * 1024) { reject(new Error("Karma background sync payload too large")); return; }
        const requestId = crypto.randomUUID();
        pendingSyncReply = { id: requestId, resolve, reject };
        try { host.NovaWorkerResult.syncRequest(token, id, nonce, requestId, path, init?.method ?? "GET", body); }
        catch { pendingSyncReply = null; reject(new Error("Karma background network request failed")); }
      }),
    }, inspectBoundAutomaticFocus) : control ? controlWorkerCompletion(scope, transcript, control, turnId, localStorage, getOfflineSnapshot, saveProposalChat) :
      proposalCommand !== null ? prepareWorkerCompletion(scope, transcript, proposalCommand, turnId, localStorage, getOfflineSnapshot, saveProposalChat, completionDrafts, structured ? (id => id === account && host.NovaWorkerResult.mutationAllowed(token, account)) : undefined) : mode === "inspect" ? inspectWorkerReadiness(scope, localStorage, getOfflineSnapshot) :
      mode === "text_save" ? saveWorkerText(scope, transcript, turnId, answer, localStorage, getOfflineSnapshot,
        { account, current: () => host.NovaWorkerResult.mutationAllowed(token, account) }, async (id, current, chat) => {
          const saved = await saveBackgroundChat(id, current, groupBackgroundTurn(chat, conversationId));
          if (saved === "saved" && current()) {
            try { localStorage.setItem(BACKGROUND_CHAT_SIGNAL, chat.id); } catch { /* Import on next resume. */ }
          }
          return saved;
        }) :
      mode === "bind_text_context" ? bindWorkerTextContext(scope, localStorage, getOfflineSnapshot, readBackgroundChats) :
      mode === "bind" ? restoreWorkerIdentity(scope, localStorage, getOfflineSnapshot) :
      mode === "dispatch_read" && isRecitationCommand(transcript) ? executeWorkerRecitation(scope, transcript, localStorage, getOfflineSnapshot, readBackgroundChats) :
      mode === "dispatch_read" && (isWorkerCreateCandidate(transcript) || isWorkerMutationCandidate(transcript)) ? Promise.resolve({ status: "create_candidate" }) :
      (mode === "create_probe" || mode === "create_authorized") ? (mode === "create_authorized" && isWorkerMutationCandidate(transcript) ? executeWorkerMutation : executeWorkerCreate)(scope, transcript, turnId, localStorage, {
        readSnapshot: getOfflineSnapshot, readSync: getSyncStatus, readOutbox: getOutbox,
      }, async (id, current, plan) => {
        const saved = await commitWorkerCreate(id, current, { ...plan, chat: groupBackgroundTurn(plan.chat, conversationId) });
        if (saved === "saved" && current()) {
          try { localStorage.setItem(BACKGROUND_CHAT_SIGNAL, plan.chat.id); } catch { /* Import on next resume. */ }
        }
        return saved;
      }, mode === "create_authorized" ? { account, current: () => host.NovaWorkerResult.mutationAllowed(token, account) } : undefined, confirmedTarget) :
      (mode === "read" || mode === "read_chat" || mode === "dispatch_read") ? executeWorkerRead(scope, transcript, localStorage, {
        readSnapshot: getOfflineSnapshot, readSync: getSyncStatus, readOutbox: getOutbox, readWorkflowStatus: readLatestWorkflowStatus,
        readFocus: (account, current) => executeAccountFocus(account, {kind:"status"}, current),
      }, mode !== "read" ? { id: turnId, save: async (account, current, chat) => {
        const saved = await saveBackgroundChat(account, current, groupBackgroundTurn(chat, conversationId));
        // Wake up an already mounted UI; the durable inbox remains authoritative.
        if (saved === "saved" && current()) {
          try { localStorage.setItem(BACKGROUND_CHAT_SIGNAL, chat.id); } catch { /* Import on next resume. */ }
        }
        return saved;
      } } : undefined) : Promise.resolve({ status: "invalid_reply" });
    return operation;
  }
  void run().then(finish, () => finish({ status: "storage_failed" }));
};
