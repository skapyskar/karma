import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(".") && !specifier.endsWith(".ts") && context.parentURL) {
      const candidate = fileURLToPath(new URL(`${specifier}.ts`, context.parentURL));
      if (existsSync(candidate)) return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
});

const { assistantWorkflowFingerprint, canTransitionAssistantWorkflow, classifyAssistantWorkflowOutcome } =
  await import("../src/lib/assistant/workflowPolicy.ts");
const { assistantCancellationOutcome } = await import("../src/lib/assistant/cancellation.ts");
const { canResumeRoutineRun, routineResumeBlocker } = await import("../src/lib/assistant/routineRecovery.ts");
const { registerAssistantCapabilities } = await import("../src/lib/assistant/capabilityRegistry.ts");
const { routineCapabilities } = await import("../src/lib/assistant/routinePolicy.ts");
const { coalesceIndependentTaskUpdates, executeValidatedWorkflowPlan, validateWorkflowPlan, workflowPlanFingerprint, hasCompletedWorkflowEffect } = await import("../src/lib/assistant/workflowPlan.ts");

const basePlanCapabilities = registerAssistantCapabilities([
  { name: "create_task", description: "Create task", parameters: { type: "object", required: ["title"], properties: {
    title: { type: "string", minLength: 1, maxLength: 120 }, type: { type: "string", enum: ["DAILY", "WEEKLY", "BACKLOG"] },
    tier: { type: "string", enum: ["S", "A", "B", "C"] }, allocatedDuration: { type: "integer", minimum: 1, maximum: 1440 },
  } } },
  { name: "update_task", description: "Update task", parameters: { type: "object", required: ["taskId"], properties: {
    taskId: { type: "string", minLength: 1, maxLength: 100 }, tier: { type: "string", enum: ["S", "A", "B", "C"] },
  } } },
  { name: "search_tasks", description: "Search tasks", parameters: { type: "object", properties: {
    query: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 20 },
    offset: { type: "integer", minimum: 0, maximum: 1000 },
  } } },
]);
const planCapabilities = [...basePlanCapabilities, ...routineCapabilities(basePlanCapabilities).filter(capability => capability.target === "device")];
const planConstraints = { maxSteps: 8, validateAllBeforeExecution: true };

test("plan fingerprint ignores object key order but changes with plan version, constraints, or inputs", () => {
  const first = { version: 1, constraints: planConstraints, steps: [
    { id: "create", capabilityId: "tasks.create", dependsOn: [], input: { title: "Read", tier: "A" } },
  ] };
  const reordered = { steps: [{ input: { tier: "A", title: "Read" }, dependsOn: [], capabilityId: "tasks.create", id: "create" }],
    constraints: { validateAllBeforeExecution: true, maxSteps: 8 }, version: 1 };
  assert.equal(workflowPlanFingerprint(first), workflowPlanFingerprint(reordered));
  assert.notEqual(workflowPlanFingerprint(first), workflowPlanFingerprint({ ...first, version: 2 }));
  assert.notEqual(workflowPlanFingerprint(first), workflowPlanFingerprint({ ...first,
    steps: [{ ...first.steps[0], input: { title: "Write", tier: "A" } }] }));
});

test("independent edits to one task become one reviewable update with all dependencies", () => {
  const plan = { version: 1, constraints: planConstraints, steps: [
    { id: "lookup", capabilityId: "tasks.search", dependsOn: [], input: { query: "DSA" } },
    { id: "rename", capabilityId: "tasks.update", dependsOn: ["lookup"], input: {
      taskId: { $result: { stepId: "lookup", path: "tasks.0.id" } }, title: "DSA revision",
    } },
    { id: "lookupNotes", capabilityId: "context.application.read", dependsOn: [], input: {} },
    { id: "addNotes", capabilityId: "tasks.update", dependsOn: ["lookup", "lookupNotes"], input: {
      taskId: { $result: { stepId: "lookup", path: "tasks.0.id" } }, description: "Use spaced repetition",
    } },
    { id: "focus", capabilityId: "focus.start", dependsOn: ["addNotes"], input: { minutes: 25, taskSelection: "none" } },
  ] };
  const result = coalesceIndependentTaskUpdates(plan);
  assert.equal(result.valid, true);
  assert.equal(result.plan.steps.filter(step => step.capabilityId === "tasks.update").length, 1);
  const update = result.plan.steps.find(step => step.capabilityId === "tasks.update");
  assert.deepEqual(update.input, { taskId: { $result: { stepId: "lookup", path: "tasks.0.id" } },
    title: "DSA revision", description: "Use spaced repetition" });
  assert.deepEqual(update.dependsOn, ["lookup", "lookupNotes"]);
  assert.deepEqual(result.plan.steps.find(step => step.id === "focus").dependsOn, [update.id]);
});

test("conflicting edits to the same task field fail before execution", () => {
  const result = coalesceIndependentTaskUpdates({ version: 1, constraints: planConstraints, steps: [
    { id: "one", capabilityId: "tasks.update", dependsOn: [], input: { taskId: "task-1", title: "DSA" } },
    { id: "two", capabilityId: "tasks.update", dependsOn: [], input: { taskId: "task-1", title: "Algorithms" } },
  ] });
  assert.equal(result.valid, false);
  assert.match(result.error, /conflicting values for task field title/);
});

