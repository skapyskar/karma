import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";

registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier.startsWith(".") && !specifier.endsWith(".ts") && context.parentURL) {
    const candidate = fileURLToPath(new URL(`${specifier}.ts`, context.parentURL));
    if (existsSync(candidate)) return nextResolve(`${specifier}.ts`, context);
  }
  return nextResolve(specifier, context);
} });

const { routineCapabilities } = await import("../src/lib/assistant/routinePolicy.ts");
const { registerAssistantCapabilities } = await import("../src/lib/assistant/capabilityRegistry.ts");
const { executeValidatedWorkflowPlan, validateWorkflowPlan } = await import("../src/lib/assistant/workflowPlan.ts");
const { parseRoutineDeviceAction, validRoutineDeviceReceiptForAction } = await import("../src/lib/assistant/routineDeviceAction.ts");
const { forgetFocusCompletion, forgetFocusWait, pendingFocusWaits, readFocusCompletion, rememberFocusCompletion, rememberFocusWait } =
  await import("../src/lib/assistant/focusWorkflowWait.ts");
const { resumePendingFocusWorkflows, runAssistantWorkflowWithDeviceActions } = await import("../src/lib/assistant/routineDeviceClient.ts");

class MemoryStorage {
  values = new Map();
  get length() { return this.values.size; }
  key(index) { return [...this.values.keys()][index] ?? null; }
  getItem(key) { return this.values.get(key) ?? null; }
  setItem(key, value) { this.values.set(key, String(value)); }
  removeItem(key) { this.values.delete(key); }
}

const sessionId = "1a6ec9ed-9d7b-4e14-ae8b-c38eb8966c57";
const waitAction = { actionId: "a7acb00d-babd-4f14-b529-4eed4f750601", operationId: "a".repeat(64), ordinal: 2,
  capabilityId: "focus.wait_for_completion", input: { sessionId } };

test("Focus wait is only offered to provider workflows and binds to the exact start result", () => {
  assert.equal(routineCapabilities([]).some(item => item.id === "focus.wait_for_completion"), false);
  const capabilities = routineCapabilities([], { includeWorkflowContinuations: true });
  const checked = validateWorkflowPlan({ version: 1, constraints: { maxSteps: 8, validateAllBeforeExecution: true }, steps: [
    { id: "focus", capabilityId: "focus.start", input: { minutes: 25, taskSelection: "none" }, dependsOn: [] },
    { id: "wait", capabilityId: "focus.wait_for_completion", input: { sessionId: { $result: { stepId: "focus", path: "state.sessionId" } } }, dependsOn: ["focus"] },
  ] }, capabilities);
  assert.equal(checked.valid, true, checked.valid ? undefined : checked.error);
  const detached = validateWorkflowPlan({ version: 1, constraints: { maxSteps: 8, validateAllBeforeExecution: true }, steps: [
    { id: "wait", capabilityId: "focus.wait_for_completion", input: { sessionId: { $result: { stepId: "focus", path: "state.sessionId" } } }, dependsOn: [] },
  ] }, capabilities);
  assert.equal(detached.valid, false);
});

test("Focus wait rejects literal IDs, undeclared dependencies and wrong result sources before execution", () => {
  const searchCapabilities = registerAssistantCapabilities([{
    name: "search_tasks", description: "Search saved tasks", parameters: {
      type: "object", properties: { query: { type: "string" } },
    },
  }]);
  const capabilities = [...searchCapabilities, ...routineCapabilities(searchCapabilities, { includeWorkflowContinuations: true })
    .filter(capability => capability.target === "device")];
  const focus = { id: "focus", capabilityId: "focus.start", input: { minutes: 25, taskSelection: "none" }, dependsOn: [] };
  const find = { id: "find", capabilityId: "tasks.search", input: { query: "Gym" }, dependsOn: [] };
  const wait = { id: "wait", capabilityId: "focus.wait_for_completion", input: { sessionId: { $result: {
    stepId: "focus", path: "state.sessionId",
  } } }, dependsOn: ["focus"] };
  const validate = steps => validateWorkflowPlan({ version: 1, constraints: { maxSteps: 8, validateAllBeforeExecution: true }, steps }, capabilities);
  assert.equal(validate([focus, wait]).valid, true);
  for (const invalid of [
    [focus, { ...wait, input: { sessionId } }],
    [focus, { ...wait, input: { sessionId: "$result.focus.state.sessionId" } }],
    [focus, { ...wait, dependsOn: [] }],
    [{ ...wait, dependsOn: ["missing"], input: { sessionId: { $result: { stepId: "missing", path: "state.sessionId" } } } }],
    [find, { ...wait, dependsOn: ["find"], input: { sessionId: { $result: { stepId: "find", path: "tasks.0.id" } } } }],
    [focus, { ...wait, input: { sessionId: { $result: { stepId: "focus", path: "state.taskId" } } } }],
  ]) assert.equal(validate(invalid).valid, false);
});

