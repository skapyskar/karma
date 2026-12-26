import { dependencyOrder, dependencyClosed, readyDependencyNodes } from "./dependencyGraph";
import { createHash } from "node:crypto";
import { normalizeCapabilityArguments, validateCapabilityInput, type AssistantCapability } from "./capabilityRegistry";

export type WorkflowResultReference = { $result: { stepId: string; path: string } };
export interface WorkflowPlanStep {
  id: string;
  capabilityId: string;
  input: Record<string, unknown>;
  dependsOn: string[];
}
export interface WorkflowPlan {
  version: 1;
  /** Provider plans state the user's objective and constraints explicitly. */
  objective?: string;
  userConstraints?: string[];
  constraints: { maxSteps: number; validateAllBeforeExecution: true };
  steps: WorkflowPlanStep[];
}
export type ValidatedWorkflowPlan = Omit<WorkflowPlan, "steps"> & {
  steps: Array<WorkflowPlanStep & { capability: AssistantCapability }>;
};

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical((value as Record<string, unknown>)[key])]));
}

/** Stable approval identity for the whole immutable plan, including version, constraints, dependencies, and arguments. */
export function workflowPlanFingerprint(plan: WorkflowPlan): string {
  // Validated plans carry an internal capability descriptor on each step; it is
  // intentionally not part of the persisted/public plan identity.
  const identity = { version: plan.version, objective: plan.objective, userConstraints: plan.userConstraints,
    constraints: plan.constraints, steps: plan.steps.map(({ id, capabilityId, input, dependsOn }) => ({ id, capabilityId, input, dependsOn })) };
  return createHash("sha256").update(JSON.stringify(canonical(identity))).digest("hex");
}

function reference(value: unknown): WorkflowResultReference | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (Object.keys(record).length !== 1 || !record.$result || typeof record.$result !== "object" || Array.isArray(record.$result)) return null;
  const ref = record.$result as Record<string, unknown>;
  if (Object.keys(ref).sort().join(",") !== "path,stepId") return null;
  return typeof ref.stepId === "string" && typeof ref.path === "string" && /^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*$/.test(ref.path) && ref.path.length <= 120 &&
    !ref.path.split(".").some(part => ["__proto__", "prototype", "constructor"].includes(part))
    ? { $result: { stepId: ref.stepId, path: ref.path } } : null;
}

function schemaFor(capability: AssistantCapability, key: string): Record<string, unknown> | null {
  const properties = capability.tool.parameters.properties as Record<string, Record<string, unknown>>;
  const schema = Object.hasOwn(properties, key) ? properties[key] : undefined;
  if (schema && Array.isArray(schema.anyOf)) {
    const options = schema.anyOf.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"));
    return options.find(option => option.type === "string") ?? options[0] ?? schema;
  }
  return schema ?? null;
}

function outputSchemaFor(capability: AssistantCapability, path: string): Record<string, unknown> | null {
  let schema = capability.outputSchema;
  if (!schema) return null;
  for (const part of path.split(".")) {
    if (schema.type === "array" && /^\d+$/.test(part)) {
      schema = schema.items && typeof schema.items === "object" ? schema.items as Record<string, unknown> : undefined;
    } else {
      const properties = schema.properties && typeof schema.properties === "object"
        ? schema.properties as Record<string, Record<string, unknown>> : {};
      schema = Object.hasOwn(properties, part) ? properties[part] : undefined;
    }
    if (!schema) return null;
  }
  return schema;
}

function placeholder(schema: Record<string, unknown> | null): unknown {
  if (schema?.type === "number" || schema?.type === "integer") return 1;
  if (schema?.type === "boolean") return true;
  if (schema?.type === "array") return [];
  if (schema?.type === "object") return {};
  if (Array.isArray(schema?.enum) && schema.enum.length) return schema.enum[0];
  return "validated-result-reference";
}

