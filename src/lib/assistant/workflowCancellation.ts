import { assertDeviceWritable } from "../activeDeviceClient";
import { cancelPendingWorkflowContinuation } from "../offline/workflowReceipts";

export const WORKFLOW_CANCELLATION_GUIDANCE = "To revoke an unstarted continuation, type cancel pending workflow continuation in the active Android app. Already queued task edits and admitted device effects are not undone.";
const normalizeCommand = (text:string) => text.normalize("NFKC").trim().replace(/\s+/g, " ");
const reservedCancellationForms = [
  /^(?:please\s+)?cancel\s+(?:the\s+)?pending\s+workflow\b/i,
  /^(?:please\s+)?pending\s+workflow(?:\s+continuation)?(?:\s+ko)?\s+(?:cancel|radd)\b/i,
  /^(?:कृपया\s+)?(?:मेरी\s+)?(?:पेंडिंग|लंबित)\s+(?:वर्कफ़्लो|workflow)\s+(?:continuation|कंटिन्यूएशन|निरंतरता)\b/i,
  /^(?:कृपया\s+)?(?:pending\s+)?workflow\s+continuation\s+(?:को\s+)?(?:cancel|रद्द)\b/i,
];
// Reserve malformed extensions too; they must not become provider actions.
export const reservedWorkflowCancellation = (text:string) => reservedCancellationForms.some(pattern => pattern.test(normalizeCommand(text)));
const explicitCancellationForms = [
  /^(?:please\s+)?cancel\s+(?:the\s+)?pending\s+workflow\s+continuation[.!]?$/i,
  /^(?:please\s+)?pending\s+workflow\s+continuation(?:\s+ko)?\s+(?:cancel|radd)\s+(?:kar\s+do|kar\s+dena)[.!]?$/i,
  /^(?:कृपया\s+)?(?:मेरी\s+)?(?:पेंडिंग|लंबित)\s+(?:वर्कफ़्लो|workflow)\s+(?:continuation|कंटिन्यूएशन|निरंतरता)\s+(?:को\s+)?(?:cancel\s+कर\s+दो|रद्द\s+कर\s+दो)[।.]?$/i,
  /^(?:कृपया\s+)?(?:pending\s+)?workflow\s+continuation\s+(?:को\s+)?(?:cancel\s+कर\s+दो|रद्द\s+कर\s+दो)[।.]?$/i,
];
export const explicitWorkflowCancellation = (text:string) => explicitCancellationForms.some(pattern => pattern.test(normalizeCommand(text)));

/** A provider may request cancellation only when the user names the exact
 * saved request ID and gives a standalone positive cancellation instruction. */
export function explicitWorkflowRequestCancellationId(text:string): string | null {
  const value = normalizeCommand(text);
  const id = "([a-zA-Z0-9_-]{8,100})";
  const forms = [
    new RegExp(`^(?:please\\s+)?(?:cancel|stop|abort)\\s+(?:the\\s+)?(?:assistant\\s+)?(?:workflow|request)(?:\\s+(?:workflow|request|id)){0,2}\\s*(?:[:#]\\s*|\\s+)${id}[.!?]?$`, "iu"),
    new RegExp(`^(?:assistant\\s+)?workflow(?:\\s+request)?(?:\\s+id)?\\s*(?:[:#]\\s*|\\s+)${id}\\s+(?:please\\s+)?(?:cancel|stop|abort)[.!?]?$`, "iu"),
    new RegExp(`^(?:assistant\\s+)?workflow(?:\\s+request)?(?:\\s+id)?\\s*(?:[:#]\\s*|\\s+)${id}\\s+(?:ko|को)\\s*(?:cancel|stop|abort|radd|रद्द)(?:\\s+(?:kar\\s+do|कर\\s+दो))?[.!?]?$`, "iu"),
    new RegExp(`^(?:कृपया\\s+)?(?:मेरी\\s+)?(?:assistant\\s+)?workflow(?:\\s+request)?(?:\\s+id)?\\s*(?:[:#]\\s*|\\s+)${id}\\s+(?:को\\s*)?(?:cancel\\s+कर\\s+दो|रद्द\\s+कर\\s+दो|रद्द\\s+करो)[।.!?]?$`, "iu"),
  ];
  for (const form of forms) {
    const match = form.exec(value);
    if (match) return match[1];
  }
  return null;
}

