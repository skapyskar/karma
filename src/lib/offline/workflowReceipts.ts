import { validReviewedScheduleIds } from "../assistant/reminderNotificationIds";
export { REVIEWED_REMINDER_ID_MIN, REVIEWED_REMINDER_ID_MAX, validReviewedScheduleIds } from "../assistant/reminderNotificationIds";
import { LOCAL_GRAPH_PREFIX, LOCAL_GRAPH_ARCHIVE_PREFIX, localGraphRowValue, selectLocalGraphJournal, decodeLocalGraphJournal, type LocalGraphJournal } from "../assistant/localGraphJournal";
import { dependencyClosed, dependencyEvidence, type DependencyEvidence } from "../assistant/dependencyGraph";
import { validReviewedReminder, type ReviewedReminder } from "../assistant/reviewedReminderSpec";
import { localTransaction, type OutboxMutation } from "./db";
import { projectTasks } from "./taskProjection";

export const WORKFLOW_RECEIPT_PREFIX = "nova.local-workflow.v1:";
export const LATEST_WORKFLOW_KEY = "nova.local-workflow.latest.v1";
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const integer = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
export type WorkflowOutcome = { status: "applied"; version: number } | { status: "conflict" | "rejected" | "uncertain" };
export type WorkflowReceiptStep = {taskId:string; mutationId:string; expectedVersion:number; reviewedPayload?:Record<string,unknown>; label?:string; outcome?:WorkflowOutcome; resolution?:"discarded"|"reapplied_separately"};
export type FocusHandoff = {minutes:number; nonce:string; expires:number; state:"waiting"|"claimed"|"started"|"cancelled"; claimedAt?:number; startedAt?:number; automatic?:true; backgroundAutomatic?:true; autoBlocked?:true};
export type AudioHandoff = {action:"pause_music"; nonce:string; expires:number; state:"waiting"|"claimed"|"acknowledged"|"cancelled"; claimedAt?:number; acknowledgedAt?:number};
export type InventoryHandoff = {domain:"reminders"|"routines"; nonce:string; expires:number; state:"waiting"|"claimed"|"acknowledged"|"cancelled"; claimedAt?:number; acknowledgedAt?:number; count?:number};
export type ReminderScheduleReceipt = {state:"claimed"|"accepted"|"recorded"; deviceId:string; notificationIds:[number,number]; claimedAt:number; acceptedAt?:number; recordedAt?:number};
export type ReminderHandoff = {spec:ReviewedReminder; nonce:string; expires:number; state:"waiting"|"claimed"|"acknowledged"|"cancelled"; claimedAt?:number; acknowledgedAt?:number; reminderId?:string; schedule?:ReminderScheduleReceipt};
export type LocalWorkflowReceipt = { proposalId:string; turnId:string; queuedAt:number; steps:WorkflowReceiptStep[]; graphNode?:{nodeId:string; token:string}; terminalAfterAll?:true; readAfter?:"confirmed_change"; focusAfter?:FocusHandoff; audioAfter?:AudioHandoff; inventoryAfter?:InventoryHandoff; reminderAfter?:ReminderHandoff; dependency?:"after_first_applied"; release?:"waiting"|"queued"|"blocked"|"cancelled" };
export type WorkflowAck = { clientMutationId:string; status:"APPLIED"|"CONFLICT"|"REJECTED"; data?:unknown; error?:string };
export type WorkflowStepState = "pending"|"applied"|"conflict"|"rejected"|"uncertain"|"waiting"|"blocked"|"ready"|"device_started"|"device_acknowledged"|"cancelled";
export type WorkflowStatus = { steps:Array<{label:string; state:WorkflowStepState; resolution?:WorkflowReceiptStep["resolution"]}>; complete:boolean; confirmedChange?:string; readAfter?:true; focusAfter?:number; audioAfter?:true; inventoryAfter?:InventoryHandoff["domain"]; inventoryCount?:number; reminderAfter?:true; reminderSchedule?:ReminderScheduleReceipt["state"]; automaticFocus?:true; backgroundAutomaticFocus?:true; autoBlocked?:true };

function validReminderSchedule(raw:unknown, acknowledgedAt:number, expires:number):raw is ReminderScheduleReceipt {
  if(!object(raw) || !["claimed","accepted","recorded"].includes(String(raw.state)) || typeof raw.deviceId!=="string" || !UUID.test(raw.deviceId) || !validReviewedScheduleIds(raw.notificationIds) || !integer(raw.claimedAt) || raw.claimedAt<acknowledgedAt || raw.claimedAt>=expires || Object.keys(raw).some(k=>!["state","deviceId","notificationIds","claimedAt","acceptedAt","recordedAt"].includes(k))) return false;
  if(raw.state==="claimed") return raw.acceptedAt===undefined && raw.recordedAt===undefined;
  if(!integer(raw.acceptedAt) || raw.acceptedAt<raw.claimedAt || raw.acceptedAt>=expires) return false;
  return raw.state==="accepted" ? raw.recordedAt===undefined : integer(raw.recordedAt) && raw.recordedAt>=raw.acceptedAt && raw.recordedAt<expires;
}