test("dependent task edits remain separate", () => {
  const result = coalesceIndependentTaskUpdates({ version: 1, constraints: planConstraints, steps: [
    { id: "one", capabilityId: "tasks.update", dependsOn: [], input: { taskId: "task-1", title: "DSA" } },
    { id: "two", capabilityId: "tasks.update", dependsOn: ["one"], input: { taskId: "task-1", tier: "A" } },
  ] });
  assert.equal(result.valid, true);
  assert.equal(result.plan.steps.filter(step => step.capabilityId === "tasks.update").length, 2);
});

test("task edits whose receipt is consumed remain separate", () => {
  const result = coalesceIndependentTaskUpdates({ version: 1, constraints: planConstraints, steps: [
    { id: "one", capabilityId: "tasks.update", dependsOn: [], input: { taskId: "task-1", title: "DSA" } },
    { id: "two", capabilityId: "tasks.update", dependsOn: [], input: { taskId: "task-1", tier: "A" } },
    { id: "consume", capabilityId: "context.application.read", dependsOn: ["two"], input: {
      source: { $result: { stepId: "two", path: "approvalId" } },
    } },
  ] });
  assert.equal(result.valid, true);
  assert.equal(result.plan.steps.filter(step => step.capabilityId === "tasks.update").length, 2);
});

test("validated typed plans resolve declared dependencies across server and device steps", async () => {
  const candidate = { version: 1, constraints: planConstraints, steps: [
    { id: "make", capabilityId: "tasks.create", dependsOn: [], input: { title: "Revision", type: "DAILY", tier: "B" } },
    { id: "prioritize", capabilityId: "tasks.update", dependsOn: ["make"], input: { taskId: { $result: { stepId: "make", path: "id" } }, tier: "A" } },
    { id: "focus", capabilityId: "focus.start", dependsOn: ["prioritize"], input: { minutes: 25, taskSelection: "none" } },
  ] };
  const checked = validateWorkflowPlan(candidate, planCapabilities);
  assert.equal(checked.valid, true, checked.valid ? undefined : checked.error);
  const calls = [];
  const outcome = await executeValidatedWorkflowPlan({ plan: checked.plan, execute: async (step, args) => {
    calls.push({ id: step.id, target: step.capability.target, args });
    return { ok: true, result: step.id === "make" ? { id: "task-123" } : { accepted: true } };
  } });
  assert.equal(outcome.status, "COMPLETED");
  assert.deepEqual(calls.map(call => call.target), ["server", "server", "device"]);
  assert.equal(calls[1].args.taskId, "task-123");
});

test("resuming a plan skips completed effects and restores their results for dependent steps", async () => {
  const candidate = { version: 1, constraints: planConstraints, steps: [
    { id: "search", capabilityId: "tasks.search", dependsOn: [], input: { query: "notes" } },
    { id: "edit", capabilityId: "tasks.update", dependsOn: ["search"], input: {
      taskId: { $result: { stepId: "search", path: "tasks.0.id" } }, tier: "S",
    } },
  ] };
  const checked = validateWorkflowPlan(candidate, planCapabilities);
  assert.equal(checked.valid, true);
  const calls = [];
  const resumed = await executeValidatedWorkflowPlan({ plan: checked.plan, completedStepIds: ["search"],
    initialResults: { search: { tasks: [{ id: "task-from-prior-result", title: "Notes" }] } },
    execute: async (_step, args) => { calls.push(args); return { ok: true, result: { saved: true } }; },
  });
  assert.equal(resumed.status, "COMPLETED");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].taskId, "task-from-prior-result");
});

test("typed result conditions dispatch only matching terminal steps and change the durable fingerprint", async () => {
  const candidate = { version: 1, constraints: planConstraints, steps: [
    { id: "search", capabilityId: "tasks.search", dependsOn: [], input: { query: "notes" } },
    { id: "edit", capabilityId: "tasks.update", dependsOn: ["search"],
      when: { source: { $result: { stepId: "search", path: "tasks.0.id" } }, equals: "task-notes" },
      input: { taskId: { $result: { stepId: "search", path: "tasks.0.id" } }, tier: "S" } },
  ] };
  const checked = validateWorkflowPlan(candidate, planCapabilities);
  assert.equal(checked.valid, true, checked.valid ? undefined : checked.error);
  assert.notEqual(workflowPlanFingerprint(checked.plan), workflowPlanFingerprint({ ...candidate,
    steps: candidate.steps.map((step, index) => index ? { ...step, when: { ...step.when, equals: "different-task" } } : step) }));

  const called = [];
  const skipped = await executeValidatedWorkflowPlan({ plan: checked.plan, execute: async step => {
    called.push(step.id);
    return { ok: true, result: { tasks: [{ id: "another-task" }] } };
  } });
  assert.equal(skipped.status, "COMPLETED");
  assert.deepEqual(called, ["search"]);
  assert.equal(skipped.outcomes.find(outcome => outcome.stepId === "edit").status, "SKIPPED");

  const matchedCalls = [];
  const resumed = await executeValidatedWorkflowPlan({ plan: checked.plan, completedStepIds: ["search"],
    initialResults: { search: { tasks: [{ id: "task-notes" }] } },
    execute: async (step, args) => { matchedCalls.push({ id: step.id, args }); return { ok: true, result: { saved: true } }; },
  });
  assert.equal(resumed.status, "COMPLETED");
  assert.deepEqual(matchedCalls, [{ id: "edit", args: { taskId: "task-notes", tier: "S" } }]);

  const resumedFalse = await executeValidatedWorkflowPlan({ plan: checked.plan, completedStepIds: ["search"],
    initialResults: { search: { tasks: [{ id: "another-task" }] } },
    execute: async step => { assert.equal(step.id, "search", "completed dependency must not be replayed");
      return { ok: true, result: { tasks: [{ id: "another-task" }] } }; },
  });
  assert.equal(resumedFalse.status, "COMPLETED");
  assert.equal(resumedFalse.outcomes.find(outcome => outcome.stepId === "edit").status, "SKIPPED");

  const controller = new AbortController();
  const cancelledCalls = [];
  const cancelled = await executeValidatedWorkflowPlan({ plan: checked.plan, signal: controller.signal, execute: async step => {
    cancelledCalls.push(step.id);
    controller.abort();
    return { ok: true, result: { tasks: [{ id: "task-notes" }] } };
  } });
  assert.equal(cancelled.status, "CANCELLED");
  assert.deepEqual(cancelledCalls, ["search"]);
});

