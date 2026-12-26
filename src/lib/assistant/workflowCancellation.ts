import { assertDeviceWritable } from "../activeDeviceClient";
import { cancelPendingWorkflowContinuation } from "../offline/workflowReceipts";

export const WORKFLOW_CANCELLATION_GUIDANCE = "To revoke an unstarted continuation, type cancel pending workflow continuation in the active Android app. Already queued task edits and admitted device effects are not undone.";
// Reserve malformed extensions too; they must not become provider actions.
export const reservedWorkflowCancellation = (text:string) => /^(?:please\s+)?cancel\s+(?:the\s+)?pending\s+workflow\b/i.test(text.trim());
export const explicitWorkflowCancellation = (text:string) => /^cancel pending workflow continuation[.!]?$/i.test(text.trim());

export async function cancelReviewedContinuation(account:string,nonce:string,current:()=>boolean):Promise<string> {
  const outcome=await cancelPendingWorkflowContinuation(account,nonce,current,()=>assertDeviceWritable(account));
  switch(outcome) {
    case "cancelled": return "The pending workflow continuation was cancelled. Already queued task changes are unchanged. No running timer was stopped or playback changed by cancellation.";
    case "already_cancelled": return "That workflow continuation is already cancelled. No further changes were made.";
    case "no_workflow": return "There is no recorded local workflow on this device.";
    case "not_cancellable": return "No unadmitted continuation can be cancelled for the latest workflow. Check workflow status and the relevant device controls; already queued edits or claimed device effects cannot be undone here.";
    default: return "I could not verify cancellation. Check workflow status before relying on it.";
  }
}
