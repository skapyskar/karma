import { dependencyClosed, dependencyOrder } from "./dependencyGraph";

/** Reconstruct only receipt-backed logical steps from the existing workflow journal.
 * Unbound events from earlier read-only provider rounds are not plan steps.
 * A legacy or interrupted journal lacking evidence is inspectable but not resumable.
 */
export type ProgressStep = { id: string; capabilityId: string; state: string; receiptId: string | null };
export type ProgressEvent = { code: string; state: string; detailsJson: unknown };

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

export function reconstructWorkflowProgress(plan: unknown, fingerprint: string, steps: ProgressStep[], events: ProgressEvent[], isUnboundRead: (capabilityId: string) => boolean = () => false) {
  const result = { completedStepIds: [] as string[], results: Object.create(null) as Record<string, unknown>, recoveryBlocker: null as string | null };
  const block = (reason: string) => { result.recoveryBlocker ??= reason; };
  const planSteps = record(plan)?.steps;
  if (!Array.isArray(planSteps) || !planSteps.length || planSteps.length > 8) {
    block("invalid-plan-steps"); return result;
  }
  const byPlan = new Map<string, Record<string, unknown>>();
  for (const raw of planSteps) {
    const step = record(raw);
    if (!step || typeof step.id !== "string" || byPlan.has(step.id) || typeof step.capabilityId !== "string" || !Array.isArray(step.dependsOn)) {
      block("invalid-plan-steps"); return result;
    }
    byPlan.set(step.id, step);
  }
  const graph = [...byPlan].map(([id, step]) => ({id, dependsOn: step.dependsOn as string[]}));
  if (!dependencyOrder(graph)) { block("invalid-plan-dependencies"); return result; }
  const starts = events.filter(event => event.code === "workflow_step_started").map(event => record(event.detailsJson));
  const rowIds = new Set(steps.map(step => step.id));
  if (starts.some(start => typeof start?.planStepId === "string" && (typeof start.stepId !== "string" || !rowIds.has(start.stepId)))) {
    block("orphan-plan-step-start");
  }
  const completed = events.filter(event => event.state === "COMPLETED" &&
    (event.code === "workflow_step_finished" || event.code === "workflow_approval_step_committed"));
  const logicalIds = new Set<string>();
  for (const row of steps) {
    const matching = starts.filter(start => start?.stepId === row.id);
    if (matching.length !== 1) { block("missing-or-duplicate-step-start"); continue; }
    const start = matching[0]!;
    if (typeof start.planStepId !== "string") {
      if (start.planVersion !== undefined || row.state !== "COMPLETED" || !isUnboundRead(row.capabilityId)) block("unbound-step");
      continue;
    }
    const logicalId = start.planStepId;
    const logical = byPlan.get(logicalId);
    if (!logical || logical.capabilityId !== row.capabilityId || start.planVersion !== 1 || start.planFingerprint !== fingerprint || logicalIds.has(logicalId)) {
      block("invalid-or-duplicate-plan-binding"); continue;
    }
    logicalIds.add(logicalId);
    if (row.state !== "COMPLETED") continue;
    // Approval commits from older versions lacked stepId. Their receipt ID
    // still identifies the exact pending approval row and must match it.
    const matchingResults = completed.filter(event => {
      const data = record(event.detailsJson);
      if (!data || data.planStepId !== logicalId) return false;
      if (event.code === "workflow_approval_step_committed") {
        return !!row.receiptId && data.receiptId === row.receiptId && (data.stepId === undefined || data.stepId === row.id);
      }
      return data.stepId === row.id && (data.receiptId ?? null) === row.receiptId;
    });
    if (matchingResults.length !== 1) { block("missing-or-duplicate-step-result"); continue; }
    const data = record(matchingResults[0].detailsJson)!;
    if (!Object.hasOwn(data, "result") || data.result === undefined) { block("missing-step-output"); continue; }
    result.completedStepIds.push(logicalId);
    result.results[logicalId] = data.result;
  }
  const completedIds = new Set(result.completedStepIds);
  if (!dependencyClosed(graph, completedIds)) block("incomplete-step-dependency");
  return result;
}