function validReviewedPayload(value:unknown, taskId:string, version:number):value is Record<string,unknown> {
  if(!object(value) || value.taskId!==taskId || value.expectedVersion!==version || typeof value.timeZone!=="string" || !value.timeZone || value.timeZone.length>100) return false;
  const fields=Object.keys(value).filter(k=>!["taskId","expectedVersion","timeZone"].includes(k)).sort().join(",");
  return fields==="title" ? typeof value.title==="string" && value.title.trim()===value.title && value.title.length>0 && value.title.length<=200 :
    fields==="tier" ? typeof value.tier==="string" && /^[SABC]$/.test(value.tier) :
    fields==="scheduledDate,type" && value.type==="DAILY" && typeof value.scheduledDate==="string" && /^\d{4}-\d{2}-\d{2}$/.test(value.scheduledDate) && Number.isFinite(Date.parse(value.scheduledDate));
}
function samePayload(a:Record<string,unknown>,b:Record<string,unknown>) {
  const canonical=(p:Record<string,unknown>)=>JSON.stringify(Object.keys(p).sort().map(k=>[k,p[k]]));
  return canonical(a)===canonical(b);
}
export function decodeWorkflowReceipt(raw: unknown, proposalId: string): LocalWorkflowReceipt | null {
  if (!UUID.test(proposalId) || !object(raw) || raw.proposalId!==proposalId || typeof raw.turnId!=="string" || !UUID.test(raw.turnId) || !integer(raw.queuedAt) || !Array.isArray(raw.steps) || raw.steps.length!==(raw.graphNode!==undefined ? 1 : (raw.readAfter==="confirmed_change" || raw.focusAfter!==undefined || raw.audioAfter!==undefined || raw.inventoryAfter!==undefined || raw.reminderAfter!==undefined) && raw.terminalAfterAll!==true ? 1 : 2)) return null;
  if(raw.terminalAfterAll!==undefined && (raw.terminalAfterAll!==true || (raw.readAfter!=="confirmed_change" && raw.focusAfter===undefined && raw.audioAfter===undefined && raw.inventoryAfter===undefined && raw.reminderAfter===undefined))) return null;
  const steps:WorkflowReceiptStep[]=[];
  for(const s of raw.steps) {
    if(!object(s) || typeof s.taskId!=="string" || !s.taskId || typeof s.mutationId!=="string" || !UUID.test(s.mutationId) || !integer(s.expectedVersion) || (s.label!==undefined && (typeof s.label!=="string" || !s.label || s.label.length>200))) return null;
    if(s.reviewedPayload!==undefined && !validReviewedPayload(s.reviewedPayload,s.taskId,s.expectedVersion)) return null;
    const o=s.outcome;
    if(o!==undefined && (!s.reviewedPayload || !object(o) || (o.status!=="applied" && o.status!=="conflict" && o.status!=="rejected" && o.status!=="uncertain") || (o.status==="applied" && o.version!==s.expectedVersion+1))) return null;
    if(s.resolution!==undefined && ((s.resolution!=="discarded" && s.resolution!=="reapplied_separately") || !object(o) || (o.status!=="conflict" && o.status!=="rejected" && o.status!=="uncertain") || (s.resolution==="reapplied_separately" && o.status!=="conflict"))) return null;
    steps.push(s as WorkflowReceiptStep);
  }
  if(new Set(steps.map(s=>s.taskId)).size!==steps.length || new Set(steps.map(s=>s.mutationId)).size!==steps.length) return null;
  // Graph-owned, single-node mutations use the existing sync receipt format,
  // but cannot be interpreted as a legacy terminal handoff.
  if(raw.graphNode!==undefined) {
    const g=raw.graphNode, step=steps[0];
    if(!object(g) || Object.keys(g).sort().join(",")!=="nodeId,token" || typeof g.nodeId!=="string" || !/^[A-Za-z0-9_-]{1,64}$/.test(g.nodeId) || typeof g.token!=="string" || !UUID.test(g.token) ||
      Object.keys(raw).some(k=>!["proposalId","turnId","queuedAt","steps","graphNode"].includes(k)) || step.mutationId!==proposalId || !step.label || !step.reviewedPayload || typeof step.reviewedPayload.tier!=="string") return null;
    return {proposalId,turnId:raw.turnId,queuedAt:raw.queuedAt,steps,graphNode:{nodeId:g.nodeId,token:g.token}};
  }
  // A terminal capability may follow an ordered pair, but only a released
  // second step can contribute authoritative completion evidence.
  let dependency: Pick<LocalWorkflowReceipt,"dependency"|"release"> = {};
  if(raw.dependency!==undefined || raw.release!==undefined) {
    if(steps.length!==2 || raw.dependency!=="after_first_applied" || !steps.every(s=>s.reviewedPayload && s.label) ||
        (raw.release!=="waiting" && raw.release!=="queued" && raw.release!=="blocked" && raw.release!=="cancelled")) return null;
    if(raw.release==="waiting" && (steps[0].outcome || steps[1].outcome) ||
        raw.release==="queued" && steps[0].outcome?.status!=="applied" ||
        raw.release==="blocked" && (!steps[0].outcome || steps[1].outcome) ||
        raw.release==="cancelled" && steps[1].outcome) return null;
    dependency={dependency:raw.dependency,release:raw.release};
  }
  if(raw.focusAfter!==undefined) {
    const f=raw.focusAfter;
    if(raw.reminderAfter!==undefined || raw.audioAfter!==undefined || raw.inventoryAfter!==undefined || raw.readAfter!==undefined || !steps.every(s=>s.reviewedPayload && s.label) || !object(f) ||
        !integer(f.minutes) || f.minutes<1 || f.minutes>180 || typeof f.nonce!=="string" || !UUID.test(f.nonce) || !integer(f.expires) ||
        (f.state!=="waiting" && f.state!=="claimed" && f.state!=="started" && f.state!=="cancelled") || ((f.state==="claimed" || f.state==="started") && !steps.every(s=>s.outcome?.status==="applied")) ||
        (f.automatic!==undefined && f.automatic!==true) || (f.backgroundAutomatic!==undefined && (f.backgroundAutomatic!==true || f.automatic!==true)) || (f.autoBlocked!==undefined && (f.autoBlocked!==true || f.automatic!==true || !steps.every(s=>s.outcome?.status==="applied"))) ||
        (f.state==="waiting" || f.state==="cancelled" ? f.claimedAt!==undefined : !integer(f.claimedAt) || f.claimedAt<f.expires-600_000 || f.claimedAt>=f.expires) ||
        (f.state==="started" ? !integer(f.startedAt) || !integer(f.claimedAt) || f.startedAt<f.claimedAt || f.startedAt>=f.expires : f.startedAt!==undefined)) return null;
    return {proposalId,turnId:raw.turnId,queuedAt:raw.queuedAt,steps,...(raw.terminalAfterAll===true && {terminalAfterAll:true as const}),...dependency,focusAfter:f as FocusHandoff};
  }
  if(raw.audioAfter!==undefined) {
    const a=raw.audioAfter;
    if(raw.reminderAfter!==undefined || raw.inventoryAfter!==undefined || raw.readAfter!==undefined || !steps.every(s=>s.reviewedPayload && s.label) || !object(a) ||
      a.action!=="pause_music" || typeof a.nonce!=="string" || !UUID.test(a.nonce) || !integer(a.expires) ||
      (a.state!=="waiting" && a.state!=="claimed" && a.state!=="acknowledged" && a.state!=="cancelled") ||
      ((a.state==="claimed" || a.state==="acknowledged") && !steps.every(s=>s.outcome?.status==="applied")) ||
      (a.state==="waiting" || a.state==="cancelled" ? a.claimedAt!==undefined : !integer(a.claimedAt) || a.claimedAt<a.expires-600_000 || a.claimedAt>=a.expires) ||
      (a.state==="acknowledged" ? !integer(a.acknowledgedAt) || !integer(a.claimedAt) || a.acknowledgedAt<a.claimedAt || a.acknowledgedAt>=a.expires : a.acknowledgedAt!==undefined)) return null;
    return {proposalId,turnId:raw.turnId,queuedAt:raw.queuedAt,steps,...(raw.terminalAfterAll===true && {terminalAfterAll:true as const}),...dependency,audioAfter:a as AudioHandoff};
  }
  if(raw.reminderAfter!==undefined) {
    const a=raw.reminderAfter;
    if(raw.inventoryAfter!==undefined || raw.readAfter!==undefined || !steps.every(s=>s.reviewedPayload && s.label) || !object(a) ||
      !validReviewedReminder(a.spec) || typeof a.nonce!=="string" || !UUID.test(a.nonce) || !integer(a.expires) ||
      (a.state!=="waiting" && a.state!=="claimed" && a.state!=="acknowledged" && a.state!=="cancelled") ||
      ((a.state==="claimed" || a.state==="acknowledged") && !steps.every(s=>s.outcome?.status==="applied")) ||
      (a.state==="waiting" || a.state==="cancelled" ? a.claimedAt!==undefined : !integer(a.claimedAt) || a.claimedAt<a.expires-600_000 || a.claimedAt>=a.expires) ||
      (a.state==="acknowledged" ? !integer(a.acknowledgedAt) || !integer(a.claimedAt) || a.acknowledgedAt<a.claimedAt || a.acknowledgedAt>=a.expires || typeof a.reminderId!=="string" || !/^[A-Za-z0-9_-]{1,100}$/.test(a.reminderId) : a.acknowledgedAt!==undefined || a.reminderId!==undefined) ||
      (a.schedule!==undefined && (a.state!=="acknowledged" || !integer(a.acknowledgedAt) || !validReminderSchedule(a.schedule,a.acknowledgedAt,a.expires))) ||
      Object.keys(a).some(k=>!["spec","nonce","expires","state","claimedAt","acknowledgedAt","reminderId","schedule"].includes(k))) return null;
    return {proposalId,turnId:raw.turnId,queuedAt:raw.queuedAt,steps,...(raw.terminalAfterAll===true && {terminalAfterAll:true as const}),...dependency,reminderAfter:a as ReminderHandoff};
  }
  if(raw.inventoryAfter!==undefined) {
    const a=raw.inventoryAfter;
    if(raw.reminderAfter!==undefined || raw.readAfter!==undefined || !steps.every(s=>s.reviewedPayload && s.label) || !object(a) ||
      (a.domain!=="reminders" && a.domain!=="routines") || typeof a.nonce!=="string" || !UUID.test(a.nonce) || !integer(a.expires) ||
      (a.state!=="waiting" && a.state!=="claimed" && a.state!=="acknowledged" && a.state!=="cancelled") ||
      ((a.state==="claimed" || a.state==="acknowledged") && !steps.every(s=>s.outcome?.status==="applied")) ||
      (a.state==="waiting" || a.state==="cancelled" ? a.claimedAt!==undefined : !integer(a.claimedAt) || a.claimedAt<a.expires-600_000 || a.claimedAt>=a.expires) ||
      (a.state==="acknowledged" ? !integer(a.acknowledgedAt) || !integer(a.claimedAt) || a.acknowledgedAt<a.claimedAt || a.acknowledgedAt>=a.expires || !integer(a.count) || a.count>(a.domain==="reminders"?100:50) : a.acknowledgedAt!==undefined || a.count!==undefined) ||
      Object.keys(a).some(k=>!["domain","nonce","expires","state","claimedAt","acknowledgedAt","count"].includes(k))) return null;
    return {proposalId,turnId:raw.turnId,queuedAt:raw.queuedAt,steps,...(raw.terminalAfterAll===true && {terminalAfterAll:true as const}),...dependency,inventoryAfter:a as InventoryHandoff};
  }
  if(raw.readAfter!==undefined) {
    if(raw.readAfter!=="confirmed_change" || !steps.every(s=>s.reviewedPayload && s.label)) return null;
    return {proposalId,turnId:raw.turnId,queuedAt:raw.queuedAt,steps,...(raw.terminalAfterAll===true && {terminalAfterAll:true as const}),...dependency,readAfter:raw.readAfter};
  }
  return {proposalId,turnId:raw.turnId,queuedAt:raw.queuedAt,steps,...dependency};
}
/** Project the legacy receipt into the shared graph without changing its
 * persisted shape or permitting new, unreviewed edges. */