test("wait receipts require the same completed Focus session and a past completion time", () => {
  assert.ok(parseRoutineDeviceAction(waitAction));
  const receipt = { actionId: waitAction.actionId, ordinal: 2, success: true, message: "Focus ended.",
    state: { state: "complete", sessionId, endedAt: Date.now() - 1 } };
  assert.equal(validRoutineDeviceReceiptForAction(waitAction, receipt), true);
  assert.equal(validRoutineDeviceReceiptForAction(waitAction, { ...receipt, state: { ...receipt.state, sessionId: randomUUID() } }), false);
  assert.equal(validRoutineDeviceReceiptForAction(waitAction, { ...receipt, state: { ...receipt.state, endedAt: Date.now() + 60_000 } }), false);
  assert.equal(parseRoutineDeviceAction({ ...waitAction, input: { sessionId, taskId: "unreviewed" } }), null);
});

test("pending wait and completion records are account isolated, exact, and idempotent", () => {
  const storage = new MemoryStorage();
  assert.equal(rememberFocusWait(storage, "account-a", "request-1234", waitAction), true);
  assert.equal(rememberFocusWait(storage, "account-a", "request-1234", waitAction), true);
  assert.equal(pendingFocusWaits(storage, "account-a").length, 1);
  assert.equal(pendingFocusWaits(storage, "account-b").length, 0);
  assert.equal(rememberFocusWait(storage, "account-a", "request-1234", { ...waitAction, input: { sessionId: randomUUID() } }), false);
  const evidence = { sessionId, endedAt: Date.now() - 1 };
  assert.equal(rememberFocusCompletion(storage, "account-b", evidence), true);
  assert.equal(readFocusCompletion(storage, "account-a", sessionId), null);
  assert.deepEqual(readFocusCompletion(storage, "account-b", sessionId), evidence);
  forgetFocusWait(storage, "account-a", "request-1234", waitAction.actionId);
  forgetFocusCompletion(storage, "account-b", sessionId);
  assert.equal(pendingFocusWaits(storage, "account-a").length, 0);
  assert.equal(readFocusCompletion(storage, "account-b", sessionId), null);
});

test("timer completion resumes the saved device step once and leaves the server receipt authoritative", async t => {
  const previous = { localStorage: globalThis.localStorage, navigator: globalThis.navigator, window: globalThis.window, fetch: globalThis.fetch };
  const storage = new MemoryStorage();
  let calls = [];
  const eventLog = [];
  globalThis.localStorage = storage;
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { locks: { request: async (_name, run) => run() } } });
  globalThis.window = { dispatchEvent: event => { eventLog.push(event); return true; } };
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body);
    return new Response(JSON.stringify(calls.length === 1 ? { status: "CLAIMED" } : { status: "COMMITTED", receiptId: "receipt-1" }), { status: 200 });
  };
  t.after(() => {
    globalThis.localStorage = previous.localStorage;
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: previous.navigator });
    globalThis.window = previous.window;
    globalThis.fetch = previous.fetch;
  });

  const waiting = await runAssistantWorkflowWithDeviceActions("account-a", "request-1234", waitAction);
  assert.deepEqual(waiting, { status: "WAITING_DEVICE", waitingFor: "FOCUS_COMPLETION", sessionId });
  assert.equal(calls.length, 0, "start acknowledgement must not execute the finish continuation");
  const evidence = { sessionId, endedAt: Date.now() - 1 };
  const results = await resumePendingFocusWorkflows("account-a", evidence);
  assert.deepEqual(results, [{ requestId: "request-1234", status: "COMMITTED" }]);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].claimAction.actionId, waitAction.actionId);
  assert.equal(calls[1].deviceReceipt.state.sessionId, sessionId);
  assert.equal(pendingFocusWaits(storage, "account-a").length, 0);
  assert.equal(readFocusCompletion(storage, "account-a", sessionId), null);
  assert.equal(eventLog.length, 1);
  assert.equal(eventLog[0].type, "karma:assistant-focus-workflow-resumed");
});