test("typed conditions require declared, typed dependency output and cannot feed another step", () => {
  const base = { version: 1, constraints: planConstraints, steps: [
    { id: "search", capabilityId: "tasks.search", dependsOn: [], input: { query: "notes" } },
    { id: "edit", capabilityId: "tasks.update", dependsOn: ["search"],
      when: { source: { $result: { stepId: "search", path: "tasks.0.id" } }, equals: true },
      input: { taskId: "task-notes", tier: "S" } },
  ] };
  assert.equal(validateWorkflowPlan(base, planCapabilities).valid, false);
  const undeclared = structuredClone(base);
  undeclared.steps[1].dependsOn = [];
  assert.equal(validateWorkflowPlan(undeclared, planCapabilities).valid, false);
  const downstream = structuredClone(base);
  downstream.steps[1].when.equals = "task-notes";
  downstream.steps.push({ id: "later", capabilityId: "tasks.create", dependsOn: ["edit"], input: { title: "After", type: "DAILY" } });
  assert.equal(validateWorkflowPlan(downstream, planCapabilities).valid, false);
});

test("independent approval steps run before direct writes and resume without replay", async () => {
  const checked = validateWorkflowPlan({ version: 1, constraints: planConstraints, steps: [
    { id: "replacement", capabilityId: "tasks.create", dependsOn: [], input: { title: "Tea Time", type: "DAILY" } },
    { id: "remove-old", capabilityId: "tasks.update", dependsOn: [], input: { taskId: "old-tea", tier: "A" } },
  ] }, planCapabilities);
  assert.equal(checked.valid, true, checked.valid ? undefined : checked.error);
  const firstCalls = [];
  const paused = await executeValidatedWorkflowPlan({ plan: checked.plan, execute: async step => {
    firstCalls.push(step.id);
    return { ok: true, result: { requiresConfirmation: true, approvalId: "approval-1" }, pause: "WAITING_APPROVAL" };
  } });
  assert.equal(paused.status, "WAITING_APPROVAL");
  assert.deepEqual(firstCalls, ["remove-old"], "No replacement create may commit before the destructive edit is approved.");
  const resumedCalls = [];
  const resumed = await executeValidatedWorkflowPlan({ plan: checked.plan, completedStepIds: ["remove-old"],
    initialResults: { "remove-old": { committed: true } }, execute: async step => {
      resumedCalls.push(step.id);
      return { ok: true, result: { title: "Tea Time" } };
    } });
  assert.equal(resumed.status, "COMPLETED");
  assert.deepEqual(resumedCalls, ["replacement"]);
});

test("plan validation rejects cycles, undeclared result references, unavailable capabilities and denied authorization", () => {
  const step = { id: "read", capabilityId: "tasks.search", input: { query: "math" }, dependsOn: [] };
  assert.equal(validateWorkflowPlan({ version: 1, constraints: planConstraints, steps: [
    { ...step, dependsOn: ["write"] }, { id: "write", capabilityId: "tasks.create", input: { title: "x" }, dependsOn: ["read"] },
  ] }, planCapabilities).valid, false);
  assert.equal(validateWorkflowPlan({ version: 1, constraints: planConstraints, steps: [
    { id: "write", capabilityId: "tasks.create", input: { title: "x" }, dependsOn: [], },
    { id: "edit", capabilityId: "tasks.update", input: { taskId: { $result: { stepId: "write", path: "id" } } }, dependsOn: [] },
  ] }, planCapabilities).valid, false);
  assert.equal(validateWorkflowPlan({ version: 1, constraints: planConstraints, steps: [
    { id: "write", capabilityId: "tasks.create", input: { title: "x" }, dependsOn: [] },
    { id: "edit", capabilityId: "tasks.update", input: { taskId: { $result: { stepId: "write", path: "missing.path" } } }, dependsOn: ["write"] },
  ] }, planCapabilities).valid, false);
  assert.equal(validateWorkflowPlan({ version: 1, constraints: planConstraints, steps: [
    { id: "read", capabilityId: "tasks.search", input: {}, dependsOn: [] },
    { id: "edit", capabilityId: "tasks.update", input: { taskId: { $result: { stepId: "read", path: "hasMore" } } }, dependsOn: ["read"] },
  ] }, planCapabilities).valid, false);
  assert.equal(validateWorkflowPlan({ version: 1, constraints: planConstraints, steps: [
    { id: "x", capabilityId: "device.execute", input: {}, dependsOn: [] },
  ] }, planCapabilities).valid, false);
  assert.equal(validateWorkflowPlan({ version: 1, constraints: planConstraints, steps: [step] }, planCapabilities, () => false).valid, false);
});

