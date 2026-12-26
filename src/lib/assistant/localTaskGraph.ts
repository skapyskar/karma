import { splitRoutineGraphExpansion, fetchRoutineGraphSnapshot, type RoutineGraphSnapshot } from "./routineGraphSnapshot";
import { splitTaskGraphReview } from "./taskGraphReviewSyntax";
import { requestTaskGraphPlan } from "./taskGraphAIClient";
import { assertDeviceWritable } from "../activeDeviceClient";
import { getLocalTasks, getOutbox, localTransaction, type OutboxMutation } from "../offline/db";
import { decodeWorkflowReceipt, graphTaskReceiptMatches, WORKFLOW_RECEIPT_PREFIX, type LocalWorkflowReceipt } from "../offline/workflowReceipts";
import { LOCAL_GRAPH_PREFIX, LOCAL_GRAPH_ARCHIVE_PREFIX, localGraphRowValue, selectLocalGraphJournal, decodeLocalGraphJournal, installReviewedLocalGraph, readyLocalGraphNodes, recordLocalGraphNode, type LocalGraphJournal, type LocalGraphNode, type LocalGraphReview, type LocalGraphProgress } from "./localGraphJournal";
import { actionLocalCommand, parseNamedEdit } from "./namedAction";
import { fetchReviewedInventory } from "./inventoryWorkflowHandoff";
import type { AccountFocusResult } from "./focusAuthority";
import type { WorkflowInventory } from "./localWorkflow";

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const tierOK = (v:unknown): v is string => typeof v === "string" && /^[SABC]$/.test(v);
const domainOK = (v:unknown):v is WorkflowInventory => v === "reminders" || v === "routines";
const titleKey = (s:unknown) => typeof s === "string" ? s.normalize("NFKC").trim().toLowerCase().replace(/\s+/g," ") : "";
const fields = (n:LocalGraphNode) => ({taskId:n.input.taskId,expectedVersion:n.input.version,tier:n.input.tier,timeZone:n.input.timeZone});
export const TASK_GRAPH_GUIDANCE = "In the active Android app, type review task graph set DSA to tier A then set OS to tier S (ordered) or join edits with and (independent). One to four distinct priority edits, optionally followed by then list reminders or then list routines, or then start focus for 25 minutes and/or then pause music (ordered device actions only). Use run, continue, status or cancel task graph followed by the returned UUID. Use review automatic task graph for active-app automatic continuation, or review background task graph for independent edits followed by an explicitly authorized Focus start after sync. Append then expand routine \"Exact name\" for an enabled supported device-only routine snapshot in a foreground graph.";
export const reservedTaskGraph = (text:string) => /^(?:please\s+)?(?:review(?: automatic| background)?|run|continue|status(?: of)?|cancel)\s+task\s+graph\b/i.test(text.trim());
export function parseTaskGraphCommand(text:string) {
  const raw=text.trim();
  const ctl=raw.match(/^(run|continue|status|cancel) task graph ([a-f0-9-]+)$/);
  if(ctl && UUID.test(ctl[2])) return {kind:ctl[1] as "run"|"continue"|"status"|"cancel",id:ctl[2]};
  const split=splitTaskGraphReview(raw);
  if(!split) return null;
  const {parts,ordered,domain,minutes,pause,automatic,background}=split;
  const edits: {title:string;tier:string}[]=[];
  for(const part of parts) {
    const named=parseNamedEdit(part), cmd=named && actionLocalCommand(named);
    if(!cmd || cmd.kind!=="prioritize" || !tierOK(cmd.tier)) return null;
    edits.push({title:cmd.target,tier:cmd.tier});
  }
  if(new Set(edits.map(e=>titleKey(e.title))).size!==edits.length) return null;
  return {kind:"review" as const,edits,ordered,domain,minutes,pause,automatic,background};
}
export type TaskGraphDevicePort={
  startFocus:(minutes:number,current:()=>boolean)=>Promise<AccountFocusResult>;
  pauseMusic:(current:()=>boolean)=>Promise<{success:boolean;state?:Record<string,unknown>}>;
};
const focusMinutes=(v:unknown):v is number=>typeof v==="number" && Number.isInteger(v) && v>=1 && v<=180;
function allowedNode(_review:LocalGraphReview,n:LocalGraphNode) {
  if(n.capabilityId==="inventory.read") return Object.keys(n.input).join(",")==="domain" && domainOK(n.input.domain);
  if(n.capabilityId==="focus.start") return Object.keys(n.input).join(",")==="minutes" && focusMinutes(n.input.minutes);
  if(n.capabilityId==="audio.pause") return Object.keys(n.input).length===0;
  const p=n.input;
  return n.capabilityId==="task.set_tier" && Object.keys(p).sort().join(",")==="priorTier,taskId,tier,timeZone,title,version" &&
    typeof p.taskId==="string" && !!p.taskId && p.taskId.length<=200 && typeof p.title==="string" && !!p.title && p.title.length<=200 &&
    typeof p.version==="number" && Number.isSafeInteger(p.version) && p.version>=0 && p.version<Number.MAX_SAFE_INTEGER &&
    tierOK(p.tier) && tierOK(p.priorTier) && p.tier!==p.priorTier && typeof p.timeZone==="string" && !!p.timeZone && p.timeZone.length<=100;
}
function allowedReview(r:LocalGraphReview,account:string,nonce:string) {
  const edits=r.nodes.filter(n=>n.capabilityId==="task.set_tier"), terminals=r.nodes.slice(edits.length);
  if(r.account!==account || r.nonce!==nonce || edits.length<1 || edits.length>4 || terminals.length>2 ||
    !r.nodes.every(n=>allowedNode(r,n)) || new Set(edits.map(n=>n.input.taskId)).size!==edits.length || new Set(edits.map(n=>titleKey(n.input.title))).size!==edits.length) return false;
  const ordered=edits.some(n=>n.dependsOn.length>0);
  if(r.routineSnapshot && (r.continuation==="background" || !terminals.length || terminals.some(n=>n.capabilityId!=="focus.start" && n.capabilityId!=="audio.pause"))) return false;
  if(r.continuation==="background" && (ordered || terminals.length!==1 || terminals[0].capabilityId!=="focus.start")) return false;
  return edits.every((n,i)=>r.nodes[i]===n && n.id===`edit${i+1}` && JSON.stringify(n.dependsOn)===JSON.stringify(ordered&&i?[edits[i-1].id]:[])) &&
    (terminals.length!==2 || terminals[0].capabilityId==="focus.start" && terminals[1].capabilityId==="audio.pause") &&
    terminals.every((n,i)=>n.id===({"inventory.read":"inventory","focus.start":"focus","audio.pause":"audio"} as Record<string,string>)[n.capabilityId] &&
      JSON.stringify(n.dependsOn)===JSON.stringify(i?[terminals[i-1].id]:edits.map(e=>e.id)));
}
const touches=(m:OutboxMutation,id:unknown)=>m.entityId===id || m.payload.taskId===id || m.payload.instanceId===id;
function targetOK(row:Record<string,unknown>|undefined,account:string,p:Record<string,unknown>,rows:Record<string,unknown>[],pending:OutboxMutation[]) {
  return !!row && row.id===p.taskId && row.userId===account && row.title===p.title && row.version===p.version && row.tier===p.priorTier &&
    (row.type==="DAILY" || row.type==="BACKLOG") && !row.templateId && row.isSkipped!==true && row._pendingLocal!==true &&
    rows.filter(r=>titleKey(r.title)===titleKey(p.title)).length===1 && !pending.some(m=>touches(m,p.taskId));
}
function validTerminalEvidence(n:LocalGraphNode,p:LocalGraphProgress) {
  if(n.capabilityId==="focus.start") {
    if(p.state==="applied") return new RegExp(`^focus-start:${n.input.minutes}:(SCHEDULED|CANCELLED|STALE|UNCERTAIN)$`).test(p.evidenceId);
    return p.state!=="rejected" && (p.state!=="uncertain" || p.evidenceId==="focus-start-uncertain");
  }
  if(n.capabilityId==="audio.pause") {
    if(p.state==="applied") return p.evidenceId==="audio-pause-acknowledged";
    return p.state!=="rejected" && (p.state!=="uncertain" || p.evidenceId==="audio-pause-uncertain");
  }
  if(p.state==="applied") {const m=p.evidenceId.match(/^inventory-count:(0|[1-9]\d{0,2})$/);return !!m && Number(m[1])<=(n.input.domain==="reminders"?100:50);}
  return p.state!=="rejected" && (p.state!=="uncertain" || p.evidenceId==="inventory-read-uncertain");
}
type StepResult = {journal:LocalGraphJournal; archived?:boolean; queued:number; read?:{node:LocalGraphNode;token:string}; stale?:boolean};
/** Claim and outbox admission are a single transaction. ACKs are written by
 * the existing sync engine to both the operation receipt and graph journal. */