test("a mismatched timer event does not claim or execute a waiting workflow", async t => {
  const previous = { localStorage: globalThis.localStorage, navigator: globalThis.navigator, window: globalThis.window, fetch: globalThis.fetch };
  const storage = new MemoryStorage();
  let calls = 0;
  globalThis.localStorage = storage;
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { locks: { request: async (_name, run) => run() } } });
  globalThis.window = { dispatchEvent: () => true };
  globalThis.fetch = async () => { calls++; throw new Error("must not request server claim"); };
  t.after(() => {
    globalThis.localStorage = previous.localStorage;
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: previous.navigator });
    globalThis.window = previous.window;
    globalThis.fetch = previous.fetch;
  });
  const result = await runAssistantWorkflowWithDeviceActions("account-a", "request-1234", waitAction,
    { sessionId: randomUUID(), endedAt: Date.now() - 1 });
  assert.equal(result.waitingFor, "FOCUS_COMPLETION");
  assert.equal(calls, 0);
});

test("a dependent task completion stays blocked until the exact Focus wait receipt", async () => {
  const taskCapabilities = registerAssistantCapabilities([
    { name: "search_tasks", description: "Search tasks", parameters: { type: "object", properties: {
      query: { type: "string" }, list: { type: "string", enum: ["all"] }, status: { type: "string", enum: ["open"] },
      limit: { type: "integer", minimum: 1, maximum: 20 }, offset: { type: "integer", minimum: 0, maximum: 1000 },
    } }, outputSchema: { type: "object", properties: {
      tasks: { type: "array", items: { type: "object", properties: { id: { type: "string" }, title: { type: "string" },
        isCompleted: { type: "boolean" }, titleTruncated: { type: "boolean" }, virtualHabitOccurrence: { type: "boolean" } } } },
      hasMore: { type: "boolean" }, offset: { type: "integer" },
    } } },
    { name: "complete_task", description: "Complete one task", parameters: { type: "object", required: ["taskId"], properties: {
      taskId: { type: "string", minLength: 1, maxLength: 100 },
    } } },
  ]);
  const capabilities = [...taskCapabilities, ...routineCapabilities(taskCapabilities, { includeWorkflowContinuations: true })];
  const checked = validateWorkflowPlan({ version: 1, constraints: { maxSteps: 8, validateAllBeforeExecution: true }, steps: [
    { id: "priority", capabilityId: "tasks.priority.resolve", input: {}, dependsOn: [] },
    { id: "focus", capabilityId: "focus.start", input: { minutes: 25, taskSelection: "highest_priority",
      taskId: { $result: { stepId: "priority", path: "task.id" } },
      taskTitle: { $result: { stepId: "priority", path: "task.title" } } }, dependsOn: ["priority"] },
    { id: "wait", capabilityId: "focus.wait_for_completion", input: {
      sessionId: { $result: { stepId: "focus", path: "state.sessionId" } } }, dependsOn: ["focus"] },
    { id: "complete", capabilityId: "tasks.complete", input: {
      taskId: { $result: { stepId: "priority", path: "task.id" } } }, dependsOn: ["priority", "wait"] },
  ] }, capabilities);
  assert.equal(checked.valid, true, checked.valid ? undefined : checked.error);

  const initialResults = {
    priority: { task: { id: "task-1", title: "DSA", isCompleted: false, isSkipped: false }, resolution: "highest_priority_unfinished" },
    focus: { accepted: true, state: { sessionId } },
  };
  const beforeFinish = await executeValidatedWorkflowPlan({
    plan: checked.plan, completedStepIds: ["priority", "focus"], initialResults,
    execute: async step => ({ ok: true, result: { accepted: true, state: { state: "running", sessionId } },
      ...(step.id === "wait" ? { pause: "WAITING_DEVICE" } : {}) }),
  });
  assert.equal(beforeFinish.status, "WAITING_DEVICE");
  assert.deepEqual(beforeFinish.outcomes.map(item => item.stepId), ["priority", "focus", "wait"]);

  const afterFinish = await executeValidatedWorkflowPlan({
    plan: checked.plan, completedStepIds: ["priority", "focus", "wait"],
    initialResults: { ...initialResults, wait: { accepted: true, state: { state: "complete", sessionId, endedAt: Date.now() - 1 } } },
    execute: async step => ({ ok: true, result: step.id === "complete" ? { completed: true, taskId: "task-1" } : {} }),
  });
  assert.equal(afterFinish.status, "COMPLETED", JSON.stringify(afterFinish.outcomes));
  assert.deepEqual(afterFinish.outcomes.map(item => item.stepId), ["priority", "focus", "wait", "complete"]);
});