export function localMutationGraph(receipt: LocalWorkflowReceipt) {
  return receipt.steps.map((step, i) => ({ id: step.mutationId, dependsOn: receipt.dependency && i === 1 ? [receipt.steps[0].mutationId] : [] }));
}
export function workflowPrerequisitesApplied(receipt: LocalWorkflowReceipt): boolean {
  const graph = localMutationGraph(receipt);
  const completed = new Set(receipt.steps.filter(s => s.outcome?.status === "applied").map(s => s.mutationId));
  return graph.length > 0 && (!receipt.dependency || receipt.release === "queued") &&
    completed.size === graph.length && dependencyClosed(graph, completed);
}
/** A dependency is a durable admission gate, not a hint to the scheduler. */
function eligibleStep(receipt:LocalWorkflowReceipt, step:WorkflowReceiptStep) {
  return !receipt.dependency || (step===receipt.steps[0] ? (receipt.release==="waiting" || receipt.release==="cancelled") :
    receipt.release==="queued" && dependencyEvidence(localMutationGraph(receipt)[1].dependsOn,
      new Map(receipt.steps.map(s=>[s.mutationId,s.outcome?.status==="applied" ? "applied" : "uncertain"])))==="applied");
}
const normalizeTitle=(title:unknown)=>typeof title==="string"?title.normalize("NFKC").trim().toLowerCase().replace(/\s+/g," "):"";
/** Compute a delayed admission from the immutable reviewed payload, not the
 * original relative-date command. An intervening edit requires a new review. */
