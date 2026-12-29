import type { ValidatedWorkflowPlan, WorkflowPlanStep } from "./workflowPlan";
import type { BoundV2Clarification } from "./v2Clarification";
import { ASSISTANT_MESSAGE_MAX_LENGTH, SCOPE_CONFIRMATION_QUESTION_MAX_LENGTH } from "./chatLimits";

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
/** Source snapshots are constructed locally from the authenticated current
 * request and (only if supplied by a server-claimed continuation) its prior
 * user request. The assistant's question is interpretation context, not an
 * independent request or approval. No model-authored evidence is copied. */
export type V2IntentEvidence = Readonly<{
  current: string;
  prior?: Readonly<{ request: string; question: string }>;
}>;

const boundedText = (value: unknown, max: number): value is string =>
  typeof value === "string" && !!value.trim() && value.length <= max;

/** Structural evidence only: source references identify the immutable
 * request snapshots independently reviewed for actual intent. A reference
 * does not establish that an operation is supported or every user clause
 * is covered, and never supplies permission, approval or authorization. */
export function validateV2IntentLedger(ledger: unknown, plan: ValidatedWorkflowPlan, originalRequest: string, boundClarification?: BoundV2Clarification):
  { valid: true; evidence: V2IntentEvidence } | { valid: false; error: string } {
  const fail = (error: string) => ({ valid: false as const, error });
  // A source may be referenced only when the trusted caller supplied a
  // bounded original user request. The prior source exists exclusively for
  // an explicit, expiring, server-claimed clarification continuation.
  if (!boundedText(originalRequest, ASSISTANT_MESSAGE_MAX_LENGTH)) return fail("The current authenticated request source is unavailable.");
  if (boundClarification && (!boundedText(boundClarification.priorRequest, ASSISTANT_MESSAGE_MAX_LENGTH) ||
      !boundedText(boundClarification.question,boundClarification.scopeConfirmation?.kind === "scope-confirmation-v1" &&
        boundClarification.scopeConfirmation.question === boundClarification.question && !boundClarification.categorical
        ? SCOPE_CONFIRMATION_QUESTION_MAX_LENGTH : 1000) ||
      !boundedText(boundClarification.priorTurnId,100) || !boundedText(boundClarification.sessionId,100) ||
      typeof boundClarification.expiresAt !== "string" || !Number.isFinite(Date.parse(boundClarification.expiresAt)) ||
      Date.parse(boundClarification.expiresAt) <= Date.now())) {
    return fail("The bound prior request source is unavailable or expired.");
  }
  const evidence: V2IntentEvidence = Object.freeze({ current: originalRequest,
    ...(boundClarification && { prior: Object.freeze({request:boundClarification.priorRequest,question:boundClarification.question}) }) });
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
  for (const entry of ledger.requested) {
    if (!exact(entry, ["id", "capabilityId", "evidenceSource", "stepId", ...(boundClarification ? ["priorEvidenceSource"] : [])]) ||
        !identifier(entry.id) || requested.has(entry.id) || entry.evidenceSource !== "current" || !claim(entry.stepId)) {
      return fail("Each requested operation needs a unique step and an explicit reference to the current user request source.");
    }
    // All continued operations reference the latest reply and the one
    // consumed prior user request separately. Neither history nor assistant
    // prose may be substituted for either source.
    if (boundClarification && entry.priorEvidenceSource !== "prior") {
      return fail("Each continued operation requires a separate reference to its bound prior user request source.");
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
  return { valid: true, evidence };
}