export function validateWorkflowPlan(value: unknown, capabilities: AssistantCapability[], authorize: (capability: AssistantCapability, input: Record<string, unknown>) => boolean = () => true):
  | { valid: true; plan: ValidatedWorkflowPlan }
  | { valid: false; error: string } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { valid: false, error: "Plan must be an object." };
  const raw = value as Record<string, unknown>;
  if (raw.version !== 1 || !Array.isArray(raw.steps) || raw.steps.length < 1 || raw.steps.length > 8) {
    return { valid: false, error: "Plan version or bounded step count is invalid." };
  }
  if (raw.objective !== undefined && (typeof raw.objective !== "string" || !raw.objective.trim() || raw.objective.length > 500)) {
    return { valid: false, error: "Plan objective must be a concise, non-empty string." };
  }
  if (raw.userConstraints !== undefined && (!Array.isArray(raw.userConstraints) || raw.userConstraints.length > 20 ||
      raw.userConstraints.some(item => typeof item !== "string" || !item.trim() || item.length > 300))) {
    return { valid: false, error: "Plan constraints must be a bounded list of explicit user constraints." };
  }
  const ids = new Set<string>();
  for (const item of raw.steps) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return { valid: false, error: "Plan step must be an object." };
    const step = item as Record<string, unknown>;
    if (typeof step.id !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(step.id) || ids.has(step.id)) return { valid: false, error: "Plan step IDs must be unique and valid." };
    ids.add(step.id);
  }
  const steps = raw.steps as Record<string, unknown>[];
  const byId = new Map(steps.map(step => [step.id as string, step]));
  for (const step of steps) {
    const deps = step.dependsOn;
    if (!Array.isArray(deps) || deps.length > steps.length - 1 || new Set(deps).size !== deps.length ||
        deps.some(dep => typeof dep !== "string" || dep === step.id || !ids.has(dep))) {
      return { valid: false, error: `Step ${step.id} has missing, duplicate, or invalid dependencies.` };
    }
  }
  const ordered: Array<WorkflowPlanStep & { capability: AssistantCapability }> = [];
  const graph = steps.map(step => ({ id: step.id as string, dependsOn: step.dependsOn as string[] }));
  const order = dependencyOrder(graph);
  if (!order) return { valid: false, error: "Plan dependencies are missing, invalid, or cyclic." };
  for (const id of order) {
    const rawStep = byId.get(id)!;
    if (Object.keys(rawStep).some(key => !["id", "capabilityId", "input", "dependsOn"].includes(key)) ||
        typeof rawStep.capabilityId !== "string" || !rawStep.input || typeof rawStep.input !== "object" || Array.isArray(rawStep.input)) {
      return { valid: false, error: `Step ${String(rawStep.id)} has an invalid shape.` };
    }
    const capability = capabilities.find(candidate => candidate.id === rawStep.capabilityId);
    if (!capability) return { valid: false, error: `Step ${rawStep.id} requests an unavailable capability.` };
    // Apply the shared deterministic argument normalization before schema validation.
    // Provider-generated bounded values (for example an oversized search page) must
    // follow the same contract here as direct dispatch, without widening the schema.
    const input = normalizeCapabilityArguments(capability.tool.name, rawStep.input as Record<string, unknown>);
    const checkedInput = { ...input };
    for (const [key, value] of Object.entries(input)) {
      if (value && typeof value === "object") {
        if (!Object.hasOwn(value, "$result")) continue;
        const ref = reference(value);
        if (!ref) return { valid: false, error: `Step ${rawStep.id} contains an invalid result reference.` };
        if (!(rawStep.dependsOn as unknown[]).includes(ref.$result.stepId) || !byId.has(ref.$result.stepId)) {
          return { valid: false, error: `Step ${rawStep.id} must declare its referenced result dependency.` };
        }
        const sourceStep = byId.get(ref.$result.stepId)!;
        const sourceCapability = capabilities.find(candidate => candidate.id === sourceStep.capabilityId);
        const sourceSchema = sourceCapability && outputSchemaFor(sourceCapability, ref.$result.path);
        if (!sourceSchema) return { valid: false, error: `Step ${rawStep.id} references a result path not declared by ${ref.$result.stepId}.` };
        const targetSchema = schemaFor(capability, key);
        if (sourceSchema.type && targetSchema?.type && sourceSchema.type !== targetSchema.type) {
          return { valid: false, error: `Step ${rawStep.id} result reference has an incompatible type for ${key}.` };
        }
        checkedInput[key] = placeholder(schemaFor(capability, key));
      }
    }
    const hasDeferredMusicTrack = capability.id === "audio.music.control" && input.channel === "music" &&
      input.action === "select" && Boolean(reference(input.trackName));
    const validation = validateCapabilityInput(capability, checkedInput, { allowDeferredMusicTrack: hasDeferredMusicTrack });
    if (!validation.valid) return { valid: false, error: `Step ${rawStep.id}: ${validation.error}` };
    if (!authorize(capability, input)) return { valid: false, error: `Step ${rawStep.id} is not authorized in this context.` };
    ordered.push({ id: rawStep.id as string, capabilityId: rawStep.capabilityId, input, dependsOn: rawStep.dependsOn as string[], capability });
  }
  const createdTitles = new Set<string>();
  for (const step of ordered) {
    if (step.capability.tool.name !== "create_task" || typeof step.input.title !== "string") continue;
    const titleKey = step.input.title.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
    if (!titleKey) continue;
    if (createdTitles.has(titleKey)) {
      return { valid: false, error: "Plan creates the same task more than once; clarify whether duplicate tasks are intended before any changes." };
    }
    createdTitles.add(titleKey);
  }
  const constraints = raw.constraints as Record<string, unknown> | undefined;
  if (!constraints || constraints.validateAllBeforeExecution !== true || constraints.maxSteps !== 8) {
    return { valid: false, error: "Plan constraints must require whole-plan validation and the eight-step bound." };
  }
  return { valid: true, plan: { version: 1,
    ...(typeof raw.objective === "string" && { objective: raw.objective.trim() }),
    ...(Array.isArray(raw.userConstraints) && { userConstraints: raw.userConstraints as string[] }),
    constraints: { maxSteps: 8, validateAllBeforeExecution: true }, steps: ordered } };
}