export function dependentMutation(account:string, receipt:LocalWorkflowReceipt, rows:Record<string,unknown>[], pending:OutboxMutation[], tombstone:boolean, last:number, now:number):OutboxMutation|null {
  if(receipt.dependency!=="after_first_applied" || receipt.release!=="waiting" || !integer(last) || !integer(now) || Math.max(last+1,now)>=Number.MAX_SAFE_INTEGER || tombstone) return null;
  const step=receipt.steps[1], payload=step.reviewedPayload, target=rows.find(r=>r.id===step.taskId);
  if(!payload || !target || target.userId!==account || target.version!==step.expectedVersion || target.title!==step.label || target.templateId || target.isSkipped===true || target._pendingLocal===true || (target.type!=="DAILY" && target.type!=="BACKLOG") ||
      pending.some(m=>m.clientMutationId===step.mutationId || m.entityId===step.taskId || m.payload.taskId===step.taskId || m.payload.instanceId===step.taskId)) return null;
  if (typeof payload.scheduledDate==="string" && (target.isCompleted===true || target.plannedStartTime || target.plannedEndTime)) return null;
  const projected=projectTasks(rows,[...pending].sort((a,b)=>a.createdAt-b.createdAt),account);
  if(projected.filter(r=>normalizeTitle(r.title)===normalizeTitle(step.label)).length!==1 ||
      (typeof payload.title==="string" && projected.some(r=>normalizeTitle(r.title)===normalizeTitle(payload.title)))) return null;
  return {clientMutationId:step.mutationId,operation:"UPDATE_TASK",entityType:"TASK",entityId:step.taskId,workflowProposalId:receipt.proposalId,payload,createdAt:Math.max(last+1,now),retries:0};
}
function matchesStep(m:OutboxMutation, step:WorkflowReceiptStep, proposalId:string) {
  return m.workflowProposalId===proposalId && m.clientMutationId===step.mutationId && m.operation==="UPDATE_TASK" && m.entityType==="TASK" && m.entityId===step.taskId && m.payload.taskId===step.taskId && m.payload.expectedVersion===step.expectedVersion && !!step.reviewedPayload && samePayload(m.payload,step.reviewedPayload);
}
function sameMutation(a:OutboxMutation,b:OutboxMutation) {
  return a.clientMutationId===b.clientMutationId && a.workflowProposalId===b.workflowProposalId && a.entityId===b.entityId && a.operation===b.operation && a.entityType===b.entityType && samePayload(a.payload,b.payload);
}
function authoritativeTask(raw:unknown, account:string, step:WorkflowReceiptStep, applied:boolean) {
  if(!object(raw) || raw.id!==step.taskId || raw.userId!==account || !integer(raw.version) || (applied ? raw.version!==step.expectedVersion+1 : raw.version===step.expectedVersion)) throw new Error("Invalid workflow task acknowledgement");
  return raw;
}
/** Exact bridge between a graph claim and the existing sync evidence. */
export function graphTaskReceiptMatches(graph:LocalGraphJournal, receipt:LocalWorkflowReceipt, account:string):boolean {
  const g=receipt.graphNode;
  if(!g || graph.review.account!==account || graph.review.id!==receipt.turnId) return false;
  const i=graph.review.nodes.findIndex(n=>n.id===g.nodeId && n.operationId===receipt.proposalId), node=graph.review.nodes[i], progress=graph.progress[i], step=receipt.steps[0];
  if(!node || node.capabilityId!=="task.set_tier" || !progress || !("claim" in progress) || progress.claim.token!==g.token || receipt.queuedAt<progress.claim.at ||
     node.input.taskId!==step.taskId || node.input.version!==step.expectedVersion || node.input.title!==step.label || !step.reviewedPayload ||
     !samePayload(step.reviewedPayload,{taskId:node.input.taskId,expectedVersion:node.input.version,tier:node.input.tier,timeZone:node.input.timeZone})) return false;
  const outcome=step.outcome;
  if(!outcome) return progress.state==="claimed";
  const state=outcome.status==="applied" ? "applied" : outcome.status==="uncertain" ? "uncertain" : "rejected";
  return progress.state===state && progress.evidenceId===`task-${outcome.status}:${node.operationId}`;
}
function verifyGraphTaskClaim(tx:IDBTransaction, receipt:LocalWorkflowReceipt, account:string, outcome?:WorkflowOutcome, current?:()=>void) {
  if(!receipt.graphNode) return;
  const meta=tx.objectStore("meta"), key=LOCAL_GRAPH_PREFIX+receipt.turnId, req=meta.get(key), archived=meta.get(LOCAL_GRAPH_ARCHIVE_PREFIX+receipt.turnId);
  archived.onsuccess=()=>{try {
    current?.();
    const graph=selectLocalGraphJournal(localGraphRowValue(req.result),localGraphRowValue(archived.result));
    if(archived.result!==undefined && !receipt.steps[0].outcome) throw new Error("Archived graph cannot admit a mutation");
    if(!graph || !graphTaskReceiptMatches(graph,receipt,account)) throw new Error("Invalid graph mutation claim");
    if(!outcome || receipt.steps[0].outcome) return;
    const index=graph.review.nodes.findIndex(n=>n.id===receipt.graphNode!.nodeId), old=graph.progress[index];
    if(old.state!=="claimed") throw new Error("Graph node already recorded");
    const state=outcome.status==="applied" ? "applied" : outcome.status==="uncertain" ? "uncertain" : "rejected";
    const next:LocalGraphJournal={...graph,progress:graph.progress.map((p,i)=>i===index?{state,claim:old.claim,recordedAt:Date.now(),evidenceId:`task-${outcome.status}:${receipt.proposalId}`}:p)};
    if(!decodeLocalGraphJournal(next)) throw new Error("Invalid graph acknowledgement transition");
    meta.put({key,value:next});
  }catch{tx.abort();}};
}
/** A tracked mutation must still have its reviewed admission evidence before
 * sending it, including after a process restart or network retry. */
