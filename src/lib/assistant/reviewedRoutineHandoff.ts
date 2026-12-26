import { assertDeviceWritable } from "../activeDeviceClient";
import { localTransaction } from "../offline/db";
import { workflowPrerequisitesApplied, decodeWorkflowReceipt, LATEST_WORKFLOW_KEY, WORKFLOW_RECEIPT_PREFIX } from "../offline/workflowReceipts";
import { reviewedRoutineIdentity, reviewedRoutineSteps, type ReviewedRoutineStep } from "./reviewedRoutineSpec";

const PREFIX = "nova.reviewed-routine.v1:";
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const idOK = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(v);
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const nameOK = (v: unknown): v is string => typeof v === "string" && v.length >= 2 && v.length <= 50 && v.trim() === v && !/[\u0000-\u001f\u007f]/.test(v);
type Review = { id: string; name: string; version: number; steps: ReviewedRoutineStep[]; token: string; state: "reviewed" | "claimed" | "recorded" | "cancelled"; runId?: string; status?: string };
const statuses = ["COMPLETED", "FAILED", "PARTIALLY_COMMITTED", "AWAITING_APPROVAL"];
function validReview(v: unknown): v is Review {
  return object(v) && idOK(v.id) && nameOK(v.name) && typeof v.version === "number" && Number.isSafeInteger(v.version) && v.version > 0 && reviewedRoutineSteps(v.steps) && typeof v.token === "string" && UUID.test(v.token) && ["reviewed","claimed","recorded","cancelled"].includes(String(v.state)) && (v.state === "recorded" ? idOK(v.runId) && statuses.includes(String(v.status)) : v.runId === undefined && v.status === undefined);
}
export const REVIEWED_ROUTINE_GUIDANCE = "After a reviewed routine inventory read, type preview reviewed routine <exact name> in the active Android app. Review the returned version and steps before typing its exact run confirmation. Only server-only routines are supported here.";
export const reservedReviewedRoutine = (text: string) => /^(?:please\s+)?(?:preview|run|cancel|status of)\s+reviewed\s+routine\b/i.test(text.trim());
export function parseReviewedRoutineCommand(text: string) {
  const preview = text.trim().match(/^preview reviewed routine (.+)$/i);
  if (preview && nameOK(preview[1])) return {kind:"preview" as const, name:preview[1]};
  const run = text.trim().match(/^run reviewed routine ([a-f0-9-]+)$/);
  if (run && UUID.test(run[1])) return {kind:"run" as const, token:run[1]};
  if (/^cancel reviewed routine$/i.test(text.trim())) return {kind:"cancel" as const};
  if (/^status of reviewed routine$/i.test(text.trim())) return {kind:"status" as const};
  return null;
}
type Bound = { proposalId: string; expires: number; review: Review | null };
/** Separate review, tied to the latest acknowledged routine inventory. CAS and prerequisite checks share one transaction. */
async function bound(account: string, nonce: string, current: () => boolean, expected?: Bound, next?: Review): Promise<Bound | null> {
  if (!current()) return null;
  assertDeviceWritable(account);
  return localTransaction(account,["meta","outbox"],next ? "readwrite" : "readonly",tx=>{
    let result: Bound | null = null;
    const meta=tx.objectStore("meta"), latest=meta.get(LATEST_WORKFLOW_KEY), profile=meta.get("userProfile");
    profile.onsuccess=()=>{
      const id=latest.result?.value;
      if (profile.result?.value?.id!==account || typeof id!=="string" || !current() || (expected && id!==expected.proposalId)) return;
      const row=meta.get(WORKFLOW_RECEIPT_PREFIX+id), review=meta.get(PREFIX+id);
      review.onsuccess=()=>{
        const receipt=decodeWorkflowReceipt(row.result?.value,id), h=receipt?.inventoryAfter;
        const stored: unknown=review.result?.value;
        if (!receipt || !h || h.domain!=="routines" || h.state!=="acknowledged" || h.nonce!==nonce || !workflowPrerequisitesApplied(receipt) || (stored!==undefined && !validReview(stored))) return;
        const pending=receipt.steps.map(s=>tx.objectStore("outbox").get(s.mutationId));
        pending[pending.length-1].onsuccess=()=>{
          if (pending.some(r=>r.result) || !current() || Date.now()>=h.expires || Date.now()<h.expires-600_000) return;
          const old: Bound={proposalId:id,expires:h.expires,review:validReview(stored)?stored:null};
          if (expected && JSON.stringify(old)!==JSON.stringify(expected)) return;
          if (!next) {result=old;return;}
          try { assertDeviceWritable(account); if (!validReview(next)) return; meta.put({key:PREFIX+id,value:next});result={...old,review:next}; } catch {tx.abort();}
        };
      };
    };
    return ()=>result;
  });
}
const UNCERTAIN = "The reviewed routine outcome could not be durably confirmed. Check routine history; no run will be replayed.";
export async function reviewedRoutineCommand(account:string,nonce:string,text:string,current:()=>boolean,request:typeof fetch=fetch):Promise<string> {
  try {
    const command=parseReviewedRoutineCommand(text);
    if (!command) return REVIEWED_ROUTINE_GUIDANCE;
    const original=await bound(account,nonce,current);
    if (!original) return "No matching confirmed routine inventory in the original review window. No routine was run.";
    const live=()=>{if (!current() || Date.now()>=original.expires) return false;try{assertDeviceWritable(account);return true;}catch{return false;}};
    const review=original.review;
    if (command.kind==="status") return review ? `Reviewed routine ${review.name}, version ${review.version}: ${review.state==="claimed"?"claimed; outcome uncertain":review.state==="recorded"?`server status ${review.status} (historical)`:review.state}.` : "No routine has been reviewed for this inventory.";
    if (command.kind==="cancel") {
      if (review?.state!=="reviewed") return "No unclaimed routine review to cancel. Admitted effects cannot be undone here.";
      return await bound(account,nonce,live,original,{...review,state:"cancelled"}) ? "The reviewed routine was cancelled before admission." : UNCERTAIN;
    }
    if (command.kind==="preview") {
      if (review || !live()) return "A routine review already exists for this inventory. Use its confirmation or check its status; start a new workflow for another routine.";
      const response=await request("/api/assistant/routines",{method:"GET",headers:{"X-Karma-Account":account},cache:"no-store"});
      if (!live() || !response.ok) return "Routine preview unavailable. No routine was run.";
      const data:unknown=await response.json();
      if (!live() || !object(data) || data.reviewedServerRoutineVersion!==1 || !Array.isArray(data.routines) || data.routines.length>50) return "Compatible routine preview unavailable. No routine was run.";
      const rows=data.routines.filter(r=>object(r)&&r.name===command.name);
      if (rows.length!==1) return "No unique exact routine name found. No routine was run.";
      const r=rows[0];
      if (!idOK(r.id)||!nameOK(r.name)||r.enabled!==true||!Number.isSafeInteger(r.version)||r.version<1||!reviewedRoutineSteps(r.steps)) return "Only enabled server-only routines can be reviewed here. No routine was run.";
      const next:Review={id:r.id,name:r.name,version:r.version,steps:r.steps,token:crypto.randomUUID(),state:"reviewed"};
      if (!await bound(account,nonce,live,original,next) || !live()) return UNCERTAIN;
      return `Review routine “${next.name}” version ${next.version}:\n${next.steps.map((s,i)=>`${i+1}. ${s.capabilityId}: ${JSON.stringify(s.input)}`).join("\n")}\nTo authorize these exact steps, type run reviewed routine ${next.token} within the original review window. No routine has run yet.`;
    }
    if (!review || review.state!=="reviewed" || command.token!==review.token || !live()) return "No matching unclaimed routine review. No routine was run.";
    const bytes=new TextEncoder().encode(reviewedRoutineIdentity(review.id,review.name,review.version,review.steps));
    const fingerprint=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),b=>b.toString(16).padStart(2,"0")).join("");
    const claimed=await bound(account,nonce,live,original,{...review,state:"claimed"});
    if (!claimed || !live()) return UNCERTAIN;
    const response=await request(`/api/assistant/routines/${encodeURIComponent(review.id)}/run`,{method:"POST",headers:{"Content-Type":"application/json","X-Karma-Account":account},body:JSON.stringify({confirmed:true,requestId:review.token,expectedVersion:review.version,reviewedServerOnly:true,reviewedFingerprint:fingerprint})});
    if (!live() || !response.ok) return UNCERTAIN;
    const data:unknown=await response.json();
    if (!live() || !object(data) || data.routineId!==review.id || data.routineVersion!==review.version || data.requestId!==review.token || !idOK(data.runId) || typeof data.status!=="string" || !statuses.includes(data.status) || !Array.isArray(data.results)) return UNCERTAIN;
    if (data.status==="COMPLETED" && (data.results.length!==review.steps.length || !data.results.every((r,i)=>object(r)&&r.ordinal===i+1&&r.capabilityId===review.steps[i].capabilityId&&r.ok===true))) return UNCERTAIN;
    const recorded=await bound(account,nonce,live,claimed,{...review,state:"recorded",runId:data.runId,status:data.status});
    return recorded && live() ? `Reviewed routine “${review.name}” server status: ${data.status} (recorded). Check routine history for individual step results. No device action was authorized.` : UNCERTAIN;
  } catch {return UNCERTAIN;}
}