function readPath(value: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((current, key) => current && typeof current === "object" && Object.hasOwn(current, key) ? (current as Record<string, unknown>)[key] : undefined, value);
}

export type WorkflowDispatchEvidence = { taskSearchScope?: readonly string[] };

function resolveReferences(input: Record<string, unknown>, results: Map<string, unknown>, byId: ReadonlyMap<string, ValidatedWorkflowPlan["steps"][number]>) {
  const output = { ...input };
  const evidence: WorkflowDispatchEvidence = {};
  for (const [key, value] of Object.entries(output)) {
    const ref = reference(value);
    if (!ref) continue;
    const result = results.get(ref.$result.stepId);
    const taskMatch = /^tasks\.(\d+)\.(?:id|title)$/.exec(ref.$result.path);
    if (taskMatch && result && typeof result === "object" && !Array.isArray(result)) {
      const record = result as Record<string, unknown>;
      if (!Array.isArray(record.tasks) || record.tasks.length !== 1 || record.hasMore === true || taskMatch[1] !== "0") {
        throw new Error("Ambiguous task search result; ask the user to choose which task before changing anything.");
      }
    }
    const resolved = readPath(result, ref.$result.path);
    if (resolved === undefined || resolved === null) throw new Error(`Result reference ${ref.$result.stepId}.${ref.$result.path} is unavailable.`);
    output[key] = resolved;
    // Carry the exact declared search result into dispatch. A different
    // independent search must not overwrite this logical step's evidence.
    if (key === "taskId" && ref.$result.path === "tasks.0.id" && typeof resolved === "string" &&
        byId.get(ref.$result.stepId)?.capabilityId === "tasks.search") evidence.taskSearchScope = [resolved];
  }
  return { args: output, evidence };
}

