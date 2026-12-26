import { assertDeviceWritable } from "../activeDeviceClient";
import type { LocalWorkflowReceipt } from "../offline/workflowReceipts";
import { claimDeviceWorkflow, acknowledgeDeviceWorkflow } from "./deviceWorkflowAdmission";

export const AUDIO_HANDOFF_GUIDANCE = "Check workflow status and type pause reviewed music in the active Android app, within the original ten-minute review window.";
export const reservedAudioHandoff = (text:string) => /^(?:please\s+)?pause\s+reviewed\b/i.test(text.trim());
export const explicitAudioHandoff = (text:string) => /^pause reviewed music[.!]?$/i.test(text.trim());

/** Claim once before crossing into the nontransactional player. A lost
 * acknowledgement is intentionally left claimed; no automatic replay. */
export async function claimAudioHandoff(account:string, nonce:string, current:()=>boolean):Promise<LocalWorkflowReceipt|null> {
  return claimDeviceWorkflow(account,{kind:"audio",nonce},current);
}

async function recordAudioAcknowledgement(account:string, receipt:LocalWorkflowReceipt, current:()=>boolean):Promise<boolean> {
  return acknowledgeDeviceWorkflow(account,receipt,{kind:"audio",at:Date.now()},current);
}

export async function continueReviewedAudio(account:string, nonce:string, current:()=>boolean,
  execute:(eligible:()=>boolean)=>Promise<{success:boolean;state?:Record<string,unknown>}>):Promise<string> {
  const uncertain="The music pause could not be durably confirmed. Check the audio player; Nova will not replay this handoff.";
  try {
    const receipt=await claimAudioHandoff(account,nonce,current);
    if(!receipt) return "No matching ready music handoff. Check workflow status; no playback change was requested.";
    const eligible=()=>{
      if(!current() || Date.now()>=(receipt.audioAfter?.expires??0)) return false;
      try { assertDeviceWritable(account); return true; } catch { return false; }
    };
    if(!eligible()) return uncertain;
    assertDeviceWritable(account);
    const result=await execute(eligible);
    if(!eligible() || !result.success || result.state?.playing!==false || !await recordAudioAcknowledgement(account,receipt,eligible)) return uncertain;
    return "The reviewed music pause was acknowledged and recorded. This is a historical playback acknowledgement.";
  }catch{return uncertain;}
}
