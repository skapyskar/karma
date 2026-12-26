import type { FocusTransition } from "./focusRuntime";
import { executeAccountFocus, type AccountFocusResult } from "./focusAuthority";
import { assertDeviceWritable } from "../activeDeviceClient";
import type { LocalWorkflowReceipt } from "../offline/workflowReceipts";
import { claimDeviceWorkflow, acknowledgeDeviceWorkflow } from "./deviceWorkflowAdmission";

export const FOCUS_HANDOFF_EVENT = "karma:reviewed-focus-handoff";
export type FocusHandoffRequest = { account:string; minutes:number; proposalId:string; startedAt:number };
export const reviewedFocusRequest = (text:string):number|null => {
  const match=text.trim().match(/^start reviewed focus for ([1-9]\d{0,2}) minutes[.!]?$/i);
  const n=Number(match?.[1]); return Number.isInteger(n) && n>=1 && n<=180 ? n : null;
};
export const reservedFocusHandoff = (text:string) => /^start\s+reviewed\s+focus\b/i.test(text.trim());

/** A durable, one-shot claim precedes the nontransactional device effect.
 * A crash after claim must never cause an automatic second start. */
export async function claimFocusHandoff(account:string, nonce:string, minutes:number, current:()=>boolean):Promise<LocalWorkflowReceipt|null> {
  return claimDeviceWorkflow(account,{kind:"focus",nonce,minutes},current);
}
export async function recordFocusStart(account:string, receipt:LocalWorkflowReceipt, startedAt:number, current:()=>boolean):Promise<boolean> {
  return acknowledgeDeviceWorkflow(account,receipt,{kind:"focus",at:startedAt},current);
}
export async function continueReviewedFocus(account:string, nonce:string, minutes:number, current:()=>boolean, execute:(account:string,command:FocusTransition,current:()=>boolean)=>Promise<AccountFocusResult> = executeAccountFocus):Promise<string> {
  try {
    const receipt=await claimFocusHandoff(account,nonce,minutes,current);
    if(!receipt) return "No matching ready Focus handoff. Check workflow status; no new timer was started.";
    if(!current() || Date.now()>=(receipt.focusAfter?.expires??0)) return "The handoff was interrupted. Check the Focus screen; Nova will not replay it.";
    assertDeviceWritable(account);
    // Execute against the foreground runtime's persisted timer, not a mounted
    // component. The UI event is projection-only and cannot start another timer.
    if (!current() || Date.now() >= (receipt.focusAfter?.expires ?? 0)) return "The handoff was interrupted. Check the Focus screen; Nova will not replay it.";
    const eligible=()=>current() && Date.now() < (receipt.focusAfter?.expires ?? 0);
    const result=await execute(account,{kind:"start",minutes,taskId:null,taskTitle:null},eligible);
    const startedAt=result.committedAt;
    if (!result.ok || startedAt === undefined) return "The device start could not be durably confirmed. Check Focus before requesting another timer; Nova will not replay this handoff.";
    const detail:FocusHandoffRequest={account,minutes,proposalId:receipt.proposalId,startedAt};
    try { if (current()) window.dispatchEvent(new CustomEvent(FOCUS_HANDOFF_EVENT,{detail})); } catch { /* A projection failure cannot undo the timer. */ }
    if (!current() || !await recordFocusStart(account,receipt,startedAt,current)) return "The device start could not be durably confirmed. Check Focus before requesting another timer; Nova will not replay this handoff.";
    return `The reviewed ${minutes}-minute Focus start was acknowledged and recorded on this device.${result.alarmStatus === "UNCERTAIN" || result.alarmStatus === "STALE" ? " The completion cue could not be verified." : ""}`;
  }catch{return "The Focus handoff could not be verified. Check workflow status and the Focus screen before retrying.";}
}
