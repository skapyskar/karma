import { createHash } from "node:crypto";
import { ASSISTANT_CAPABILITY_METADATA } from "./capabilityRegistry";

export const ASSISTANT_WORKFLOW_STATES = [
  "RECEIVED", "VALIDATING", "AWAITING_APPROVAL", "AUTHORIZED", "QUEUED_LOCALLY", "SYNCING",
  "EXECUTING", "WAITING_DEVICE", "COMMITTED", "COMPLETED", "FAILED", "CONFLICT", "CANCEL_REQUESTED", "CANCELLED",
  "OUTCOME_UNKNOWN", "PARTIALLY_COMMITTED", "COMPENSATED", "UNDO_CONFLICT",
] as const;
export type AssistantWorkflowState = typeof ASSISTANT_WORKFLOW_STATES[number];

const transitions: Record<AssistantWorkflowState, ReadonlySet<AssistantWorkflowState>> = {
  RECEIVED: new Set(["VALIDATING", "FAILED", "CANCELLED"]),
  VALIDATING: new Set(["AWAITING_APPROVAL", "AUTHORIZED", "QUEUED_LOCALLY", "EXECUTING", "COMPLETED", "FAILED", "CONFLICT", "CANCELLED"]),
  AWAITING_APPROVAL: new Set(["AUTHORIZED", "COMMITTED", "CONFLICT", "CANCELLED", "FAILED", "OUTCOME_UNKNOWN"]),
  AUTHORIZED: new Set(["QUEUED_LOCALLY", "SYNCING", "EXECUTING", "CANCEL_REQUESTED", "CANCELLED", "FAILED", "CONFLICT", "OUTCOME_UNKNOWN"]),
  QUEUED_LOCALLY: new Set(["SYNCING", "EXECUTING", "CANCEL_REQUESTED", "CANCELLED", "CONFLICT", "FAILED", "OUTCOME_UNKNOWN"]),
  SYNCING: new Set(["COMMITTED", "PARTIALLY_COMMITTED", "CONFLICT", "FAILED", "CANCEL_REQUESTED", "OUTCOME_UNKNOWN"]),
  EXECUTING: new Set(["WAITING_DEVICE", "AWAITING_APPROVAL", "COMMITTED", "COMPLETED", "PARTIALLY_COMMITTED", "FAILED", "CONFLICT", "CANCEL_REQUESTED", "CANCELLED", "OUTCOME_UNKNOWN"]),
  WAITING_DEVICE: new Set(["AUTHORIZED", "FAILED", "PARTIALLY_COMMITTED", "CANCEL_REQUESTED", "CANCELLED", "OUTCOME_UNKNOWN"]),
  COMMITTED: new Set(["COMPENSATED", "UNDO_CONFLICT"]),
  COMPLETED: new Set([]),
  FAILED: new Set(["EXECUTING", "OUTCOME_UNKNOWN"]),
  CONFLICT: new Set(["VALIDATING", "EXECUTING", "UNDO_CONFLICT"]),
  CANCEL_REQUESTED: new Set(["CANCELLED", "COMMITTED", "PARTIALLY_COMMITTED", "OUTCOME_UNKNOWN"]),
  CANCELLED: new Set([]),
  OUTCOME_UNKNOWN: new Set(["AWAITING_APPROVAL", "COMMITTED", "PARTIALLY_COMMITTED", "FAILED", "CONFLICT", "CANCEL_REQUESTED", "CANCELLED"]),
  PARTIALLY_COMMITTED: new Set(["EXECUTING", "COMMITTED", "COMPENSATED", "UNDO_CONFLICT"]),
  COMPENSATED: new Set([]),
  UNDO_CONFLICT: new Set(["COMPENSATED"]),
};

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical((value as Record<string, unknown>)[key])]));
}

export function assistantWorkflowFingerprint(input: { message: string; history: unknown; scene: unknown }) {
  return createHash("sha256").update(JSON.stringify(canonical(input))).digest("hex");
}

export function canTransitionAssistantWorkflow(from: string, to: string): boolean {
  return ASSISTANT_WORKFLOW_STATES.includes(from as AssistantWorkflowState) &&
    transitions[from as AssistantWorkflowState].has(to as AssistantWorkflowState);
}

export function classifyAssistantWorkflowOutcome(response: unknown): {
  state: AssistantWorkflowState;
  summary: { issue: string | null; successfulTools: string[]; failedTools: string[]; approvalIds: string[] };
} {
  const value = response && typeof response === "object" ? response as Record<string, unknown> : {};
  const results = Array.isArray(value.toolResults) ? value.toolResults : [];
  const successfulTools: string[] = [];
  const failedTools: string[] = [];
  const approvalIds: string[] = [];
  let committedMutation = false;
  let outcomeUnknown = false;
  let waitingForDevice = false;
  for (const item of results) {
    if (!item || typeof item !== "object") continue;
    const result = item as Record<string, unknown>;
    const name = typeof result.tool === "string" ? result.tool : "unknown";
    const payload = result.result && typeof result.result === "object" ? result.result as Record<string, unknown> : {};
    if (payload.outcomeUnknown === true) outcomeUnknown = true;
    if (payload.pendingDeviceAction && typeof payload.pendingDeviceAction === "object") waitingForDevice = true;
    if (result.ok === true) {
      successfulTools.push(name);
      const capability = ASSISTANT_CAPABILITY_METADATA[name];
      if (capability?.policy === "direct" && capability.risk !== "read") committedMutation = true;
      if (payload.requiresConfirmation === true && typeof payload.approvalId === "string") approvalIds.push(payload.approvalId);
    } else if (result.ok === false) failedTools.push(name);
  }
  const issue = typeof value.issue === "string" ? value.issue : null;
  const hasApproval = approvalIds.length > 0;
  let state: AssistantWorkflowState;
  if ((hasApproval || outcomeUnknown) && committedMutation) state = "PARTIALLY_COMMITTED";
  else if (waitingForDevice) state = "WAITING_DEVICE";
  else if (hasApproval) state = "AWAITING_APPROVAL";
  else if (issue === "cancelled" && !committedMutation) state = "CANCELLED";
  else if (issue === "outcome-unknown" || outcomeUnknown) state = "OUTCOME_UNKNOWN";
  else if (committedMutation && (issue || failedTools.length)) state = "PARTIALLY_COMMITTED";
  else if (committedMutation) state = "COMMITTED";
  else if (failedTools.length || issue) state = "FAILED";
  else state = "COMPLETED";
  return { state, summary: { issue, successfulTools, failedTools, approvalIds } };
}