export async function verifyWorkflowPush(account:string, mutations:readonly OutboxMutation[], current:()=>void):Promise<void> {
  const tracked=mutations.filter(m=>m.workflowProposalId!==undefined);
  if(!tracked.length) return;
  current();
  await localTransaction(account,["meta","outbox"],"readonly",tx=>{
    const meta=tx.objectStore("meta"), outbox=tx.objectStore("outbox"), profile=meta.get("userProfile");
    const reads=tracked.map(m=>({m,receipt:meta.get(WORKFLOW_RECEIPT_PREFIX+m.workflowProposalId),live:outbox.get(m.clientMutationId)}));
    reads[reads.length-1].live.onsuccess=()=>{try {
      current();
      if(profile.result?.value?.id!==account) throw new Error("Workflow account mismatch");
      for(const {m,receipt,live} of reads) {
        const id=m.workflowProposalId!, r=decodeWorkflowReceipt(receipt.result?.value,id), step=r?.steps.find(s=>s.mutationId===m.clientMutationId), row=live.result as OutboxMutation|undefined;
        if(!r || !step || step.outcome || !eligibleStep(r,step) || !matchesStep(m,step,id) || !row || !sameMutation(m,row) || row.rejected || row.conflictServerTask) throw new Error("Unverified workflow admission");
        verifyGraphTaskClaim(tx,r,account,undefined,current);
      }
    }catch{tx.abort();}};
    return ()=>undefined;
  });
  current();
}
/** Store the exact server outcome and change the outbox in the SAME transaction.
 * A lost response or aborted transaction retains the original mutation ID for replay.
 * Never derive success from task snapshots or the absence of an outbox entry. */
export async function reconcileWorkflowAck(account:string, original:OutboxMutation, ack:WorkflowAck, current:()=>void):Promise<void> {
  const id=original.workflowProposalId;
  if(!id || !UUID.test(id) || ack.clientMutationId!==original.clientMutationId || (ack.error!==undefined && typeof ack.error!=="string")) throw new Error("Invalid workflow acknowledgement identity");
  current();
  await localTransaction(account,["meta","outbox","tasks"],"readwrite",tx=>{
    const meta=tx.objectStore("meta"), outbox=tx.objectStore("outbox"), tasks=tx.objectStore("tasks"), key=WORKFLOW_RECEIPT_PREFIX+id;
    const record=meta.get(key), live=outbox.get(original.clientMutationId), cached=tasks.get(original.entityId ?? ""), deleted=meta.get("deleted:"+original.entityId), profile=meta.get("userProfile");
    profile.onsuccess=()=>{
      try {
        current();
        if(profile.result?.value?.id!==account) throw new Error("Workflow account mismatch");
        const receipt=decodeWorkflowReceipt(record.result?.value,id), step=receipt?.steps.find(s=>s.mutationId===original.clientMutationId);
        if(!receipt || !step || !matchesStep(original,step,id)) throw new Error("Missing workflow receipt evidence");
        let task:Record<string,unknown>|undefined, conflict:Record<string,unknown>|undefined, outcome:WorkflowOutcome;
        if(ack.status==="APPLIED") {
          task=authoritativeTask(object(ack.data) && "task" in ack.data ? ack.data.task : ack.data,account,step,true);
          // Also reject acknowledgements for a different edit with the same ID/version.
          for(const field of ["title","tier","type"] as const) if(field in original.payload && task[field]!==original.payload[field]) throw new Error("Workflow acknowledgement fields disagree");
          if(typeof original.payload.scheduledDate==="string" && (typeof task.scheduledDate!=="string" || Date.parse(task.scheduledDate)!==Date.parse(original.payload.scheduledDate))) throw new Error("Workflow acknowledgement date disagrees");
          outcome={status:"applied",version:step.expectedVersion+1};
        } else if(ack.status==="CONFLICT") {
          conflict=authoritativeTask(object(ack.data)?ack.data.serverTask:undefined,account,step,false); outcome={status:"conflict"};
        } else if(ack.status==="REJECTED") {
          // A reused ID or legacy receipt cannot establish what the original operation did.
          outcome={status: /^(?:Legacy receipt requires review|Mutation ID already used with different arguments)$/.test(ack.error??"") ? "uncertain" : "rejected"};
        } else throw new Error("Invalid workflow outcome");
        verifyGraphTaskClaim(tx,receipt,account,outcome,current);
        if(step.outcome) {
          if(JSON.stringify(step.outcome)!==JSON.stringify(outcome)) throw new Error("Conflicting workflow receipt");
          // Already committed in the other runtime. Do not resurrect or overwrite it.
          return;
        }
        if(!eligibleStep(receipt,step)) throw new Error("Workflow dependency not satisfied");
        const mutation=live.result as OutboxMutation|undefined;
        if(!mutation || !matchesStep(mutation,step,id) || !sameMutation(original,mutation) || mutation.rejected || mutation.conflictServerTask) throw new Error("Workflow outbox evidence changed");
        if(task) {
          // A replay may carry an older task snapshot. Preserve newer state/tombstones.
          const existing=cached.result as Record<string,unknown>|undefined;
          if(existing && (existing.userId!==account || !integer(existing.version))) throw new Error("Invalid cached workflow task");
          if(!deleted.result && (!existing || Number(existing.version)<=Number(task.version))) tasks.put(task);
          outbox.delete(mutation.clientMutationId);
        } else if(conflict) outbox.put({...mutation,conflictServerTask:conflict,lastError:ack.error??"Version conflict"});
        else outbox.put({...mutation,rejected:true,lastError:ack.error??"Rejected by server"});
        const next:LocalWorkflowReceipt={...receipt,steps:receipt.steps.map(s=>s===step?{...s,outcome}:s)};
        if(receipt.dependency && step===receipt.steps[0]) {
          if(receipt.release==="cancelled") {meta.put({key,value:next});return;}
          if(outcome.status!=="applied") {meta.put({key,value:{...next,release:"blocked"}});return;}
          // Reads and delayed admission occur in this same readwrite transaction.
          // Replaying the first acknowledgement cannot enqueue the step again.
          const rows=tasks.getAll(), pending=outbox.getAll(), last=meta.get("lastEnqueuedAt"), tombstone=meta.get("deleted:"+receipt.steps[1].taskId);
          tombstone.onsuccess=()=>{try {
            current();
            const delayed=dependentMutation(account,receipt,rows.result,pending.result,!!tombstone.result,Number(last.result?.value??0),Date.now());
            if(delayed) {
              outbox.add(delayed);
              meta.put({key:"lastEnqueuedAt",value:delayed.createdAt});
            }
            meta.put({key,value:{...next,release:delayed?"queued":"blocked"}});
          }catch{tx.abort();}};
          return;
        }
        meta.put({key,value:next});
      } catch {tx.abort();}
    };
    return ()=>undefined;
  });
}
/** Never recreate a tracked outbox row that another runtime already acknowledged. */
export async function retryWorkflowMutation(account:string, mutation:OutboxMutation, current:()=>void):Promise<void> {
  current();
  await localTransaction(account,["outbox"],"readwrite",tx=>{
    const outbox=tx.objectStore("outbox"), live=outbox.get(mutation.clientMutationId);
    live.onsuccess=()=>{try {current();const row=live.result as OutboxMutation|undefined;
      if(row && sameMutation(row,mutation) && !row.rejected && !row.conflictServerTask && row.retries<mutation.retries) outbox.put(mutation);
    }catch{tx.abort();}};
    return ()=>undefined;
  });
}
/** Manual conflict reapplication is a new operation, not proof that the original
 * reviewed workflow succeeded. Record the disposition without rewriting history. */