test("compact planner input still rejects unregistered local effects and injected authority fields", () => {
  const first = { id: "read", capabilityId: "tasks.search", input: { query: "DSA" }, dependsOn: [] };
  const create = { id: "create", capabilityId: "tasks.create", input: { title: "Gym bag" }, dependsOn: ["read"] };
  const validate = steps => validateWorkflowPlan({ version: 1, constraints: planConstraints, steps }, planCapabilities);
  assert.equal(validate([first, create]).valid, true);
  for (const input of [
    { title: "Gym bag", userId: "other-account" },
    { title: "Gym bag", operationId: "invented-operation" },
    { title: "Gym bag", approvalId: "invented-approval" },
    { title: "Gym bag", allocatedDuration: 1441 },
    { title: "Gym bag", tier: "VIP" },
    { title: "Gym bag", plannedStartTime: "2026-12-29T18:00:00+05:30" },
    JSON.parse('{"title":"Gym bag","__proto__":{"authorized":true}}'),
  ]) {
    assert.equal(validate([first, { ...create, input }]).valid, false);
  }
  assert.equal(validate([first, { ...create, capabilityId: "tasks.duplicate.offline", input: {
    requests: [{ title: "Gym bag", destination: "BACKLOG" }],
  } }]).valid, false);
  assert.equal(validate(Array.from({ length: 9 }, (_, index) => ({
    ...create, id: `create-${index}`, input: { title: `Task ${index}` }, dependsOn: [],
  }))).valid, false);
});

test("workflow prevalidation applies only bounded search pagination normalization", () => {
  const checked = validateWorkflowPlan({ version: 1, constraints: planConstraints, steps: [
    { id: "read", capabilityId: "tasks.search", input: { query: "today", limit: 500, offset: 5000 }, dependsOn: [] },
  ] }, planCapabilities);
  assert.equal(checked.valid, true, checked.valid ? undefined : checked.error);
  assert.deepEqual(checked.plan.steps[0].input, { query: "today", limit: 20, offset: 1000 });

  const malformed = validateWorkflowPlan({ version: 1, constraints: planConstraints, steps: [
    { id: "read", capabilityId: "tasks.search", input: { query: "today", limit: 2.5 }, dependsOn: [] },
  ] }, planCapabilities);
  assert.equal(malformed.valid, false, "Non-integer arguments must still fail the production schema.");
});

test("workflow prevalidation rejects duplicate task creations before any write can begin", () => {
  const duplicate = validateWorkflowPlan({ version: 1, constraints: planConstraints, steps: [
    { id: "create-a", capabilityId: "tasks.create", input: { title: "Tea Time", type: "WEEKLY" }, dependsOn: [] },
    { id: "create-b", capabilityId: "tasks.create", input: { title: "  tea   time ", type: "DAILY" }, dependsOn: [] },
  ] }, planCapabilities);
  assert.equal(duplicate.valid, false);
  assert.match(duplicate.error, /same task more than once/i);
});

test("unknown device outcomes stop a plan without replaying later steps", async () => {
  const checked = validateWorkflowPlan({ version: 1, constraints: planConstraints, steps: [
    { id: "music", capabilityId: "audio.music.control", input: { channel: "music", action: "play" }, dependsOn: [] },
    { id: "next", capabilityId: "tasks.create", input: { title: "After music" }, dependsOn: ["music"] },
  ] }, planCapabilities);
  assert.equal(checked.valid, true);
  const calls = [];
  const result = await executeValidatedWorkflowPlan({ plan: checked.plan, execute: async step => {
    calls.push(step.id); return { ok: false, outcomeUnknown: true, result: { reason: "no device receipt" } };
  } });
  assert.equal(result.status, "OUTCOME_UNKNOWN");
  assert.deepEqual(calls, ["music"]);
});

test("provider workflow validation checks music action semantics before saving a device step", () => {
  const plan = input => ({ version: 1, constraints: planConstraints, steps: [
    { id: "audio", capabilityId: "audio.music.control", dependsOn: [], input },
  ] });
  assert.equal(validateWorkflowPlan(plan({ channel: "music", action: "seek", value: 120 }), planCapabilities).valid, true);
  assert.equal(validateWorkflowPlan(plan({ channel: "music", action: "volume", value: 86400 }), planCapabilities).valid, false);
  assert.equal(validateWorkflowPlan(plan({ channel: "music", action: "repeat", mode: "forever" }), planCapabilities).valid, false);
});

test("a saved plan pauses at a durable device handoff and resumes only from its saved receipt", async () => {
  const checked = validateWorkflowPlan({ version: 1, constraints: planConstraints, steps: [
    { id: "focus", capabilityId: "focus.start", input: { minutes: 25, taskSelection: "none" }, dependsOn: [] },
    { id: "music", capabilityId: "audio.music.control", input: { channel: "music", action: "play" }, dependsOn: ["focus"] },
  ] }, planCapabilities);
  assert.equal(checked.valid, true);
  const calls = [];
  const result = await executeValidatedWorkflowPlan({ plan: checked.plan, execute: async step => {
    calls.push(step.id);
    return { ok: true, result: { pendingActionId: "device-action-1" }, pause: "WAITING_DEVICE" };
  } });
  assert.equal(result.status, "WAITING_DEVICE");
  assert.deepEqual(calls, ["focus"]);
});