/** Detect a positive cancellation command that must not fall through to a
 * partial multi-action plan just because the exact standalone grammar failed. */
export function workflowCancellationIntent(text:string): boolean {
  const value = normalizeCommand(text);
  const workflow = /\b(?:assistant\s+)?workflows?\b|वर्कफ़्लो|कार्य स्थिति/iu.test(value);
  const beginsWithCancel = /^(?:please\s+)?(?:cancel|stop|abort)\b/iu.test(value) ||
    /^(?:कृपया\s+)?(?:मेरी\s+)?(?:pending\s+)?workflow\b.{0,180}\b(?:cancel|stop|abort|radd|रद्द)\b/iu.test(value);
  const explicitRequestId = /^(?:please\s+)?(?:cancel|stop|abort)\s+(?:the\s+)?request(?:\s+id)?\s*[:#]?\s*[a-zA-Z0-9_-]{8,100}\b/iu.test(value);
  return (beginsWithCancel && workflow) || explicitRequestId;
}

export function explicitWorkflowRequestResumeId(text:string): string | null {
  const value = normalizeCommand(text);
  const id = "([a-zA-Z0-9_-]{8,100})";
  const forms = [
    new RegExp(`^(?:please\\s+)?(?:resume|continue)\\s+(?:the\\s+)?(?:assistant\\s+)?(?:workflow|request)(?:\\s+(?:workflow|request|id)){0,2}\\s*(?:[:#]\\s*|\\s+)${id}[.!?]?$`, "iu"),
    new RegExp(`^(?:assistant\\s+)?workflow(?:\\s+request)?(?:\\s+id)?\\s*(?:[:#]\\s*|\\s+)${id}\\s+(?:please\\s+)?(?:resume|continue)[.!?]?$`, "iu"),
    new RegExp(`^(?:assistant\\s+)?workflow(?:\\s+request)?(?:\\s+id)?\\s*(?:[:#]\\s*|\\s+)${id}\\s+(?:ko|को)\\s*(?:resume|continue)(?:\\s+(?:kar\\s+do|कर\\s+दो))?[.!?]?$`, "iu"),
    new RegExp(`^(?:कृपया\\s+)?(?:मेरी\\s+)?(?:assistant\\s+)?workflow(?:\\s+request)?(?:\\s+id)?\\s*(?:[:#]\\s*|\\s+)${id}\\s+(?:को\\s*)?(?:resume\\s+कर\\s+दो|continue\\s+कर\\s+दो|फिर\\s+से\\s+शुरू\\s+कर\\s+दो)[।.!?]?$`, "iu"),
  ];
  for (const form of forms) {
    const match = form.exec(value);
    if (match) return match[1];
  }
  return null;
}

export function workflowResumeIntent(text:string): boolean {
  const value = normalizeCommand(text);
  const workflow = /\b(?:assistant\s+)?workflows?\b|वर्कफ़्लो|कार्य स्थिति/iu.test(value);
  const beginsWithResume = /^(?:please\s+)?(?:resume|continue)\b/iu.test(value) ||
    /^(?:कृपया\s+)?(?:मेरी\s+)?(?:pending\s+)?workflow\b.{0,180}\b(?:resume|continue)\b/iu.test(value) ||
    /^(?:कृपया\s+)?(?:मेरी\s+)?(?:pending\s+)?workflow\b.{0,180}(?:फिर\s+से\s+शुरू|जारी\s+करो)/iu.test(value);
  const explicitRequestId = /^(?:please\s+)?(?:resume|continue)\s+(?:the\s+)?request(?:\s+id)?\s*[:#]?\s*[a-zA-Z0-9_-]{8,100}\b/iu.test(value);
  return (beginsWithResume && workflow) || explicitRequestId;
}

export function workflowCancellationGuidance(text:string) {
  if (/[\u0900-\u097f]/u.test(text)) return "लंबित workflow continuation रद्द करने के लिए unlocked Android app में साफ़ तौर पर कहें: pending workflow continuation cancel कर दो। पहले से queued task edits या शुरू हो चुके device effects इससे वापस नहीं होंगे।";
  if (/\b(?:kar\s+do|radd)\b/i.test(text)) return "Pending workflow continuation को केवल unlocked Android app में स्पष्ट command से रद्द किया जा सकता है। Queued task edits और शुरू हो चुके device effects वापस नहीं होंगे।";
  return WORKFLOW_CANCELLATION_GUIDANCE;
}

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