export function recordWorkflowResolution(tx:IDBTransaction, mutation:OutboxMutation, resolution:"keep_server"|"force_local"|"discard_rejected", apply:()=>void) {
  const id=mutation.workflowProposalId;
  if(id===undefined) {apply();return;}
  if(!UUID.test(id)) {tx.abort();return;}
  const meta=tx.objectStore("meta"), key=WORKFLOW_RECEIPT_PREFIX+id, req=meta.get(key);
  req.onsuccess=()=>{try {
    const receipt=decodeWorkflowReceipt(req.result?.value,id), step=receipt?.steps.find(s=>s.mutationId===mutation.clientMutationId);
    if(!receipt || !step || !matchesStep(mutation,step,id) || !step.outcome || step.outcome.status==="applied" || step.resolution ||
      (resolution==="force_local" && step.outcome.status!=="conflict") || (resolution==="discard_rejected" && step.outcome.status!=="rejected")) throw new Error("Invalid workflow conflict evidence");
    meta.put({key,value:{...receipt,steps:receipt.steps.map(s=>s===step?{...s,resolution:resolution==="keep_server"?"discarded":"reapplied_separately"}:s)}});
    apply();
  }catch{tx.abort();}};
}
export function summarizeWorkflow(receipt:LocalWorkflowReceipt, pending:readonly OutboxMutation[]):WorkflowStatus {
  const steps=receipt.steps.map((step,i)=>{
    const row=pending.find(m=>m.clientMutationId===step.mutationId);
    const gated=receipt.dependency && i===1 && receipt.release!=="queued";
    const state:WorkflowStepState=gated ? row ? "uncertain" : receipt.release==="waiting" ? "waiting" : receipt.release==="cancelled" ? "cancelled" : "blocked" : step.outcome?.status==="applied" && row ? "uncertain" : step.outcome?.status ?? (row && matchesStep(row,step,receipt.proposalId) && !row.rejected && !row.conflictServerTask ? "pending" : "uncertain");
    return {label:step.label??`Edit ${i+1}`,state,resolution:step.resolution};
  });
  // Terminal capabilities require ALL prerequisites, with no contradictory outbox evidence.
  const evidence = new Map<string, DependencyEvidence>(steps.map((s, i) => [receipt.steps[i].mutationId,
    s.state === "applied" ? "applied" : s.state === "uncertain" ? "uncertain" :
    ["conflict", "rejected", "blocked", "cancelled"].includes(s.state) ? "blocked" : "pending"]));
  const state = dependencyEvidence(localMutationGraph(receipt).map(n => n.id), evidence);
  if(receipt.focusAfter) {
    const f=receipt.focusAfter;
    const deviceState:WorkflowStepState=f.state==="cancelled" ? "cancelled" : f.state==="started" && state==="applied" ? "device_started" : f.state!=="waiting" ? "uncertain" :
      state==="uncertain" ? "uncertain" : state!=="applied" && state!=="pending" || Date.now()>=f.expires ? "blocked" : state==="pending" ? "waiting" : "ready";
    return {steps:[...steps,{label:`Start ${f.minutes}-minute Focus`,state:deviceState}],complete:deviceState==="device_started",focusAfter:f.minutes,...(f.automatic && {automaticFocus:true as const}),...(f.backgroundAutomatic && {backgroundAutomaticFocus:true as const}),...(f.autoBlocked && {autoBlocked:true as const})};
  }
  if(receipt.audioAfter) {
    const a=receipt.audioAfter;
    const audioState:WorkflowStepState=a.state==="cancelled" ? "cancelled" : a.state==="acknowledged" && state==="applied" ? "device_acknowledged" : a.state!=="waiting" ? "uncertain" :
      state==="uncertain" ? "uncertain" : state==="blocked" || Date.now()>=a.expires ? "blocked" : state==="pending" ? "waiting" : "ready";
    return {steps:[...steps,{label:"Pause music",state:audioState}],complete:audioState==="device_acknowledged",audioAfter:true};
  }
  if(receipt.reminderAfter) {
    const a=receipt.reminderAfter;
    const saveState:WorkflowStepState=a.state==="cancelled" ? "cancelled" : a.state==="acknowledged" && state==="applied" ? "device_acknowledged" : a.state!=="waiting" ? "uncertain" :
      state==="uncertain" ? "uncertain" : state==="blocked" || Date.now()>=a.expires || Date.now()>=Date.parse(a.spec.scheduledAt) ? "blocked" : state==="pending" ? "waiting" : "ready";
    return {steps:[...steps,{label:`Save reminder ${a.spec.title} at ${a.spec.scheduledAt}`,state:saveState}],complete:saveState==="device_acknowledged" && (!a.schedule || a.schedule.state==="recorded"),reminderAfter:true,...(a.schedule && {reminderSchedule:a.schedule.state})};
  }
  if(receipt.inventoryAfter) {
    const a=receipt.inventoryAfter;
    const readState:WorkflowStepState=a.state==="cancelled" ? "cancelled" : a.state==="acknowledged" && state==="applied" ? "device_acknowledged" : a.state!=="waiting" ? "uncertain" :
      state==="uncertain" ? "uncertain" : state==="blocked" || Date.now()>=a.expires ? "blocked" : state==="pending" ? "waiting" : "ready";
    return {steps:[...steps,{label:`Read saved ${a.domain}`,state:readState}],complete:readState==="device_acknowledged",inventoryAfter:a.domain,...(readState==="device_acknowledged" && {inventoryCount:a.count})};
  }
  if(receipt.readAfter==="confirmed_change") {
    // Report immutable ACK-validated fields only; no partial terminal result.
    const fields=receipt.steps.map(step=>{
      const p=step.reviewedPayload;
      return p && (typeof p.title==="string" ? `Title: ${p.title}` : typeof p.tier==="string" ? `Priority: tier ${p.tier}` : typeof p.scheduledDate==="string" ? `Scheduled date: ${p.scheduledDate}` : undefined);
    });
    const confirmedChange=state==="applied" && fields.every(Boolean) ? fields.map((field,i)=>receipt.steps.length===1 ? field : `${receipt.steps[i].label}: ${field}`).join("; ") : undefined;
    const readState:WorkflowStepState=confirmedChange ? "applied" : state==="pending" ? "waiting" : state==="uncertain" ? "uncertain" : "blocked";
    return {steps:[...steps,{label:"Read confirmed change",state:readState}],complete:!!confirmedChange,readAfter:true,...(confirmedChange && {confirmedChange})};
  }
  return {steps,complete:steps.every(s=>s.state==="applied")};
}
/** Only the latest locally admitted workflow; both runtimes read one consistent snapshot. */
export async function readLatestWorkflowStatus(account:string):Promise<WorkflowStatus|null> {
  return localTransaction(account,["meta","outbox"],"readonly",tx=>{
    const meta=tx.objectStore("meta"), outbox=tx.objectStore("outbox"), latest=meta.get(LATEST_WORKFLOW_KEY);
    let status:WorkflowStatus|null=null;
    latest.onsuccess=()=>{
      if(!latest.result) return;
      const id=latest.result.value;
      const unknown=():WorkflowStatus=>({steps:[{label:"Edit 1",state:"uncertain"},{label:"Edit 2",state:"uncertain"}],complete:false});
      if(typeof id!=="string" || !UUID.test(id)) {status=unknown();return;}
      const req=meta.get(WORKFLOW_RECEIPT_PREFIX+id);
      req.onsuccess=()=>{
        const receipt=decodeWorkflowReceipt(req.result?.value,id);
        if(!receipt) {status=unknown();return;}
        const rows=receipt.steps.map(s=>outbox.get(s.mutationId));
        rows[rows.length-1].onsuccess=()=>{status=summarizeWorkflow(receipt,rows.flatMap(r=>r.result?[r.result as OutboxMutation]:[]));};
      };
    };
    return ()=>status;
  });
}
export function formatWorkflowStatus(status:WorkflowStatus|null):string {
  if(!status) return "No recorded local workflow on this device.";
  const labels:Record<WorkflowStepState,string>={pending:"awaiting server confirmation",applied:"confirmed by server",conflict:"version conflict",rejected:"rejected by server",uncertain:"outcome unverified",waiting:"waiting for prerequisite confirmation",blocked:"not queued; prerequisite failed or reviewed target changed",ready:"ready for explicit handoff",device_started:"device start acknowledged and recorded",device_acknowledged:"device state acknowledged and recorded",cancelled:"continuation cancelled before admission"};
  if(status.focusAfter) {
    const device=status.steps[status.steps.length-1];
    const edits=status.steps.slice(0,-1).map(s=>`${s.label}: ${labels[s.state]}`).join("; ");
    return `Latest local workflow: ${edits}. ${device.label}: ${labels[device.state]}. ${device.state==="ready" ? (status.automaticFocus && !status.autoBlocked ? `Automatic start is eligible ${status.backgroundAutomaticFocus ? "while Karma is active or during eligible background Nova sync" : "while the Android app is active"}, within the original ten-minute review window. No timer start is confirmed yet.` : `${status.autoBlocked ? "An existing timer blocked automatic start. " : ""}In the foreground Android app, type start reviewed focus for ${status.focusAfter} minutes, or say the same to authorized background Nova, within ten minutes of the original confirmation, in the same signed-in session.`) : device.state==="cancelled" ? "The cancelled start will not run; task edits already queued are unchanged." : device.state==="uncertain" ? "Check the Focus screen; this handoff will not be replayed." : device.state==="device_started" ? "This is a historical start acknowledgement, not the current timer status." : "No timer start is confirmed."}`;
  }
  if(status.audioAfter) {
    const device=status.steps[status.steps.length-1];
    const edits=status.steps.slice(0,-1).map(s=>`${s.label}: ${labels[s.state]}`).join("; ");
    return `Latest local workflow: ${edits}. Pause music: ${device.state==="device_acknowledged" ? "paused state acknowledged and recorded (historical, not current playback)" : labels[device.state]}. ${device.state==="ready" ? "Type pause reviewed music in the active Android app in the same session within the original ten-minute review window." : device.state==="uncertain" ? "Check the audio player; this handoff will not be replayed." : device.state==="cancelled" ? "The cancelled pause will not run." : ""}`.trim();
  }
  if(status.reminderAfter) {
    const save=status.steps[status.steps.length-1], edits=status.steps.slice(0,-1).map(s=>`${s.label}: ${labels[s.state]}`).join("; ");
    const detail=save.state==="device_acknowledged" ? (status.reminderSchedule==="recorded" ? "Server save and Android scheduling receipt recorded (historical). Notification delivery is not confirmed." : status.reminderSchedule==="accepted" ? "Server save confirmed. Android accepted the schedule; the server scheduling receipt is uncertain. Type reconcile reviewed reminder schedule within the original review window. Delivery is not confirmed." : status.reminderSchedule==="claimed" ? "Server save confirmed. Android scheduling outcome uncertain; no scheduling replay is allowed. Check saved reminders and Android notifications." : "Server save acknowledged and recorded (historical). No Android notification scheduling or delivery is confirmed. To separately authorize scheduling, type schedule reviewed reminder within the original review window.") : save.state==="ready" ? "Type save reviewed reminder in the active Android app within the original ten-minute review window." : save.state==="uncertain" ? "The save outcome is uncertain; type reconcile reviewed reminder in the active Android app within the original review window, or check saved reminder inventory. This handoff will not be replayed." : "No reminder save confirmed.";
    return `Latest local workflow: ${edits}. ${save.label}: ${save.state==="device_acknowledged" ? "server save confirmed" : labels[save.state]}. ${detail}`;
  }
  if(status.inventoryAfter) {
    const read=status.steps[status.steps.length-1];
    const edits=status.steps.slice(0,-1).map(s=>`${s.label}: ${labels[s.state]}`).join("; ");
    const detail=read.state==="device_acknowledged" ? `Server returned ${status.inventoryCount} saved ${status.inventoryAfter} (historical count, possibly capped; not current inventory).` : read.state==="ready" ? `Type read reviewed ${status.inventoryAfter} in the active Android app within the original ten-minute review window.` : read.state==="uncertain" ? "The read could not be confirmed; this handoff will not be replayed. Use an ordinary inventory request to check current data." : "No inventory result confirmed.";
    return `Latest local workflow: ${edits}. ${read.label}: ${read.state==="device_acknowledged" ? "read acknowledged and recorded" : labels[read.state]}. ${detail}`;
  }
  if(status.readAfter) {
    const edits=status.steps.slice(0,-1).map(s=>`${s.label}: ${labels[s.state]}`).join("; ");
    return `Latest local workflow: ${edits}. ${status.complete && status.confirmedChange ? `Historical server-confirmed change: ${status.confirmedChange}. This is the result at acknowledgement, not the current task state.` : "The read step is not confirmed; no result is available."}`;
  }
  return `Latest local workflow: ${status.complete?"both original edits confirmed":"not fully confirmed"}. ${status.steps.map(s=>`${s.label}: ${labels[s.state]}${s.resolution==="discarded"?" (discarded)":s.resolution==="reapplied_separately"?" (requeued as a separate change)":""}`).join("; ")}.`;
}

