export type RecoverableRoutineStatus = "FAILED" | "PARTIALLY_COMMITTED" | "AWAITING_APPROVAL";
export type RoutineStepRecoveryState = "RUNNING" | "COMPLETED" | "WAITING_APPROVAL" | "FAILED" | "OUTCOME_UNKNOWN";

export function canResumeRoutineRun(status: string, expectedVersion: number, currentVersion: number) {
  return (status === "FAILED" || status === "PARTIALLY_COMMITTED" || status === "AWAITING_APPROVAL") &&
    expectedVersion === currentVersion;
}

export function routineResumeBlocker(steps: Array<{ state: string; hasReceipt: boolean }>): string | null {
  if (steps.some(step => step.state === "RUNNING")) return "A step is still running. Check again before resuming.";
  if (steps.some(step => step.state === "OUTCOME_UNKNOWN")) return "A step has an unknown outcome. Reconcile it before resuming.";
  if (steps.some(step => step.state === "WAITING_APPROVAL")) return "Approve or reject the pending action before resuming.";
  if (steps.some(step => step.state === "WAITING_DEVICE" && !step.hasReceipt)) return "Finish or reconcile the pending device action before resuming.";
  if (steps.some(step => step.state === "FAILED" && step.hasReceipt)) return "A failed step has a saved action receipt. Review it before resuming.";
  return null;
}

export function canRetryRoutineStep(state: string, hasReceipt: boolean) {
  return state === "FAILED" && !hasReceipt;
}

export function reconcileInterruptedRoutineStep(hasReceipt: boolean) {
  return hasReceipt ? "COMPLETED" as const : "FAILED" as const;
}

// A workflow receipt can belong to a read-only step. Only currently permitted
// routine writes count as committed user-data changes.
export function routineHasCommittedMutation(toolNames: string[]) {
  return toolNames.includes("create_task") || toolNames.some(name => name.startsWith("routine_device_"));
}