test("client cancellation reports only workflow states it can verify", () => {
  assert.equal(assistantCancellationOutcome("CANCELLED", false), "cancelled");
  assert.equal(assistantCancellationOutcome("COMMITTED", false), "completed");
  assert.equal(assistantCancellationOutcome("PARTIALLY_COMMITTED", false), "partial");
  assert.equal(assistantCancellationOutcome("FAILED", false), "failed");
  assert.equal(assistantCancellationOutcome("AWAITING_APPROVAL", false), "awaiting-approval");
  assert.equal(assistantCancellationOutcome("EXECUTING", false), "unknown");
  assert.equal(assistantCancellationOutcome(null, false), "unknown");
  assert.equal(assistantCancellationOutcome("EXECUTING", true), "saved-actions");
});

test("workflow fingerprints are stable by object key order and bind the full turn input", () => {
  const a = { message: "add study", history: [{ role: "user", content: "plan" }], scene: { screen: "today", user: { id: "u1" } } };
  const b = { scene: { user: { id: "u1" }, screen: "today" }, history: [{ content: "plan", role: "user" }], message: "add study" };
  assert.equal(assistantWorkflowFingerprint(a), assistantWorkflowFingerprint(b));
  assert.notEqual(assistantWorkflowFingerprint(a), assistantWorkflowFingerprint({ ...a, message: "add two studies" }));
  assert.notEqual(assistantWorkflowFingerprint(a), assistantWorkflowFingerprint({ ...a, scene: { screen: "tasks" } }));
});

test("workflow transition policy allows review, commit and recovery but rejects terminal rewrites", () => {
  assert.equal(canTransitionAssistantWorkflow("EXECUTING", "AWAITING_APPROVAL"), true);
  assert.equal(canTransitionAssistantWorkflow("EXECUTING", "CANCELLED"), true);
  assert.equal(canTransitionAssistantWorkflow("CANCEL_REQUESTED", "CANCELLED"), true);
  assert.equal(canTransitionAssistantWorkflow("OUTCOME_UNKNOWN", "CANCEL_REQUESTED"), true);
  assert.equal(canTransitionAssistantWorkflow("AWAITING_APPROVAL", "COMMITTED"), true);
  assert.equal(canTransitionAssistantWorkflow("AWAITING_APPROVAL", "CANCELLED"), true);
  assert.equal(canTransitionAssistantWorkflow("OUTCOME_UNKNOWN", "AWAITING_APPROVAL"), true);
  assert.equal(canTransitionAssistantWorkflow("PARTIALLY_COMMITTED", "EXECUTING"), true);
  assert.equal(canTransitionAssistantWorkflow("FAILED", "EXECUTING"), true);
  assert.equal(canTransitionAssistantWorkflow("COMPLETED", "EXECUTING"), false);
  assert.equal(canTransitionAssistantWorkflow("made-up", "COMMITTED"), false);
});

test("routine continuation requires current version and a fully resolved approval step", () => {
  assert.equal(canResumeRoutineRun("AWAITING_APPROVAL", 3, 3), true);
  assert.equal(canResumeRoutineRun("AWAITING_APPROVAL", 2, 3), false);
  assert.equal(canResumeRoutineRun("COMPLETED", 3, 3), false);
  assert.match(routineResumeBlocker([{ state: "WAITING_APPROVAL", hasReceipt: true }]), /Approve or reject/);
  assert.equal(routineResumeBlocker([{ state: "COMPLETED", hasReceipt: true }, { state: "FAILED", hasReceipt: false }]), null);
});

test("workflow outcome distinguishes proposals, commits, partial results and unknown outcomes", () => {
  const proposal = classifyAssistantWorkflowOutcome({ toolResults: [{ tool: "update_task", ok: true,
    result: { requiresConfirmation: true, approvalId: "approve-1" } }] });
  assert.equal(proposal.state, "AWAITING_APPROVAL");
  assert.deepEqual(proposal.summary.approvalIds, ["approve-1"]);

  const partial = classifyAssistantWorkflowOutcome({ toolResults: [
    { tool: "create_task", ok: true, result: { id: "task-1" } },
    { tool: "update_task", ok: true, result: { requiresConfirmation: true, approvalId: "approve-2" } },
  ] });
  assert.equal(partial.state, "PARTIALLY_COMMITTED");
  assert.deepEqual(partial.summary.approvalIds, ["approve-2"]);

  assert.equal(classifyAssistantWorkflowOutcome({ toolResults: [{ tool: "complete_task", ok: true }] }).state, "COMMITTED");
  assert.equal(classifyAssistantWorkflowOutcome({ toolResults: [{ tool: "create_reminder", ok: true,
    result: { saved: true, scheduleState: "scheduled" } }] }).state, "COMMITTED");
  assert.equal(classifyAssistantWorkflowOutcome({ toolResults: [{ tool: "set_habit_occurrence", ok: true,
    result: { success: true } }] }).state, "COMMITTED");
  assert.equal(classifyAssistantWorkflowOutcome({ toolResults: [{ tool: "focus.start", ok: true,
    result: { pendingDeviceAction: { actionId: "pending" } } }] }).state, "WAITING_DEVICE");
  assert.equal(classifyAssistantWorkflowOutcome({ issue: "outcome-unknown" }).state, "OUTCOME_UNKNOWN");
  assert.equal(classifyAssistantWorkflowOutcome({ toolResults: [{ tool: "create_task", ok: false }] }).state, "FAILED");
});