async function advance(account:string,nonce:string,id:string,kind:"run"|"continue"|"status"|"cancel"|"automatic"|"background",current:()=>boolean,deviceAvailable=false,proof?:{operationId:string;minutes:number}):Promise<StepResult|null> {
  return localTransaction(account,["meta","tasks","outbox"],kind==="status"?"readonly":"readwrite",tx=>{
    const meta=tx.objectStore("meta"), outbox=tx.objectStore("outbox"), key=LOCAL_GRAPH_PREFIX+id;
    const graph=meta.get(key), archived=meta.get(LOCAL_GRAPH_ARCHIVE_PREFIX+id), profile=meta.get("userProfile"), rows=tx.objectStore("tasks").getAll(), pending=outbox.getAll(), last=meta.get("lastEnqueuedAt"), since=meta.get("offlineSince"), count=meta.count(IDBKeyRange.bound(WORKFLOW_RECEIPT_PREFIX,WORKFLOW_RECEIPT_PREFIX+"\uffff"));
    let result:StepResult|null=null;
    count.onsuccess=()=>{try {
      if(!current() || profile.result?.value?.id!==account) return;
      const j=selectLocalGraphJournal(localGraphRowValue(graph.result),localGraphRowValue(archived.result));
      if(archived.result!==undefined && kind!=="status") return;
      if(!j || j.review.id!==id || !allowedReview(j.review,account,nonce)) return;
      if(kind==="automatic" && (!j.review.continuation || !j.progress.some((p,i)=>j.review.nodes[i].capabilityId==="task.set_tier" && "claim" in p))) return;
      if(kind==="background" && (j.review.continuation!=="background" || !proof || !j.review.nodes.some(n=>n.capabilityId==="focus.start" && n.operationId===proof.operationId && n.input.minutes===proof.minutes))) return;
      const taskNodes=j.review.nodes.filter(n=>n.capabilityId==="task.set_tier");
      const checks=taskNodes.map(n=>({n,receipt:meta.get(WORKFLOW_RECEIPT_PREFIX+n.operationId),deleted:meta.get("deleted:"+n.input.taskId)}));
      checks.at(-1)!.deleted.onsuccess=()=>{try {
        if(!current()) return;
        const now=Date.now(), fresh=now>=j.review.reviewedAt && now<j.review.expires;
        const progress=[...j.progress]; let queued=0, nextAt=Math.max(now,Number(last.result?.value??0)+1), read:StepResult["read"], stale=false;
        const allPending=pending.result as OutboxMutation[];
        for(const {n,receipt} of checks) {
          const p=progress[j.review.nodes.indexOf(n)], row=allPending.find(m=>m.clientMutationId===n.operationId);
          if(p.state==="waiting" || p.state==="cancelled") {if(receipt.result!==undefined || row) return;continue;}
          const r=decodeWorkflowReceipt(receipt.result?.value,n.operationId);
          if(!r || !graphTaskReceiptMatches(j,r,account)) return;
          if(p.state==="applied" && row) return;
          if(p.state==="claimed" && (!row || row.workflowProposalId!==n.operationId || row.entityId!==n.input.taskId || row.operation!=="UPDATE_TASK" || row.entityType!=="TASK" || row.rejected || row.conflictServerTask || JSON.stringify(Object.entries(row.payload).sort())!==JSON.stringify(Object.entries(fields(n)).sort()))) return;
        }
        if(j.review.nodes.some((n,i)=>n.capabilityId!=="task.set_tier" && !validTerminalEvidence(n,progress[i]))) return;
        if(kind==="cancel") {
          for(let i=0;i<progress.length;i++) if(progress[i].state==="waiting") progress[i]={state:"cancelled"};
        } else if(kind!=="status" && fresh && !(kind==="continue" && progress.every(p=>p.state==="waiting"))) {
          const ready=new Set(readyLocalGraphNodes(j));
          for(const {n,deleted} of checks) {
            if(kind==="background" || !ready.has(n.id)) continue;
            if(deleted.result || !targetOK(rows.result.find((r:Record<string,unknown>)=>r.id===n.input.taskId),account,n.input,rows.result,allPending) || count.result+queued>=4096 || !Number.isSafeInteger(nextAt) || nextAt>=Number.MAX_SAFE_INTEGER) {stale=true;continue;}
            const claim={token:crypto.randomUUID(),at:now}, mutation:OutboxMutation={clientMutationId:n.operationId,workflowProposalId:n.operationId,operation:"UPDATE_TASK",entityType:"TASK",entityId:String(n.input.taskId),payload:fields(n),createdAt:nextAt++,retries:0};
            const receipt:LocalWorkflowReceipt={proposalId:n.operationId,turnId:id,queuedAt:mutation.createdAt,graphNode:{nodeId:n.id,token:claim.token},steps:[{taskId:String(n.input.taskId),mutationId:n.operationId,expectedVersion:Number(n.input.version),label:String(n.input.title),reviewedPayload:mutation.payload}]};
            if(!decodeWorkflowReceipt(receipt,n.operationId)) throw Error("Invalid graph task receipt");
            progress[j.review.nodes.indexOf(n)]={state:"claimed",claim};
            outbox.add(mutation);meta.add({key:WORKFLOW_RECEIPT_PREFIX+n.operationId,value:receipt});queued++;
          }
          const inventory=j.review.nodes.find(n=>n.capabilityId!=="task.set_tier" && (kind==="background" ? n.capabilityId==="focus.start" && n.operationId===proof?.operationId && deviceAvailable : n.capabilityId==="inventory.read" || deviceAvailable) && ready.has(n.id));
          if(inventory) {const claim={token:crypto.randomUUID(),at:now};progress[j.review.nodes.indexOf(inventory)]={state:"claimed",claim};read={node:inventory,token:claim.token};}
        }
        const next={...j,progress};
        if(!decodeLocalGraphJournal(next) || !current()) throw Error("Invalid graph admission");
        if(queued) {assertDeviceWritable(account);meta.put({key:"lastEnqueuedAt",value:nextAt-1});if(!since.result?.value) meta.put({key:"offlineSince",value:now});}
        if(queued || read || kind==="cancel") meta.put({key,value:next});
        result={journal:next,queued,read,stale,archived:archived.result!==undefined};
      }catch{tx.abort();}};
    }catch{tx.abort();}};
    return ()=>result;
  });
}
function nodeLabel(n:LocalGraphNode) {
  return n.capabilityId==="task.set_tier" ? `${n.input.title} → tier ${n.input.tier}` : n.capabilityId==="focus.start" ? `Start ${n.input.minutes}-minute unlinked Focus` : n.capabilityId==="audio.pause" ? "Pause music" : `Read ${n.input.domain}`;
}
function describe(j:LocalGraphJournal) {
  return `Task graph ${j.review.id}:\n`+(j.review.routineSnapshot?`Expanded snapshot of ${JSON.stringify(j.review.routineSnapshot.name)}, version ${j.review.routineSnapshot.version}; no server routine-run record.\n`:"")+j.review.nodes.map((n,i)=>{
    const p=j.progress[i];
    const label=nodeLabel(n);
    const status=p.state==="claimed" ? n.capabilityId==="task.set_tier" ? "queued; server confirmation pending" : "claimed; outcome uncertain; no replay" : p.state==="applied" && n.capabilityId==="inventory.read" ? `${(p.evidenceId.split(":"))[1]} records returned (historical)` : p.state==="applied" && n.capabilityId==="focus.start" ? `timer start recorded (historical); alarm scheduler ${p.evidenceId.split(":")[2]}; delivery unverified` : p.state==="applied" && n.capabilityId==="audio.pause" ? "paused state acknowledged (historical)" : p.state;
    return `${label}: ${status}`;
  }).join("\n")+(j.review.continuation==="background" ? "\nExplicitly authorized background Focus continuation may run after native-authorized sync. Use continue task graph with the UUID to advance manually." : j.review.continuation==="foreground" ? "\nExplicitly authorized automatic continuation is eligible only while the Android app is active. Use continue task graph with the UUID to advance manually." : "\nNo waiting node is dispatched automatically; use continue task graph with the UUID after sync.")+" Cancellation preserves already admitted operations.";
}
export async function taskGraphCommand(account:string,nonce:string,text:string,current:()=>boolean,onQueued:()=>void=()=>{},request:typeof fetch=fetch,device?:TaskGraphDevicePort,allowAI=false):Promise<string> {
  let id="";
  const unavailable=()=>`Task graph${id?` ${id}`:""} could not be confirmed. Check its status; already admitted effects will not be replayed as new operations.`;
  const live=()=>{try {if(!current()) return false;assertDeviceWritable(account);return true;}catch{return false;}};
  try {
    if(!live() || !UUID.test(nonce)) return TASK_GRAPH_GUIDANCE;
    let c=parseTaskGraphCommand(text);
    let routineSnapshot:RoutineGraphSnapshot|undefined;
    if(/\bthen\s+expand\s+routine\b/i.test(text)) {
      const expansion=splitRoutineGraphExpansion(text);
      const base=expansion && parseTaskGraphCommand(expansion.base);
      if(!expansion || !base || base.kind!=="review" || base.background || base.domain || base.minutes!==undefined || base.pause) return TASK_GRAPH_GUIDANCE;
      const resolved=await fetchRoutineGraphSnapshot(account,expansion.name,live,request);
      if(!resolved || !live()) return "No unique enabled routine with fully supported device steps matched. Nothing was queued.";
      routineSnapshot=resolved.snapshot;
      c={...base,minutes:resolved.minutes,pause:resolved.pause};
    } else if(!c && allowAI) {
      const canonical=await requestTaskGraphPlan(account,text,live,request);
      if(canonical && live()) c=parseTaskGraphCommand(canonical);
    }
    if(!c || !live()) return TASK_GRAPH_GUIDANCE;
    if(c.kind==="review") {
      const rows=await getLocalTasks(account), pending=await getOutbox(account), now=Date.now(), nodes:LocalGraphNode[]=[];
      for(const [i,edit] of c.edits.entries()) {
        const matches=rows.filter(r=>titleKey(r.title)===titleKey(edit.title)), row=matches[0];
        if(matches.length!==1 || !row) return "No unique eligible task matched. Nothing was queued.";
        const input={taskId:row.id,title:row.title,version:row.version,priorTier:row.tier,tier:edit.tier,timeZone:Intl.DateTimeFormat().resolvedOptions().timeZone||"UTC"};
        const n:LocalGraphNode={id:`edit${i+1}`,operationId:crypto.randomUUID(),capabilityId:"task.set_tier",input,dependsOn:c.ordered&&i?[`edit${i}`]:[]};
        if(!targetOK(row,account,input,rows,pending)) return "A task is stale, pending or ineligible. Nothing was queued.";
        nodes.push(n);
      }
      if(c.domain) nodes.push({id:"inventory",operationId:crypto.randomUUID(),capabilityId:"inventory.read",input:{domain:c.domain},dependsOn:nodes.map(n=>n.id)});
      if(c.minutes!==undefined) nodes.push({id:"focus",operationId:crypto.randomUUID(),capabilityId:"focus.start",input:{minutes:c.minutes},dependsOn:nodes.map(n=>n.id)});
      if(c.pause) nodes.push({id:"audio",operationId:crypto.randomUUID(),capabilityId:"audio.pause",input:{},dependsOn:c.minutes!==undefined?["focus"]:nodes.map(n=>n.id)});
      id=crypto.randomUUID();const review={id,account,nonce,reviewedAt:now,expires:now+600_000,nodes,...(routineSnapshot?{routineSnapshot}:{}),...(c.background?{continuation:"background" as const}:c.automatic?{continuation:"foreground" as const}:{})};
      if(!allowedReview(review,account,nonce) || !await installReviewedLocalGraph(review,live,allowedNode) || !live()) return unavailable();
      return `Reviewed task graph ${id} (${c.ordered?"ordered":"independent"} edits): ${nodes.map(n=>n.capabilityId==="task.set_tier"?`${n.input.title} (version ${n.input.version}): tier ${n.input.priorTier} → ${n.input.tier}`:`${nodeLabel(n)} only after its prerequisites are confirmed`).join("; ")}. Existing running or paused Focus will not be replaced. ${routineSnapshot?`Expanded snapshot of ${JSON.stringify(routineSnapshot.name)}, version ${routineSnapshot.version}; these exact actions are authorized independently of later routine edits. No server routine-run record will be created. `:""}${c.background?"After confirmation, Focus may start automatically in the foreground or during a native-authorized post-conversation sync pass, even when the app is hidden; all independent edits must be server-confirmed first. Cancellation or expiry prevents new claims.":c.automatic?"After confirmation, eligible actions (including device effects) may execute automatically only while the Android app is active and visible.":"Device actions require explicit foreground continuation; no automatic dispatch."} Nothing was queued. Type run task graph ${id} within ten minutes to authorize these exact operations.`;
    }
    id=c.id;
    const result=await advance(account,nonce,id,c.kind,live,!!device);
    if(!result || !live()) return unavailable();
    if(result.queued) onQueued();
    if(c.kind==="continue" && result.journal.progress.every(p=>p.state==="waiting")) return `No node was admitted. Type run task graph ${id} to authorize this review.`;
    if(result.read && !await dispatchGraphTerminal(account,result,live,request,device)) return unavailable();
    const latest=result.read ? (await advance(account,nonce,id,"status",live))?.journal : result.journal;
    return latest && live() && allowedReview(latest.review,account,nonce) ? describe(latest)+(result.archived?"\nArchived historical graph; any waiting nodes expired and are permanently closed. No further execution is allowed.":"")+(result.stale?"\nAn eligible task changed or admission capacity was exhausted. Review again before changing it.":"") : unavailable();
  }catch{return unavailable();}
}

