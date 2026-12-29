import { normalizedCopyTitle } from "./taskDuplication";
import { dependencyOrder, dependencyClosed, readyDependencyNodes } from "./dependencyGraph";
import { createHash } from "node:crypto";
import { normalizeCapabilityArguments, validateCapabilityInput, validateTaskScheduleArguments, type AssistantCapability } from "./capabilityRegistry";

export type WorkflowResultReference = { $result: { stepId: string; path: string } };
export type WorkflowCondition = { source: WorkflowResultReference; equals: string | number | boolean };
export interface WorkflowPlanStep {
  id: string;
  capabilityId: string;
  input: Record<string, unknown>;
  dependsOn: string[];
  /** Run this terminal step only when one declared dependency result equals a scalar. */
  when?: WorkflowCondition;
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

/** Coalesce independent edits to the same task into one reviewable proposal.
 * Separate proposals would all be based on the same task version and can
 * conflict when the user approves them. Steps whose result is consumed remain
 * separate because their effects may be semantically dependent. */
export function coalesceIndependentTaskUpdates(plan: WorkflowPlan):
  | { valid: true; plan: WorkflowPlan }
  | { valid: false; error: string } {
  const steps = plan.steps.map(step => ({ ...step, dependsOn: [...step.dependsOn], input: { ...step.input } }));
  const canonical = (value: unknown) => JSON.stringify(value, (_key, item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return item;
    return Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]]));
  });
  const taskKey = (step: WorkflowPlanStep) => step.input.taskId === undefined ? null : canonical(step.input.taskId);
  const referencesStep = (value: unknown, id: string): boolean => {
    if (Array.isArray(value)) return value.some(item => referencesStep(item, id));
    if (!value || typeof value !== "object") return false;
    const record = value as Record<string, unknown>;
    const ref = record.$result;
    if (ref && typeof ref === "object" && !Array.isArray(ref) && (ref as Record<string, unknown>).stepId === id) return true;
    return Object.values(record).some(item => referencesStep(item, id));
  };
  const updateIndexes = steps.flatMap((step, index) => step.capabilityId === "tasks.update" ? [index] : []);
  const removed = new Set<string>();

  for (let leftPosition = 0; leftPosition < updateIndexes.length; leftPosition++) {
    const leftIndex = updateIndexes[leftPosition];
    const left = steps[leftIndex];
    if (removed.has(left.id)) continue;
    for (let rightPosition = leftPosition + 1; rightPosition < updateIndexes.length; rightPosition++) {
      const rightIndex = updateIndexes[rightPosition];
      const right = steps[rightIndex];
      const leftTaskKey = taskKey(left);
      if (removed.has(right.id) || leftTaskKey === null || leftTaskKey !== taskKey(right)) continue;
      if (canonical(left.when) !== canonical(right.when) || left.dependsOn.includes(right.id) || right.dependsOn.includes(left.id)) continue;
      const rightReferenced = steps.some(step => step.id !== right.id &&
        (referencesStep(step.input, right.id) || referencesStep(step.when, right.id)));
      if (rightReferenced) continue;

      for (const [key, value] of Object.entries(right.input)) {
        if (key === "taskId") continue;
        if (Object.hasOwn(left.input, key) && canonical(left.input[key]) !== canonical(value)) {
          return { valid: false, error: `The plan proposes conflicting values for task field ${key}; clarify the intended value before changes.` };
        }
        left.input[key] = value;
      }
      left.dependsOn = [...new Set([...left.dependsOn, ...right.dependsOn])].filter(id => id !== right.id);
      for (const step of steps) {
        if (step.id !== right.id && step.dependsOn.includes(right.id)) {
          step.dependsOn = [...new Set(step.dependsOn.map(id => id === right.id ? left.id : id))];
        }
      }
      removed.add(right.id);
    }
  }
  return { valid: true, plan: { ...plan, steps: steps.filter(step => !removed.has(step.id)) } };
}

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
    constraints: plan.constraints, steps: plan.steps.map(({ id, capabilityId, input, dependsOn, when }) => ({ id, capabilityId, input, dependsOn, ...(when && { when }) })) };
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
      const itemSchema = schema.items && typeof schema.items === "object" ? schema.items as Record<string, unknown> : null;
      if (!itemSchema) return null;
      schema = itemSchema;
    } else {
      const properties = schema.properties && typeof schema.properties === "object"
        ? schema.properties as Record<string, Record<string, unknown>> : {};
      const propertySchema = Object.hasOwn(properties, part) ? properties[part] : null;
      if (!propertySchema) return null;
      schema = propertySchema;
    }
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
  if (Object.keys(raw).some(key => !["version", "objective", "userConstraints", "constraints", "steps"].includes(key))) {
    return { valid: false, error: "The plan contains unsupported fields; future triggers cannot be silently ignored." };
  }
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
    if (Object.keys(rawStep).some(key => !["id", "capabilityId", "input", "dependsOn", "when"].includes(key)) ||
        typeof rawStep.capabilityId !== "string" || !rawStep.input || typeof rawStep.input !== "object" || Array.isArray(rawStep.input)) {
      return { valid: false, error: `Step ${String(rawStep.id)} has an invalid shape.` };
    }
    const capability = capabilities.find(candidate => candidate.id === rawStep.capabilityId);
    if (!capability) return { valid: false, error: `Step ${rawStep.id} requests an unavailable capability.` };
    let when: WorkflowCondition | undefined;
    if (rawStep.when !== undefined) {
      const condition = rawStep.when;
      if (!condition || typeof condition !== "object" || Array.isArray(condition) ||
          Object.keys(condition).sort().join(",") !== "equals,source") {
        return { valid: false, error: `Step ${rawStep.id} has an invalid condition.` };
      }
      const candidate = condition as Record<string, unknown>;
      const source = reference(candidate.source);
      if (!source || !((rawStep.dependsOn as unknown[]).includes(source.$result.stepId))) {
        return { valid: false, error: `Step ${rawStep.id} condition must reference a declared dependency.` };
      }
      const sourceStep = byId.get(source.$result.stepId)!;
      if (sourceStep.when !== undefined) return { valid: false, error: "Conditions cannot depend on another conditional step." };
      const sourceCapability = capabilities.find(item => item.id === sourceStep.capabilityId);
      const sourceSchema = sourceCapability && outputSchemaFor(sourceCapability, source.$result.path);
      const expected = candidate.equals;
      const compatible = sourceSchema?.type === "string" ? typeof expected === "string" && expected.length <= 500
        : sourceSchema?.type === "boolean" ? typeof expected === "boolean"
          : sourceSchema?.type === "integer" ? typeof expected === "number" && Number.isSafeInteger(expected)
            : sourceSchema?.type === "number" ? typeof expected === "number" && Number.isFinite(expected) : false;
      if (!compatible || (Array.isArray(sourceSchema?.enum) && !sourceSchema.enum.includes(expected))) {
        return { valid: false, error: `Step ${rawStep.id} condition value does not match its declared result type.` };
      }
      when = { source, equals: expected as string | number | boolean };
    }
    // Apply the shared deterministic argument normalization before schema validation.
    // Provider-generated bounded values (for example an oversized search page) must
    // follow the same contract here as direct dispatch, without widening the schema.
    const input = normalizeCapabilityArguments(capability.tool.name, rawStep.input as Record<string, unknown>);
    if (capability.id === "focus.wait_for_completion") {
      const sessionRef = reference(input.sessionId);
      const source = sessionRef ? byId.get(sessionRef.$result.stepId) : undefined;
      if (!sessionRef || sessionRef.$result.path !== "state.sessionId" || source?.capabilityId !== "focus.start" ||
          !(rawStep.dependsOn as unknown[]).includes(sessionRef.$result.stepId)) {
        return { valid: false, error: "Focus completion requires the exact session ID from a declared earlier start_focus_session result." };
      }
    }
    if (capability.id === "tasks.duplicate") {
      const idRef = reference(input.taskId), versionRef = reference(input.expectedVersion);
      const source = idRef ? byId.get(idRef.$result.stepId) : undefined;
      const search = source?.input as Record<string, unknown> | undefined;
      if (!idRef || !versionRef || idRef.$result.path !== "tasks.0.id" ||
          versionRef.$result.path !== "tasks.0.version" || idRef.$result.stepId !== versionRef.$result.stepId ||
          source?.capabilityId !== "tasks.search" || !search || typeof search.query !== "string" || !search.query.trim() ||
          search.list !== "all" || search.status !== "all" || Object.keys(search).some(key => !["query", "list", "status", "offset", "limit"].includes(key)) ||
          (search.offset !== undefined && search.offset !== 0)) {
        return { valid: false, error: "Task duplication requires a same-search ID and version from an exact named, unpaginated all-task search." };
      }
    }
    if (capability.id === "sync.conflict.resolve") {
      const mutationRef = reference(input.clientMutationId);
      const source = mutationRef ? byId.get(mutationRef.$result.stepId) : undefined;
      if (Object.keys(input).some(key => key !== "clientMutationId" && key !== "resolution") ||
          !mutationRef || source?.capabilityId !== "sync.outbox.inspect" ||
          !/^state\.conflicts\.[0-7]\.clientMutationId$/.test(mutationRef.$result.path) ||
          !(rawStep.dependsOn as unknown[]).includes(mutationRef.$result.stepId)) {
        return { valid: false, error: "Sync conflict resolution requires an exact mutation ID from a declared inspect_sync_conflicts result." };
      }
    }
    if (capability.id === "sync.outbox.inspect" && Object.keys(input).length !== 0) {
      return { valid: false, error: "Sync conflict inspection takes no arguments." };
    }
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
    // A typed string is not necessarily a valid schedule. Reject all
    // statically knowable task-domain errors before a previous step can write.
    const scheduleFields = ["scheduledDate", "plannedDate", "deadline", "deadlineTime", "plannedStartTime", "plannedEndTime", "repeatDays"];
    if (!scheduleFields.some(key => reference(input[key]))) {
      const scheduleError = validateTaskScheduleArguments(capability.tool.name, input);
      if (scheduleError) return { valid: false, error: `Step ${rawStep.id}: ${scheduleError}` };
    }
    if (capability.id === "tasks.create" && Object.hasOwn(input, "onlyIfAbsent") && input.onlyIfAbsent !== true) {
      return { valid: false, error: "A task absence condition must be a literal true, never a deferred result." };
    }
    if (!authorize(capability, input)) return { valid: false, error: `Step ${rawStep.id} is not authorized in this context.` };
    ordered.push({ id: rawStep.id as string, capabilityId: rawStep.capabilityId, input,
      dependsOn: rawStep.dependsOn as string[], ...(when && { when }), capability });
  }
  for (const step of ordered) if (step.when && ordered.some(candidate => candidate.id !== step.id &&
      (candidate.dependsOn.includes(step.id) || Object.values(candidate.input).some(value =>
        reference(value)?.$result.stepId === step.id)))) {
    return { valid: false, error: `Conditional step ${step.id} must be terminal and cannot provide results to another step.` };
  }
  if (ordered.length !== 1 && ordered.some(step => ["assistant.settings.autoplay.set", "schedule.availability.days.propose", "assistant.reminders.cancel.preview", "assistant.routines.delete.preview", "assistant.routines.update.preview", "assistant.routines.enabled.set", "assistant.workflow.cancel.request", "assistant.workflow.resume.approved"].includes(step.capabilityId))) {
    return { valid: false, error: "Reply autoplay changes, reminder cancellation reviews, named routine toggles, and workflow resume/cancellation must be requested separately; no partial changes were started." };
  }
  if (ordered.length !== 1 && ordered.some(step => step.capabilityId === "tasks.create" && step.input.onlyIfAbsent === true)) {
    return { valid: false, error: "A task absence condition must be a standalone operation." };
  }
  const conflictReferences = ordered.filter(step => step.capabilityId === "sync.conflict.resolve")
    .map(step => {
      const ref = reference(step.input.clientMutationId)?.$result;
      return ref ? `${ref.stepId}:${ref.path}` : "invalid";
    });
  if (new Set(conflictReferences).size !== conflictReferences.length) {
    return { valid: false, error: "Resolve each inspected sync conflict at most once in a workflow." };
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
  for (const step of ordered) {
    if (step.capability.id === "tasks.create" && step.input.type === "WEEKLY" && !step.input.repeatDays) {
      return { valid: false, error: `Step ${step.id}: choose repeat days for this habit before executing the plan.` };
    }
  }
  const constraints = raw.constraints as Record<string, unknown> | undefined;
  if (!constraints || typeof constraints !== "object" || Array.isArray(constraints) ||
      Object.keys(constraints).some(key => !["maxSteps", "validateAllBeforeExecution"].includes(key)) ||
      constraints.validateAllBeforeExecution !== true || constraints.maxSteps !== 8) {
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

/** Trusted server execution policy, never a field in the model-submitted workflow plan. */
export type WorkflowExecutionGrounding = "exact-named-task-v1";

function resolveReferences(input: Record<string, unknown>, results: Map<string, unknown>, byId: ReadonlyMap<string, ValidatedWorkflowPlan["steps"][number]>, capabilityId: string, priorUniqueOpenTaskId?: string, executionGrounding?: WorkflowExecutionGrounding) {
  const output = { ...input };
  const evidence: WorkflowDispatchEvidence = {};
  if (capabilityId === "tasks.duplicate") {
    const ref = reference(input.taskId);
    const source = ref ? byId.get(ref.$result.stepId) : undefined;
    const result = ref ? results.get(ref.$result.stepId) : undefined;
    const record = result && typeof result === "object" && !Array.isArray(result) ? result as Record<string, unknown> : null;
    const row = Array.isArray(record?.tasks) && record.tasks.length === 1 ? record.tasks[0] as Record<string, unknown> : null;
    if (!record || record.hasMore !== false || record.offset !== 0 || !row || row.virtualHabitOccurrence === true ||
        row.titleTruncated === true || typeof row.title !== "string" || typeof source?.input.query !== "string" ||
        normalizedCopyTitle(row.title) !== normalizedCopyTitle(source.input.query)) {
      throw new Error("Ambiguous task search result; choose one exact saved task before copying.");
    }
  }

  if (capabilityId === "tasks.complete") {
    const ref = reference(input.taskId);
    const source = ref ? byId.get(ref.$result.stepId) : undefined;
    const result = ref ? results.get(ref.$result.stepId) : undefined;
    const record = result && typeof result === "object" && !Array.isArray(result) ? result as Record<string, unknown> : null;
    const priorityTask = record?.task && typeof record.task === "object" && !Array.isArray(record.task)
      ? record.task as Record<string, unknown> : null;
    const resolvedPriorityTask = source?.capabilityId === "tasks.priority.resolve" && ref?.$result.path === "task.id" &&
      record?.resolution === "highest_priority_unfinished" && typeof priorityTask?.id === "string" &&
      typeof priorityTask.title === "string" && priorityTask.isCompleted === false &&
      priorityTask.isSkipped === false;
    const row = Array.isArray(record?.tasks) && record.tasks.length === 1 ? record.tasks[0] as Record<string, unknown> : null;
    const exactOpenTaskSearch = source?.capabilityId === "tasks.search" && ref?.$result.path === "tasks.0.id" &&
      record?.hasMore === false && (record.offset ?? 0) === 0 && row && row.virtualHabitOccurrence !== true &&
      row.titleTruncated !== true && row.isCompleted === false && typeof row.title === "string" &&
      typeof source.input.query === "string" && normalizedCopyTitle(row.title) === normalizedCopyTitle(source.input.query);
    // Legacy direct tool calls may follow a successful authenticated search in
    // an earlier model round. Only the provider's in-memory, single-target
    // evidence can authorize this standalone compatibility path. A literal
    // ID inside a submitted or recovered workflow is not such evidence.
    const priorSearchMatch = !ref && byId.size === 1 && typeof input.taskId === "string" &&
      input.taskId === priorUniqueOpenTaskId;
    if (priorSearchMatch) evidence.taskSearchScope = [input.taskId as string];
    if (!resolvedPriorityTask && !exactOpenTaskSearch && !priorSearchMatch) {
      throw new Error("Ambiguous task search result; choose one exact open task before completing it.");
    }
  }

  if (capabilityId === "tasks.habit.occurrence.set") {
    const taskRef = reference(input.taskId);
    const versionRef = reference(input.expectedVersion);
    const source = taskRef ? byId.get(taskRef.$result.stepId) : undefined;
    const result = taskRef ? results.get(taskRef.$result.stepId) : undefined;
    const record = result && typeof result === "object" && !Array.isArray(result) ? result as Record<string, unknown> : null;
    const row = Array.isArray(record?.tasks) && record.tasks.length === 1 ? record.tasks[0] as Record<string, unknown> : null;
    const dateMatch = typeof input.scheduledDate === "string" ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(input.scheduledDate) : null;
    const occurrenceDate = dateMatch ? new Date(Date.UTC(Number(dateMatch[1]), Number(dateMatch[2]) - 1, Number(dateMatch[3]))) : null;
    const repeatDays = typeof row?.repeatDays === "string" ? row.repeatDays.split(",").map(Number) : [];
    if (!source || source.capabilityId !== "tasks.search" || taskRef?.$result.path !== "tasks.0.id" ||
        versionRef?.$result.stepId !== source.id || versionRef.$result.path !== "tasks.0.version" ||
        !record || record.hasMore !== false || (record.offset ?? 0) !== 0 || !row || row.type !== "WEEKLY" ||
        row.virtualHabitOccurrence === true || row.titleTruncated === true || typeof row.title !== "string" ||
        typeof row.version !== "number" || row.version < 1 || typeof source.input.query !== "string" ||
        normalizedCopyTitle(row.title) !== normalizedCopyTitle(source.input.query)) {
      throw new Error("Ambiguous task search result; choose one exact weekly habit before changing an occurrence.");
    }
    if (!dateMatch || !occurrenceDate || occurrenceDate.getUTCFullYear() !== Number(dateMatch[1]) ||
        occurrenceDate.getUTCMonth() !== Number(dateMatch[2]) - 1 || occurrenceDate.getUTCDate() !== Number(dateMatch[3])) {
      throw new Error("The requested habit occurrence date is invalid.");
    }
    if (!repeatDays.includes(occurrenceDate.getUTCDay())) {
      throw new Error("The requested date is not a scheduled occurrence for this weekly habit.");
    }
  }

  // V2 approves the proposed graph before reading account state. Verify the
  // actual returned entity before mutating it, including in mixed workflows.
  if (executionGrounding === "exact-named-task-v1" &&
      ["tasks.update", "tasks.delete", "tasks.progress.undo"].includes(capabilityId)) {
    const ref = reference(input.taskId);
    const source = ref ? byId.get(ref.$result.stepId) : undefined;
    const result = ref ? results.get(ref.$result.stepId) : undefined;
    const record = result && typeof result === "object" && !Array.isArray(result) ? result as Record<string, unknown> : null;
    const row = Array.isArray(record?.tasks) && record.tasks.length === 1 ? record.tasks[0] as Record<string, unknown> : null;
    if (!source || source.capabilityId !== "tasks.search" || ref?.$result.path !== "tasks.0.id" ||
        !record || record.hasMore !== false || record.offset !== 0 || !row || row.virtualHabitOccurrence === true ||
        row.titleTruncated === true || typeof row.title !== "string" || typeof source.input.query !== "string" ||
        !normalizedCopyTitle(source.input.query) || normalizedCopyTitle(row.title) !== normalizedCopyTitle(source.input.query)) {
      throw new Error("Ambiguous task search result; choose one exact saved task before changing anything.");
    }
  }

  const tierUpdates = [...byId.values()].filter(step => step.capabilityId === "tasks.update" && Object.hasOwn(step.input, "tier"));
  const multipleTierUpdates = capabilityId === "tasks.update" && Object.hasOwn(input, "tier") &&
    tierUpdates.length > 1 && byId.size === tierUpdates.length * 2 &&
    [...byId.values()].every(step => step.capabilityId === "tasks.search" || tierUpdates.includes(step));
  if (multipleTierUpdates) {
    const ref = reference(input.taskId);
    const source = ref ? byId.get(ref.$result.stepId) : undefined;
    const result = ref ? results.get(ref.$result.stepId) : undefined;
    const record = result && typeof result === "object" && !Array.isArray(result) ? result as Record<string, unknown> : null;
    const row = Array.isArray(record?.tasks) && record.tasks.length === 1 ? record.tasks[0] as Record<string, unknown> : null;
    if (!source || source.capabilityId !== "tasks.search" || ref?.$result.path !== "tasks.0.id" ||
        !record || record.hasMore !== false || record.offset !== 0 || !row || row.virtualHabitOccurrence === true ||
        row.titleTruncated === true || typeof row.title !== "string" || typeof source.input.query !== "string" ||
        normalizedCopyTitle(row.title) !== normalizedCopyTitle(source.input.query)) {
      throw new Error("Ambiguous task search result; choose each exact saved task before changing its priority.");
    }
  }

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
    if (/^memberships\.\d+\./.test(ref.$result.path) && result && typeof result === "object" && !Array.isArray(result)) {
      const record = result as Record<string, unknown>;
      if (!Array.isArray(record.memberships) || record.memberships.length !== 1 || record.ambiguous === true || ref.$result.path.startsWith("memberships.0.") === false) {
        throw new Error("Ambiguous Fam membership result; ask the user to identify one exact Fam before preparing a proposal.");
      }
    }
    const invitationMatch = /^invitations\.(\d+)\./.exec(ref.$result.path);
    if (invitationMatch && result && typeof result === "object" && !Array.isArray(result)) {
      const record = result as Record<string, unknown>;
      if (!Array.isArray(record.invitations) || record.invitations.length !== 1 || record.mayBeTruncated === true || invitationMatch[1] !== "0") {
        throw new Error("Ambiguous or incomplete invitation result; ask the user to select one exact pending invitation.");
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

function resolveAndValidate(step: ValidatedWorkflowPlan["steps"][number], results: Map<string, unknown>,
  byId: ReadonlyMap<string, ValidatedWorkflowPlan["steps"][number]>, priorUniqueOpenTaskId?: string, executionGrounding?: WorkflowExecutionGrounding) {
  const resolved = resolveReferences(step.input, results, byId, step.capabilityId, priorUniqueOpenTaskId, executionGrounding);
  const valid = validateCapabilityInput(step.capability, resolved.args);
  if (!valid.valid) throw new Error(valid.error);
  const scheduleError = validateTaskScheduleArguments(step.capability.tool.name, resolved.args);
  if (scheduleError) throw new Error(scheduleError);
  if (step.capabilityId === "tasks.create" && resolved.args.type === "WEEKLY" && !resolved.args.repeatDays) {
    throw new Error("Choose repeat days for this habit before executing the plan.");
  }
  return resolved;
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
  /** Trusted, ephemeral server search evidence; never part of model plan JSON. */
  priorUniqueOpenTaskId?: string;
  /** Server-selected when binding the plan; restored from the durable event on resume. */
  executionGrounding?: WorkflowExecutionGrounding;
}) {
  const results = new Map<string, unknown>(Object.entries(input.initialResults ?? {}));
  const planSteps: ValidatedWorkflowPlan["steps"] = input.plan.steps;
  const completedStepIds = new Set(input.completedStepIds ?? []);
  const priorUniqueOpenTaskId = completedStepIds.size === 0 && results.size === 0
    ? input.priorUniqueOpenTaskId : undefined;
  const outcomes: Array<{ stepId: string; capabilityId: string; status: "COMPLETED" | "SKIPPED" | "FAILED" | "OUTCOME_UNKNOWN" | "CANCELLED" | "WAITING_DEVICE" | "WAITING_APPROVAL"; result?: unknown }> = [];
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
    // Complete independent reads before *any* ready side effect. Reads
    // explicitly depending on a write retain that dependency. This exposes
    // ambiguous/missing result references for the entire ready frontier.
    const readyRead = ready.find(step => step.capability.policy === "read");
    const step = readyRead ?? ready.find(candidate => candidate.capability.policy === "approval") ?? ready[0];
    if (!step) {
      outcomes.push({ stepId: "plan", capabilityId: "workflow.plan", status: "FAILED", result: { error: "No executable workflow step is ready." } });
      break;
    }
    if (input.signal?.aborted) { outcomes.push({ stepId: step.id, capabilityId: step.capabilityId, status: "CANCELLED" }); break; }
    if (!readyRead) {
      let rejected = false;
      for (const candidate of ready) {
        try { resolveAndValidate(candidate, results, byId, priorUniqueOpenTaskId, input.executionGrounding); }
        catch (error) {
          outcomes.push({ stepId: candidate.id, capabilityId: candidate.capabilityId, status: "FAILED",
            result: { error: error instanceof Error ? error.message : "Plan preflight failed." } });
          rejected = true; break;
        }
      }
      if (rejected) break;
    }
    let dispatched = false;
    try {
      const { args, evidence } = resolveAndValidate(step, results, byId, priorUniqueOpenTaskId, input.executionGrounding);
      // Cancellation during argument validation still precedes any effect.
      if (input.signal?.aborted) { outcomes.push({ stepId: step.id, capabilityId: step.capabilityId, status: "CANCELLED" }); break; }
      if (step.when) {
        const source = results.get(step.when.source.$result.stepId);
        const actual = readPath(source, step.when.source.$result.path);
        if (actual === undefined) throw new Error("Conditional result is unavailable; no action was started.");
        if (actual !== step.when.equals) {
          outcomes.push({ stepId: step.id, capabilityId: step.capabilityId, status: "SKIPPED",
            result: { skipped: true, reason: "condition_not_met" } });
          pendingSteps.delete(step.id);
          completedStepIds.add(step.id);
          continue;
        }
      }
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