test("DAG rejects missing, repeated and self dependencies and malformed references before execution", () => {
  const first = { id: "read", capabilityId: "tasks.search", input: { query: "DSA" }, dependsOn: [] };
  const write = { id: "write", capabilityId: "tasks.update", input: { taskId: { $result: { stepId: "read", path: "tasks.0.id" } }, tier: "A" }, dependsOn: ["read"] };
  const validate = steps => validateWorkflowPlan({ version: 1, constraints: planConstraints, steps }, planCapabilities);
  for (const deps of [["missing"], ["read", "read"], ["write"], [3]]) assert.equal(validate([first, { ...write, dependsOn: deps }]).valid, false);
  for (const path of ["tasks.0.constructor", "tasks..0.id", "tasks.0.__proto__", "tasks.0.id."]) {
    assert.equal(validate([first, { ...write, input: { ...write.input, taskId: { $result: { stepId: "read", path } } } }]).valid, false);
  }
  assert.equal(validate([first, { ...write, input: { ...write.input, taskId: { $result: { stepId: "read", path: "tasks.0.id", extra: true } } } }]).valid, false);
});

test("invalid restored progress never dispatches any action", async () => {
  const checked = validateWorkflowPlan({ version: 1, constraints: planConstraints, steps: [
    { id: "read", capabilityId: "tasks.search", input: { query: "DSA" }, dependsOn: [] },
    { id: "write", capabilityId: "tasks.update", input: { taskId: { $result: { stepId: "read", path: "tasks.0.id" } }, tier: "A" }, dependsOn: ["read"] },
  ] }, planCapabilities);
  assert.equal(checked.valid, true);
  for (const [ids, results] of [[ ["write"], { write: {} } ], [ ["read"], {} ], [ ["read", "read"], { read: {} } ], [ ["unknown"], { unknown: {} } ], [ [], { read: {} } ]]) {
    const outcome = await executeValidatedWorkflowPlan({ plan: checked.plan, completedStepIds: ids, initialResults: results,
      execute: async () => assert.fail("Inconsistent recovery must not dispatch") });
    assert.equal(outcome.status, "OUTCOME_UNKNOWN");
  }
});

test("two independent entity reads remain separate through approval and dependent device handoff", async () => {
  const checked = validateWorkflowPlan({ version: 1, constraints: planConstraints, steps: [
    { id: "first", capabilityId: "tasks.search", input: { query: "DSA" }, dependsOn: [] },
    { id: "second", capabilityId: "tasks.search", input: { query: "OS" }, dependsOn: [] },
    { id: "edit-first", capabilityId: "tasks.update", input: { taskId: { $result: { stepId: "first", path: "tasks.0.id" } }, tier: "A" }, dependsOn: ["first", "second"] },
    { id: "edit-second", capabilityId: "tasks.update", input: { taskId: { $result: { stepId: "second", path: "tasks.0.id" } }, tier: "B" }, dependsOn: ["second", "edit-first"] },
    { id: "focus", capabilityId: "focus.start", input: { minutes: 25, taskSelection: "none" }, dependsOn: ["edit-second"] },
  ] }, planCapabilities);
  assert.equal(checked.valid, true, checked.valid ? undefined : checked.error);
  const calls = [];
  const initialResults = { first: { tasks: [{ id: "dsa", title: "DSA" }] }, second: { tasks: [{ id: "os", title: "OS" }] } };
  const first = await executeValidatedWorkflowPlan({ plan: checked.plan, execute: async (step, args, evidence) => {
    calls.push([step.id, args.taskId]);
    assert.deepEqual(evidence.taskSearchScope, step.id === "edit-first" ? ["dsa"] : undefined);
    if (step.id in initialResults) return { ok: true, result: initialResults[step.id] };
    return { ok: true, result: { approvalId: "first-approval" }, pause: "WAITING_APPROVAL" };
  } });
  assert.equal(first.status, "WAITING_APPROVAL");
  assert.deepEqual(calls, [["first", undefined], ["second", undefined], ["edit-first", "dsa"]]);
  const second = await executeValidatedWorkflowPlan({ plan: checked.plan, completedStepIds: ["first", "second", "edit-first"],
    initialResults: { ...initialResults, "edit-first": { appliedCount: 1 } }, execute: async (step, args, evidence) => {
      assert.deepEqual(evidence.taskSearchScope, ["os"]);
      calls.push([step.id, args.taskId]); return { ok: true, result: { approvalId: "second-approval" }, pause: "WAITING_APPROVAL" };
    } });
  assert.equal(second.status, "WAITING_APPROVAL");
  assert.deepEqual(calls.at(-1), ["edit-second", "os"]);
  const final = await executeValidatedWorkflowPlan({ plan: checked.plan, completedStepIds: ["first", "second", "edit-first", "edit-second"],
    initialResults: { ...initialResults, "edit-first": { appliedCount: 1 }, "edit-second": { appliedCount: 1 } }, execute: async (step, args) => {
      calls.push([step.id, args.taskId]); return { ok: true, result: { pendingDeviceAction: {} }, pause: "WAITING_DEVICE" };
    } });
  assert.equal(final.status, "WAITING_DEVICE");
  assert.deepEqual(calls.at(-1), ["focus", undefined]);
});