async function dispatchGraphTerminal(account:string,result:StepResult,live:()=>boolean,request:typeof fetch,device?:TaskGraphDevicePort):Promise<boolean> {
  if(!result.read) return false;
  {
      const {node,token}=result.read, review=result.journal.review, eligible=()=>live()&&Date.now()>=review.reviewedAt&&Date.now()<review.expires;
      let evidenceId="inventory-read-uncertain", state:"applied"|"uncertain"="uncertain";
      try {
        if(node.capabilityId==="inventory.read" && domainOK(node.input.domain)) {
          const evidence=await fetchReviewedInventory(account,node.input.domain,eligible,request);
          if(evidence) {state="applied";evidenceId=`inventory-count:${evidence.count}`;}
        } else if(node.capabilityId==="focus.start" && device && focusMinutes(node.input.minutes)) {
          evidenceId="focus-start-uncertain";
          if(eligible()) {
            const effect=await device.startFocus(node.input.minutes,eligible);
            if(effect.ok && effect.committedAt && effect.session.endsAt===effect.committedAt+node.input.minutes*60_000 && effect.state.state==="running" && effect.state.durationSeconds===node.input.minutes*60 && effect.state.taskId===null && effect.state.taskTitle===null) {
              const alarm=effect.alarmStatus;
              state="applied";evidenceId=`focus-start:${node.input.minutes}:${alarm==="SCHEDULED" || alarm==="CANCELLED" || alarm==="STALE"?alarm:"UNCERTAIN"}`;
            }
          }
        } else if(node.capabilityId==="audio.pause" && device) {
          evidenceId="audio-pause-uncertain";
          if(eligible()) {const effect=await device.pauseMusic(eligible);if(effect.success && effect.state?.playing===false) {state="applied";evidenceId="audio-pause-acknowledged";}}
        }
      }catch{/* retain uncertain evidence */}
      if(!live() || !await recordLocalGraphNode(review,{id:node.id,operationId:node.operationId,token,state,evidenceId},live)) return false;
    }
  return true;
}

