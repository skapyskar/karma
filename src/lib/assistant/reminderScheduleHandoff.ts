import { assertDeviceWritable } from "../activeDeviceClient";
import { localTransaction } from "../offline/db";
import { workflowPrerequisitesApplied, decodeWorkflowReceipt, LATEST_WORKFLOW_KEY, WORKFLOW_RECEIPT_PREFIX, validReviewedScheduleIds, type LocalWorkflowReceipt, type ReminderScheduleReceipt } from "../offline/workflowReceipts";
import { reminderTimeAllowed } from "./reminderPolicy";

export const explicitReminderSchedule = (text:string) => /^schedule reviewed reminder[.!]?$/i.test(text.trim());
export const explicitReminderScheduleRecovery = (text:string) => /^reconcile reviewed reminder schedule[.!]?$/i.test(text.trim());
export type ReviewedSchedulePort = {
  allocate: () => Promise<{deviceId:string; notificationIds:[number,number]}>;
  schedule: (input:{accountId:string; reminderId:string; title:string; scheduledAt:string; deviceId:string; notificationIds:[number,number]}, current:()=>boolean) => Promise<boolean>;
};
const object = (v:unknown):v is Record<string,unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
function eligible(account:string, nonce:string, receipt:LocalWorkflowReceipt, current:()=>boolean) {
  const h=receipt.reminderAfter;
  if (!current() || !h || h.nonce!==nonce || h.state!=="acknowledged" || Date.now()>=h.expires) return false;
  try { assertDeviceWritable(account); return true; } catch { return false; }
}
/** Inspect or compare-and-swap only the exact latest saved reminder. A claim is never reset. */
async function savedReminder(account:string, nonce:string, current:()=>boolean, expected?:LocalWorkflowReceipt, next?:ReminderScheduleReceipt):Promise<LocalWorkflowReceipt|null> {
  if(!current()) return null;
  assertDeviceWritable(account);
  return localTransaction(account,["meta","outbox"],next?"readwrite":"readonly",tx=>{
    let result:LocalWorkflowReceipt|null=null;
    const meta=tx.objectStore("meta"), latest=meta.get(LATEST_WORKFLOW_KEY), profile=meta.get("userProfile");
    profile.onsuccess=()=>{
      const id=latest.result?.value;
      if(profile.result?.value?.id!==account || typeof id!=="string" || !current()) return;
      const row=meta.get(WORKFLOW_RECEIPT_PREFIX+id);
      row.onsuccess=()=>{
        const receipt=decodeWorkflowReceipt(row.result?.value,id);
        if(!receipt?.reminderAfter || !eligible(account,nonce,receipt,current) || !workflowPrerequisitesApplied(receipt) || (expected && JSON.stringify(receipt)!==JSON.stringify(expected))) return;
        const pending=receipt.steps.map(s=>tx.objectStore("outbox").get(s.mutationId));
        pending[pending.length-1].onsuccess=()=>{
          if(pending.some(r=>r.result) || !eligible(account,nonce,receipt,current)) return;
          if(!next){result=receipt;return;}
          try {
            const updated={...receipt,reminderAfter:{...receipt.reminderAfter!,schedule:next}};
            if(!decodeWorkflowReceipt(updated,id)) return;
            meta.put({key:WORKFLOW_RECEIPT_PREFIX+id,value:updated}); result=updated;
          } catch { tx.abort(); }
        };
      };
    };
    return ()=>result;
  });
}
async function exactRecord(account:string, receipt:LocalWorkflowReceipt, current:()=>boolean, request:typeof fetch) {
  if(!current()) return null;
  const response=await request(`/api/assistant/reminders?clientRequestId=${encodeURIComponent(receipt.proposalId)}`,{method:"GET",headers:{"X-Karma-Account":account},cache:"no-store"});
  if(!current() || !response.ok) return null;
  const data:unknown=await response.json(), h=receipt.reminderAfter!;
  if(!current() || !object(data) || !object(data.reminder)) return null;
  const p=data.reminder;
  if(p.clientRequestId!==receipt.proposalId || p.id!==h.reminderId || p.title!==h.spec.title || p.scheduledAt!==h.spec.scheduledAt || p.timeZone!==h.spec.timeZone || p.taskId!==null || p.repeatDays!==null || !Array.isArray(p.deliveries)) return null;
  return p;
}
const UNCERTAIN="Android scheduling or its server receipt could not be durably confirmed. Check the saved reminder before taking further action. No scheduling replay will be attempted. Notification delivery is not confirmed.";
/** Separate typed foreground consent, not inherited from a server-save approval. */
export async function scheduleReviewedReminder(account:string,nonce:string,current:()=>boolean,port:ReviewedSchedulePort,request:typeof fetch=fetch):Promise<string> {
  try {
    const original=await savedReminder(account,nonce,current), h=original?.reminderAfter;
    if(!original || !h || h.schedule || !reminderTimeAllowed(h.spec.scheduledAt)) return "No matching unscheduled reviewed reminder in the original review window. No Android scheduling was attempted.";
    const live=()=>eligible(account,nonce,original,current) && reminderTimeAllowed(h.spec.scheduledAt);
    const record=await exactRecord(account,original,live,request);
    // Do not replace schedules made by another path/device, or revive a cancelled/failed reminder.
    if(!record || record.status!=="PENDING_DELIVERY" || !Array.isArray(record.deliveries) || record.deliveries.length!==0 || !live()) return "The exact saved reminder is not verified as unscheduled. No Android scheduling was attempted.";
    const allocation=await port.allocate();
    if(!live() || !uuid.test(allocation.deviceId) || !validReviewedScheduleIds(allocation.notificationIds)) return UNCERTAIN;
    const claim:ReminderScheduleReceipt={...allocation,state:"claimed",claimedAt:Date.now()};
    const claimed=await savedReminder(account,nonce,live,original,claim);
    if(!claimed || !live()) return UNCERTAIN;
    if(!await port.schedule({accountId:account,reminderId:h.reminderId!,...h.spec,...allocation},live) || !live()) return UNCERTAIN;
    const accepted:ReminderScheduleReceipt={...claim,state:"accepted",acceptedAt:Date.now()};
    const saved=await savedReminder(account,nonce,live,claimed,accepted);
    if(!saved || !live()) return UNCERTAIN;
    const response=await request(`/api/assistant/reminders/${encodeURIComponent(h.reminderId!)}/delivery`,{method:"POST",headers:{"Content-Type":"application/json","X-Karma-Account":account},body:JSON.stringify({...allocation,notificationId:allocation.notificationIds[0],status:"scheduled",clientRequestId:original.proposalId})});
    if(!live() || !response.ok) return UNCERTAIN;
    const data:unknown=await response.json();
    if(!live() || !object(data) || data.recorded!==true || data.status!=="scheduled") return UNCERTAIN;
    const recorded=await savedReminder(account,nonce,live,saved,{...accepted,state:"recorded",recordedAt:Date.now()});
    return recorded && live() ? `Android accepted the reviewed schedule for “${h.spec.title}” and the server scheduling receipt was recorded. Notification delivery is not confirmed.` : UNCERTAIN;
  } catch { return UNCERTAIN; }
}
/** Recover only a matching server receipt after a durable local Android acknowledgement. No POST or scheduling replay. */
export async function reconcileReviewedReminderSchedule(account:string,nonce:string,current:()=>boolean,request:typeof fetch=fetch):Promise<string> {
  try {
    const original=await savedReminder(account,nonce,current), schedule=original?.reminderAfter?.schedule;
    if(!original || schedule?.state!=="accepted") return "No matching locally acknowledged schedule with an uncertain server receipt. No Android scheduling was attempted.";
    const live=()=>eligible(account,nonce,original,current);
    const p=await exactRecord(account,original,live,request);
    if(!p || p.status!=="SCHEDULED" || !Array.isArray(p.deliveries) || !p.deliveries.some(d=>object(d) && d.deviceId===schedule.deviceId && d.status==="scheduled" && d.notificationId===schedule.notificationIds[0] && JSON.stringify(d.notificationIds)===JSON.stringify(schedule.notificationIds))) return UNCERTAIN;
    const recorded=await savedReminder(account,nonce,live,original,{...schedule,state:"recorded",recordedAt:Date.now()});
    return recorded && live() ? "The original Android scheduling receipt is confirmed and recorded. No scheduling or creation request was replayed. Notification delivery is not confirmed." : UNCERTAIN;
  } catch { return UNCERTAIN; }
}