test("dispatch exception after a possible effect is unknown even when cancelled; dependents never run", async () => {
  const checked = validateWorkflowPlan({ version: 1, constraints: planConstraints, steps: [
    { id: "create", capabilityId: "tasks.create", input: { title: "First" }, dependsOn: [] },
    { id: "focus", capabilityId: "focus.start", input: { minutes: 25, taskSelection: "none" }, dependsOn: ["create"] },
  ] }, planCapabilities);
  assert.equal(checked.valid, true);
  const controller = new AbortController();
  const calls = [];
  const outcome = await executeValidatedWorkflowPlan({ plan: checked.plan, signal: controller.signal, execute: async step => {
    calls.push(step.id); controller.abort(); throw new Error("simulated acknowledgement lost after effect");
  } });
  assert.equal(outcome.status, "OUTCOME_UNKNOWN");
  assert.deepEqual(calls, ["create"]);
});

test("read exceptions and ambiguous referenced results are definite failures before mutation", async () => {
  const checked = validateWorkflowPlan({ version: 1, constraints: planConstraints, steps: [
    { id: "read", capabilityId: "tasks.search", input: { query: "DSA" }, dependsOn: [] },
    { id: "write", capabilityId: "tasks.update", input: { taskId: { $result: { stepId: "read", path: "tasks.0.id" } }, tier: "A" }, dependsOn: ["read"] },
  ] }, planCapabilities);
  const readFailure = await executeValidatedWorkflowPlan({ plan: checked.plan, execute: async step => {
    assert.equal(step.id, "read"); throw new Error("read failed");
  } });
  assert.equal(readFailure.status, "FAILED");
  for (const result of [{ tasks: [{ id: "dsa" }, { id: "dsa2" }] }, { tasks: [{ id: "dsa" }], hasMore: true }, { tasks: { 0: { id: "dsa" } } }]) {
    const outcome = await executeValidatedWorkflowPlan({ plan: checked.plan, execute: async step => {
      assert.equal(step.id, "read"); return { ok: true, result };
    } });
    assert.equal(outcome.status, "FAILED");
    assert.match(outcome.outcomes.at(-1).result.error, /Ambiguous task search result/);
  }
});

test("V2 named-task mutations reject fuzzy, incomplete, virtual and ambiguous search results before dispatch", async () => {
  const extra = registerAssistantCapabilities(["delete_task", "uncomplete_task"].map(name => ({
    name, description: "Change a saved task", parameters: { type: "object", required: ["taskId"], properties: {
      taskId: { type: "string" },
    } },
  })));
  const grounding = { executionGrounding: "exact-named-task-v1" };
  const exact = { tasks: [{ id: "dsa", title: " dsa ", titleTruncated: false }], hasMore: false, offset: 0 };
  for (const capabilityId of ["tasks.update", "tasks.delete", "tasks.progress.undo"]) {
    const checked = validateWorkflowPlan({ version: 1, constraints: planConstraints, steps: [
      { id: "read", capabilityId: "tasks.search", input: { query: "DSA" }, dependsOn: [] },
      { id: "write", capabilityId, input: { taskId: { $result: { stepId: "read", path: "tasks.0.id" } },
        ...(capabilityId === "tasks.update" ? { tier: "A" } : {}) }, dependsOn: ["read"] },
    ] }, [...planCapabilities, ...extra]);
    assert.equal(checked.valid, true, checked.error);
    for (const result of [
      { ...exact, tasks: [{ id: "wrong", title: "DSA revision" }] },
      { ...exact, tasks: [{ id: "wrong", title: "DSA", virtualHabitOccurrence: true }] },
      { ...exact, tasks: [{ id: "wrong", title: "DSA", titleTruncated: true }] },
      { ...exact, hasMore: true }, { ...exact, hasMore: undefined }, { ...exact, offset: 1 },
      { ...exact, offset: undefined }, { ...exact, tasks: [] },
      { ...exact, tasks: [...exact.tasks, { id: "other", title: "DSA" }] },
    ]) {
      const calls = [];
      const outcome = await executeValidatedWorkflowPlan({ plan: checked.plan, ...grounding, execute: async step => {
        calls.push(step.id); return { ok: true, result };
      } });
      assert.equal(outcome.status, "FAILED", capabilityId);
      assert.deepEqual(calls, ["read"]);
      assert.match(outcome.outcomes.at(-1).result.error, /one exact saved task/);
    }
    const calls = [];
    const outcome = await executeValidatedWorkflowPlan({ plan: checked.plan, ...grounding, execute: async (step, args, evidence) => {
      calls.push(step.id);
      if (step.id === "read") return { ok: true, result: exact };
      assert.equal(args.taskId, "dsa");
      assert.deepEqual(evidence.taskSearchScope, ["dsa"]);
      return { ok: true, result: {} };
    } });
    assert.equal(outcome.status, "COMPLETED", capabilityId);
    assert.deepEqual(calls, ["read", "write"]);
    // Historical legacy single-target workflows keep their descriptive search behavior.
    const legacy = [];
    const legacyOutcome = await executeValidatedWorkflowPlan({ plan: checked.plan, execute: async step => {
      legacy.push(step.id); return { ok: true, result: { ...exact, tasks: [{ id: "legacy", title: "DSA revision" }] } };
    } });
    assert.equal(legacyOutcome.status, "COMPLETED");
    assert.deepEqual(legacy, ["read", "write"]);
  }
});