/** Only previously admitted, explicitly automatic foreground reviews are discovered.
 * Revalidate policy and progress inside advance, never trust the discovery snapshot.
 * The bounded loop advances terminal chains; task ACKs require a later sync event. */
export async function continueAutomaticTaskGraphs(account:string,nonce:string,current:()=>boolean,onQueued:()=>void,request:typeof fetch=fetch,device?:TaskGraphDevicePort):Promise<void> {
  const live=()=>{try {if(!current()) return false;assertDeviceWritable(account);return true;}catch{return false;}};
  if(!live() || !UUID.test(nonce)) return;
  const ids=await localTransaction(account,["meta"],"readonly",tx=>{
    const meta=tx.objectStore("meta"),profile=meta.get("userProfile"),rows=meta.getAll(IDBKeyRange.bound(LOCAL_GRAPH_PREFIX,LOCAL_GRAPH_PREFIX+"\uffff"),257);
    return ()=>{
      if(!live() || profile.result?.value?.id!==account || rows.result.length>256) return [];
      const now=Date.now();
      return rows.result.flatMap(row=>{
        const j=decodeLocalGraphJournal(row.value);
        return j && row.key===LOCAL_GRAPH_PREFIX+j.review.id && !!j.review.continuation && allowedReview(j.review,account,nonce) &&
          now>=j.review.reviewedAt && now<j.review.expires && j.progress.some((p,i)=>j.review.nodes[i].capabilityId==="task.set_tier" && "claim" in p) && readyLocalGraphNodes(j).length ? [j.review.id]:[];
      });
    };
  });
  for(const id of ids) {
    for(let i=0;i<8 && live();i++) {
      try {
        const result=await advance(account,nonce,id,"automatic",live,!!device);
        if(!result || !live()) break;
        if(result.queued) onQueued();
        if(!result.read || !await dispatchGraphTerminal(account,result,live,request,device)) break;
      } catch {break;}
    }
  }
}