export type WorkflowCancellation = "cancelled" | "already_cancelled" | "not_cancellable" | "no_workflow" | "unverified";
/** Revoke only an unadmitted continuation of the latest account-local workflow.
 * Already queued task writes and claimed device effects must never be undone. */
export async function cancelPendingWorkflowContinuation(account:string, nonce:string, current:()=>boolean, writable:()=>void):Promise<WorkflowCancellation> {
  if(!current()) return "unverified";
  try {
    writable();
    return await localTransaction(account,["meta","outbox"],"readwrite",tx=>{
      const meta=tx.objectStore("meta"), latest=meta.get(LATEST_WORKFLOW_KEY), profile=meta.get("userProfile");
      let result:WorkflowCancellation="unverified";
      profile.onsuccess=()=>{try {
        if(!current() || profile.result?.value?.id!==account) return;
        if(!latest.result) {result="no_workflow";return;}
        const id=latest.result.value;
        if(typeof id!=="string" || !UUID.test(id)) return;
        const key=WORKFLOW_RECEIPT_PREFIX+id, row=meta.get(key);
        row.onsuccess=()=>{try {
          const receipt=decodeWorkflowReceipt(row.result?.value,id);
          if(!receipt || !current()) return;
          // Cancel the whole unadmitted suffix of an ordered mixed workflow.
          // Never cancel the second mutation after it has entered the outbox.
          if(receipt.dependency && (receipt.release==="waiting" || receipt.release==="cancelled")) {
            const handoff=receipt.focusAfter ?? receipt.audioAfter ?? receipt.inventoryAfter ?? receipt.reminderAfter;
            if(handoff && handoff.nonce!==nonce) return;
            const second=tx.objectStore("outbox").get(receipt.steps[1].mutationId);
            second.onsuccess=()=>{try {
              if(!current() || second.result) return;
              if(receipt.release==="cancelled") {result="already_cancelled";return;}
              if(handoff && handoff.state!=="waiting") return;
              writable();
              if(!current()) return;
              meta.put({key,value:{...receipt,release:"cancelled",...(receipt.focusAfter && {focusAfter:{...receipt.focusAfter,state:"cancelled"}}),...(receipt.audioAfter && {audioAfter:{...receipt.audioAfter,state:"cancelled"}}),...(receipt.inventoryAfter && {inventoryAfter:{...receipt.inventoryAfter,state:"cancelled"}}),...(receipt.reminderAfter && {reminderAfter:{...receipt.reminderAfter,state:"cancelled"}})}});
              result="cancelled";
            }catch{tx.abort();}};
            return;
          }
          const f=receipt.focusAfter;
          if(f) {
            if(f.nonce!==nonce) return;
            if(f.state==="cancelled") {result="already_cancelled";return;}
            if(f.state!=="waiting") {result="not_cancellable";return;}
            writable();
            if(!current()) return;
            meta.put({key,value:{...receipt,focusAfter:{...f,state:"cancelled"}}});
            result="cancelled";return;
          }
          const audio=receipt.audioAfter;
          if(audio) {
            if(audio.nonce!==nonce) return;
            if(audio.state==="cancelled") {result="already_cancelled";return;}
            if(audio.state!=="waiting") {result="not_cancellable";return;}
            writable();
            if(!current()) return;
            meta.put({key,value:{...receipt,audioAfter:{...audio,state:"cancelled"}}});
            result="cancelled";return;
          }
          const reminder=receipt.reminderAfter;
          if(reminder) {
            if(reminder.nonce!==nonce) return;
            if(reminder.state==="cancelled") {result="already_cancelled";return;}
            if(reminder.state!=="waiting") {result="not_cancellable";return;}
            writable();
            if(!current()) return;
            meta.put({key,value:{...receipt,reminderAfter:{...reminder,state:"cancelled"}}});
            result="cancelled";return;
          }
          const inventory=receipt.inventoryAfter;
          if(inventory) {
            if(inventory.nonce!==nonce) return;
            if(inventory.state==="cancelled") {result="already_cancelled";return;}
            if(inventory.state!=="waiting") {result="not_cancellable";return;}
            writable();
            if(!current()) return;
            meta.put({key,value:{...receipt,inventoryAfter:{...inventory,state:"cancelled"}}});
            result="cancelled";return;
          }
          result="not_cancellable";
        }catch{tx.abort();}};
      }catch{tx.abort();}};
      return ()=>result;
    });
  }catch{return "unverified";}
}