test("V2 mixed task updates preflight every grounded search before either edit or Focus, including resume", async () => {
  const checked = validateWorkflowPlan({ version: 1, constraints: planConstraints, steps: [
    { id: "first", capabilityId: "tasks.search", input: { query: "DSA" }, dependsOn: [] },
    { id: "second", capabilityId: "tasks.search", input: { query: "OS" }, dependsOn: [] },
    { id: "edit-first", capabilityId: "tasks.update", input: { taskId: { $result: { stepId: "first", path: "tasks.0.id" } }, tier: "A" }, dependsOn: ["first"] },
    { id: "edit-second", capabilityId: "tasks.update", input: { taskId: { $result: { stepId: "second", path: "tasks.0.id" } }, tier: "A" }, dependsOn: ["second"] },
    { id: "focus", capabilityId: "focus.start", input: { minutes: 25, taskSelection: "none" }, dependsOn: ["edit-first", "edit-second"] },
  ] }, planCapabilities);
  assert.equal(checked.valid, true, checked.error);
  const initialResults = { first: { tasks: [{ id: "dsa", title: "DSA" }], hasMore: false, offset: 0 },
    second: { tasks: [{ id: "wrong", title: "OS revision" }], hasMore: false, offset: 0 } };
  const calls = [];
  const outcome = await executeValidatedWorkflowPlan({ plan: checked.plan, executionGrounding: "exact-named-task-v1", execute: async step => {
    calls.push(step.id); return { ok: true, result: initialResults[step.id] };
  } });
  assert.equal(outcome.status, "FAILED");
  assert.deepEqual(calls, ["first", "second"]);
  const resumed = await executeValidatedWorkflowPlan({ plan: checked.plan, executionGrounding: "exact-named-task-v1",
    initialResults: { ...initialResults, "edit-first": { appliedCount: 1 } }, completedStepIds: ["first", "second", "edit-first"],
    execute: async () => { assert.fail("No remaining effect may run against a fuzzy restored search"); } });
  assert.equal(resumed.status, "FAILED");
  assert.equal(resumed.outcomes.at(-1).stepId, "edit-second");
  assert.match(resumed.outcomes.at(-1).result.error, /one exact saved task/);
});

test("ambiguous Fam read references stop before a linked proposal is dispatched", async () => {
  const famCapabilities = registerAssistantCapabilities([
    { name: "get_fam_info", description: "Read Fam memberships", parameters: { type: "object", properties: {
      famName: { type: "string", minLength: 1, maxLength: 80 },
    } } },
    { name: "propose_fam_delete", description: "Preview deleting one Fam", parameters: { type: "object", required: ["famId"], properties: {
      famId: { type: "string", minLength: 1, maxLength: 100 },
    } } },
  ]);
  const candidate = { version: 1, constraints: planConstraints, steps: [
    { id: "fam-read", capabilityId: "fam.memberships.read", input: { famName: "Study Crew" }, dependsOn: [] },
    { id: "fam-delete", capabilityId: "fam.delete.propose", input: { famId: { $result: { stepId: "fam-read", path: "memberships.0.id" } } }, dependsOn: ["fam-read"] },
  ] };
  const checked = validateWorkflowPlan(candidate, famCapabilities, () => true);
  assert.equal(checked.valid, true);
  const dispatched = [];
  const result = await executeValidatedWorkflowPlan({ plan: checked.plan, execute: async step => {
    dispatched.push(step.capabilityId);
    return { ok: true, result: step.capabilityId === "fam.memberships.read"
      ? { found: true, ambiguous: true, memberships: [{ id: "fam-1" }, { id: "fam-2" }] }
      : { approvalId: "should-not-exist" } };
  } });
  assert.equal(result.status, "FAILED");
  assert.deepEqual(dispatched, ["fam.memberships.read"]);
  assert.match(String(result.outcomes.at(-1)?.result?.error), /Ambiguous Fam membership/);
});


test("completed mutations remain committed when continuation is cancelled", async () => {
  const checked = validateWorkflowPlan({ version: 1, constraints: planConstraints, steps: [
    { id: "read", capabilityId: "tasks.search", input: { query: "DSA" }, dependsOn: [] },
    { id: "edit", capabilityId: "tasks.update", input: { taskId: { $result: { stepId: "read", path: "tasks.0.id" } }, tier: "A" }, dependsOn: ["read"] },
    { id: "focus", capabilityId: "focus.start", input: { minutes: 25, taskSelection: "none" }, dependsOn: ["edit"] },
  ] }, planCapabilities);
  const controller = new AbortController(); controller.abort();
  const result = await executeValidatedWorkflowPlan({ plan: checked.plan, signal: controller.signal,
    completedStepIds: ["read", "edit"], initialResults: { read: { tasks: [{ id: "dsa" }] }, edit: { appliedCount: 1 } },
    execute: async () => assert.fail("No cancelled action may dispatch") });
  assert.equal(result.status, "CANCELLED");
  assert.equal(hasCompletedWorkflowEffect(checked.plan, result.outcomes), true);
  assert.equal(hasCompletedWorkflowEffect(checked.plan, [{ stepId: "read", status: "COMPLETED" }]), false);
  assert.equal(hasCompletedWorkflowEffect(checked.plan, [{ stepId: "edit", status: "WAITING_APPROVAL" }]), false);
});
