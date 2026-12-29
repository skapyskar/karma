import type { ValidatedWorkflowPlan, WorkflowPlanStep } from "./workflowPlan";
import type { BoundV2Clarification } from "./v2Clarification";

function exact(value: unknown, keys: string[]): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}
const identifier = (value: unknown): value is string => typeof value === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(value);
function actualReference(value: unknown): string | null {
  if (!exact(value, ["$result"]) || !exact(value.$result, ["stepId", "path"]) ||
      !identifier(value.$result.stepId) || typeof value.$result.path !== "string" || !value.$result.path) return null;
  return value.$result.stepId;
}
/** Structural evidence only; the ledger never supplies permission or semantic authorization. */
export function validateV2IntentLedger(ledger: unknown, plan: ValidatedWorkflowPlan, originalRequest: string, boundClarification?: BoundV2Clarification):
  { valid: true } | { valid: false; error: string } {
  const fail = (error: string) => ({ valid: false as const, error });
  if (!exact(ledger, ["requested", "prerequisites"]) || !Array.isArray(ledger.requested) ||
      !Array.isArray(ledger.prerequisites) || ledger.requested.length < 1 || ledger.requested.length > 8 || ledger.prerequisites.length > 8)
    return fail("The intent ledger must contain bounded requested and prerequisite arrays.");
  const byStep = new Map(plan.steps.map((step, index) => [step.id, { step, index }]));
  if (byStep.size !== plan.steps.length || plan.steps.length < 1 || plan.steps.length > 8) return fail("The plan must have unique bounded steps.");
  const requested = new Map<string, string>();
  const covered = new Set<string>();
  const claim = (stepId: unknown): stepId is string => {
    if (!identifier(stepId) || covered.has(stepId) || !byStep.has(stepId)) return false;
    covered.add(stepId);
    return true;
  };
  const source = originalRequest.normalize("NFC");
  for (const entry of ledger.requested) {
    if (!exact(entry, ["id", "capabilityId", "evidenceQuote", "stepId", ...(boundClarification ? ["priorEvidenceQuote"] : [])]) ||
        !identifier(entry.id) || requested.has(entry.id) ||
        typeof entry.evidenceQuote !== "string" || !entry.evidenceQuote.trim() || entry.evidenceQuote.length > 500 ||
        !source.includes(entry.evidenceQuote.normalize("NFC")) || !claim(entry.stepId)) return fail("Each requested operation needs a unique step and a literal quote from the latest user request.");
    // Prior evidence is available only for a claimed server continuation and
    // must be quoted separately. A quote from assistant prose/history can
    // never serve as evidence. Semantic review still verifies the relationship.
    if (boundClarification && (typeof entry.priorEvidenceQuote !== "string" || !entry.priorEvidenceQuote.trim() ||
        entry.priorEvidenceQuote.length > 500 || !boundClarification.priorRequest.normalize("NFC").includes(entry.priorEvidenceQuote.normalize("NFC")))) {
      return fail("Each continued operation requires a separate literal quote from its bound prior user request.");
    }
    const step = byStep.get(entry.stepId)!.step;
    if (entry.capabilityId !== step.capabilityId || step.capability.id !== step.capabilityId) return fail("A requested ledger capability does not match its registered plan step.");
    requested.set(entry.id, entry.stepId);
  }
  const referencedDependencies = (step: WorkflowPlanStep) => [...Object.values(step.input), step.when?.source]
    .map(actualReference).filter((id): id is string => id !== null && step.dependsOn.includes(id));
  const uses = (from: string, target: string, seen = new Set<string>()): boolean => {
    if (from === target) return true;
    if (seen.has(from)) return false;
    seen.add(from);
    const current = byStep.get(from);
    if (!current) return false;
    return referencedDependencies(current.step).some(id => {
      const earlier = byStep.get(id);
      return earlier !== undefined && earlier.index < current.index && uses(id, target, seen);
    });
  };
  for (const entry of ledger.prerequisites) {
    if (!exact(entry, ["stepId", "forRequestedId"]) || !identifier(entry.forRequestedId) || !requested.has(entry.forRequestedId) || !claim(entry.stepId))
      return fail("Every prerequisite needs a unique step and an existing requested operation.");
    const prerequisite = byStep.get(entry.stepId)!.step;
    if (prerequisite.capability.policy !== "read" || prerequisite.capability.risk !== "read" ||
        !uses(requested.get(entry.forRequestedId)!, entry.stepId)) return fail("An unrequested prerequisite must be a read consumed through declared earlier result references by its requested operation.");
  }
  if (covered.size !== plan.steps.length) return fail("Every plan step must be covered exactly once by the intent ledger.");
  return { valid: true };
}