/** Read-only discovery: a sync grant is not a device-effect grant. Recheck all
 * task receipts and the outbox with the same admission validator. */
export async function inspectBackgroundTaskGraph(account:string,nonce:string,current:()=>boolean):Promise<string|null> {
  if(!current() || !UUID.test(nonce)) return null;
  const ids=await localTransaction(account,["meta"],"readonly",tx=>{
    const meta=tx.objectStore("meta"),profile=meta.get("userProfile"),rows=meta.getAll(IDBKeyRange.bound(LOCAL_GRAPH_PREFIX,LOCAL_GRAPH_PREFIX+"\uffff"),257);
    return ()=>!current() || profile.result?.value?.id!==account || rows.result.length>256 ? [] : rows.result.flatMap(row=>{
      const j=decodeLocalGraphJournal(row.value);
      return j && row.key===LOCAL_GRAPH_PREFIX+j.review.id && j.review.continuation==="background" && allowedReview(j.review,account,nonce) && readyLocalGraphNodes(j).includes("focus") && Date.now()>=j.review.reviewedAt && Date.now()<j.review.expires ? [j.review.id]:[];
    });
  });
  for(const id of ids) {
    const j=(await advance(account,nonce,id,"status",current))?.journal;
    if(!current()) return null;
    if(!j || j.review.continuation!=="background" || Date.now()>=j.review.expires || Date.now()<j.review.reviewedAt || !readyLocalGraphNodes(j).includes("focus")) continue;
    const n=j.review.nodes.find(n=>n.id==="focus")!;
    return `graph:${id}:${n.operationId}:${n.input.minutes}`;
  }
  return null;
}
/** Native-authorized exact proof; never dispatch a read, task write or audio
 * effect under this grant. Revalidate proof and dependencies atomically. */
export async function executeBackgroundTaskGraph(account:string,nonce:string,proof:string,current:()=>boolean,startFocus:TaskGraphDevicePort["startFocus"]):Promise<boolean> {
  const match=proof.match(/^graph:([a-f0-9-]{36}):([a-f0-9-]{36}):([1-9]\d{0,2})$/);
  if(!match || !UUID.test(match[1]) || !UUID.test(match[2]) || !focusMinutes(Number(match[3])) || !current()) return false;
  const live=()=>{try {if(!current()) return false;assertDeviceWritable(account);return true;}catch{return false;}};
  const result=await advance(account,nonce,match[1],"background",live,true,{operationId:match[2],minutes:Number(match[3])});
  if(!result?.read || !live()) return false;
  if(!await dispatchGraphTerminal(account,result,live,async()=>{throw Error("Background graph network unavailable");},{startFocus,pauseMusic:async()=>({success:false})})) return false;
  const j=(await advance(account,nonce,match[1],"status",live))?.journal;
  return !!j && live() && j.progress[j.review.nodes.findIndex(n=>n.operationId===match[2])]?.state==="applied";
}