/** Execute only a fully validated plan. Ready approval steps precede independent writes; unknown device outcomes never replay. */
export async function executeValidatedWorkflowPlan(input: {
  plan: ValidatedWorkflowPlan;
  execute: (step: WorkflowPlanStep & { capability: AssistantCapability }, args: Record<string, unknown>, evidence: WorkflowDispatchEvidence) => Promise<{
    ok: boolean; result: unknown; outcomeUnknown?: boolean; pause?: "WAITING_DEVICE" | "WAITING_APPROVAL";
  }>;
  signal?: AbortSignal;
  initialResults?: Record<string, unknown>;
  completedStepIds?: string[];
}) {
  const results = new Map<string, unknown>(Object.entries(input.initialResults ?? {}));
  const planSteps: ValidatedWorkflowPlan["steps"] = input.plan.steps;
  const completedStepIds = new Set(input.completedStepIds ?? []);
  const outcomes: Array<{ stepId: string; capabilityId: string; status: "COMPLETED" | "FAILED" | "OUTCOME_UNKNOWN" | "CANCELLED" | "WAITING_DEVICE" | "WAITING_APPROVAL"; result?: unknown }> = [];
  // Resume is a continuation of a prefix of the DAG, not a caller-supplied
  // instruction to skip arbitrary work. Every restored result must be tied to
  // a completed step and all of that step's dependencies must also be complete.
  const byId = new Map(planSteps.map(step => [step.id, step]));
  if (completedStepIds.size !== (input.completedStepIds ?? []).length ||
      !dependencyClosed(planSteps, completedStepIds) ||
      [...completedStepIds].some(id => !results.has(id)) ||
      [...results.keys()].some(id => !completedStepIds.has(id))) {
    return { status: "OUTCOME_UNKNOWN" as const, outcomes: [{ stepId: "plan", capabilityId: "workflow.plan",
      status: "OUTCOME_UNKNOWN" as const, result: { error: "Saved workflow progress is inconsistent; no further actions were started." } }] };
  }
  const pendingSteps = new Set(planSteps.filter(step => !completedStepIds.has(step.id)).map(step => step.id));
  for (const step of planSteps.filter(item => completedStepIds.has(item.id))) {
    outcomes.push({ stepId: step.id, capabilityId: step.capabilityId, status: "COMPLETED", result: results.get(step.id) });
  }
  while (pendingSteps.size) {
    const ready = readyDependencyNodes(planSteps, completedStepIds);
    const approvalIndex = planSteps.findIndex(step => pendingSteps.has(step.id) && step.capability.policy === "approval");
    const readBeforeApproval = ready.find(step => step.capability.policy === "read" && planSteps.indexOf(step) < approvalIndex);
    const step = readBeforeApproval ?? ready.find(candidate => candidate.capability.policy === "approval") ?? ready[0];
    if (!step) {
      outcomes.push({ stepId: "plan", capabilityId: "workflow.plan", status: "FAILED", result: { error: "No executable workflow step is ready." } });
      break;
    }
    if (input.signal?.aborted) { outcomes.push({ stepId: step.id, capabilityId: step.capabilityId, status: "CANCELLED" }); break; }
    let dispatched = false;
    try {
      const { args, evidence } = resolveReferences(step.input, results, byId);
      const valid = validateCapabilityInput(step.capability, args);
      if (!valid.valid) throw new Error(valid.error);
      // Cancellation during argument validation still precedes any effect.
      if (input.signal?.aborted) { outcomes.push({ stepId: step.id, capabilityId: step.capabilityId, status: "CANCELLED" }); break; }
      dispatched = true;
      const outcome = await input.execute(step, args, evidence);
      if (outcome.outcomeUnknown) { outcomes.push({ stepId: step.id, capabilityId: step.capabilityId, status: "OUTCOME_UNKNOWN", result: outcome.result }); break; }
      if (!outcome.ok) { outcomes.push({ stepId: step.id, capabilityId: step.capabilityId, status: "FAILED", result: outcome.result }); break; }
      results.set(step.id, outcome.result);
      if (outcome.pause) { outcomes.push({ stepId: step.id, capabilityId: step.capabilityId, status: outcome.pause, result: outcome.result }); break; }
      outcomes.push({ stepId: step.id, capabilityId: step.capabilityId, status: "COMPLETED", result: outcome.result });
      pendingSteps.delete(step.id);
      completedStepIds.add(step.id);
    } catch (error) {
      // A thrown dispatch may be a lost acknowledgement after the effect. Do
      // not classify it as a definite failure or make it eligible for replay.
      const uncertain = dispatched && step.capability.policy !== "read";
      outcomes.push({ stepId: step.id, capabilityId: step.capabilityId,
        status: uncertain ? "OUTCOME_UNKNOWN" : "FAILED",
        result: { error: uncertain ? "The step outcome could not be confirmed. Check its durable receipt before retrying." :
          error instanceof Error ? error.message : "Plan step failed." } }); break;
    }
  }
  return { status: outcomes.some(item => item.status === "OUTCOME_UNKNOWN") ? "OUTCOME_UNKNOWN" :
    outcomes.some(item => item.status === "FAILED") ? "FAILED" : outcomes.some(item => item.status === "CANCELLED") ? "CANCELLED" :
      outcomes.some(item => item.status === "WAITING_DEVICE") ? "WAITING_DEVICE" :
        outcomes.some(item => item.status === "WAITING_APPROVAL") ? "WAITING_APPROVAL" : "COMPLETED", outcomes } as const;
}

/** A stopped continuation must not describe a previously receipted effect as cancelled. */
export function hasCompletedWorkflowEffect(plan: ValidatedWorkflowPlan,
  outcomes: Array<{ stepId: string; status: string; result?: unknown }>) {
  return outcomes.some(outcome => {
    if (outcome.status !== "COMPLETED") return false;
    const step = plan.steps.find(item => item.id === outcome.stepId);
    if (!step || step.capability.risk === "read") return false;
    if (step.capability.policy === "approval") return true;
    if (step.capability.policy === "preview") {
      const value = outcome.result as { appliedCount?: unknown } | null;
      return typeof value?.appliedCount === "number" && value.appliedCount > 0;
    }
    return step.capability.policy === "direct" && !(step.capabilityId === "audio.music.control" &&
      (step.input.action === "status" || step.input.action === "search"));
  });
}
