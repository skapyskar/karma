import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier.startsWith(".") && !specifier.endsWith(".ts") && context.parentURL) {
    const candidate = fileURLToPath(new URL(`${specifier}.ts`, context.parentURL));
    if (existsSync(candidate)) return nextResolve(`${specifier}.ts`, context);
  }
  return nextResolve(specifier, context);
} });

const { routineCapabilities } = await import("../src/lib/assistant/routinePolicy.ts");
const { executeValidatedWorkflowPlan, validateWorkflowPlan } = await import("../src/lib/assistant/workflowPlan.ts");
const { parseRoutineDeviceAction, validRoutineDeviceReceiptForAction } = await import("../src/lib/assistant/routineDeviceAction.ts");
const { asksToInspectSyncConflicts, syncConflictResolutionIntent } = await import("../src/lib/assistant/syncConflictIntent.ts");

const inspectAction = { actionId: "a7acb00d-babd-4f14-b529-4eed4f750601", operationId: "a".repeat(64), ordinal: 1,
  capabilityId: "sync.outbox.inspect", input: {} };
const resolveAction = { actionId: "a7acb00d-babd-4f14-b529-4eed4f750602", operationId: "b".repeat(64), ordinal: 2,
  capabilityId: "sync.conflict.resolve", input: { clientMutationId: "mut_12345678", resolution: "force_local" } };

test("sync conflict primitives are workflow-only, typed and require inspection evidence", () => {
  assert.equal(routineCapabilities([], {}).some(item => item.id.startsWith("sync.")), false);
  const caps = routineCapabilities([], { includeWorkflowContinuations: true });
  assert.equal(caps.find(item => item.id === "sync.outbox.inspect")?.target, "device");
  assert.equal(caps.find(item => item.id === "sync.conflict.resolve")?.policy, "approval");
  const resolveStep = { id: "resolve", capabilityId: "sync.conflict.resolve", dependsOn: ["inspect"],
    input: { clientMutationId: { $result: { stepId: "inspect", path: "state.conflicts.0.clientMutationId" } }, resolution: "force_local" } };
  const plan = { version: 1, constraints: { maxSteps: 8, validateAllBeforeExecution: true }, steps: [
    { id: "inspect", capabilityId: "sync.outbox.inspect", dependsOn: [], input: {} }, resolveStep,
  ] };
  assert.equal(validateWorkflowPlan(plan, caps).valid, true);
  const discardPlan = { ...plan, steps: [plan.steps[0], { ...resolveStep,
    input: { ...resolveStep.input, resolution: "discard_rejected" } }] };
  assert.equal(validateWorkflowPlan(discardPlan, caps).valid, true,
    "explicit rejected-change discard is a reusable resolution on the same inspected conflict primitive");
  assert.match(validateWorkflowPlan({ ...plan, steps: [plan.steps[0], { ...resolveStep,
    input: { ...resolveStep.input, clientMutationId: "mut_12345678" } }] }, caps).error, /exact mutation ID from a declared inspect/);
  assert.match(validateWorkflowPlan({ ...plan, steps: [plan.steps[0], { ...resolveStep,
    input: { ...resolveStep.input, clientMutationId: { $result: { stepId: "inspect", path: "state.conflicts.8.clientMutationId" } } } }] }, caps).error,
    /declared inspect_sync_conflicts result/);
  const repeated = { ...plan, steps: [plan.steps[0], resolveStep,
    { ...resolveStep, id: "resolve-again", input: { ...resolveStep.input, resolution: "keep_server" } }] };
  assert.match(validateWorkflowPlan(repeated, caps).error, /at most once/);
});

test("approved compound conflict workflows pause for inspection then use only its receipted ID", async () => {
  const caps = routineCapabilities([], { includeWorkflowContinuations: true });
  const candidate = validateWorkflowPlan({ version: 1, constraints: { maxSteps: 8, validateAllBeforeExecution: true }, steps: [
    { id: "inspect", capabilityId: "sync.outbox.inspect", dependsOn: [], input: {} },
    { id: "resolve", capabilityId: "sync.conflict.resolve", dependsOn: ["inspect"], input: {
      clientMutationId: { $result: { stepId: "inspect", path: "state.conflicts.0.clientMutationId" } }, resolution: "force_local",
    } },
  ] }, caps);
  assert.equal(candidate.valid, true);
  const calls = [];
  const first = await executeValidatedWorkflowPlan({ plan: candidate.plan, execute: async (step, args) => {
    calls.push(step.capabilityId);
    assert.equal(step.capabilityId, "sync.outbox.inspect");
    assert.deepEqual(args, {});
    return { ok: true, result: { accepted: true, state: { conflicts: [{ clientMutationId: "mut_12345678" }], hasMore: false } }, pause: "WAITING_DEVICE" };
  } });
  assert.equal(first.status, "WAITING_DEVICE");
  assert.deepEqual(calls, ["sync.outbox.inspect"]);
  const continuation = await executeValidatedWorkflowPlan({ plan: candidate.plan,
    initialResults: { inspect: { accepted: true, state: { conflicts: [{ clientMutationId: "mut_12345678" }], hasMore: false } } },
    completedStepIds: ["inspect"], execute: async (step, args) => {
      calls.push(step.capabilityId);
      assert.equal(step.capabilityId, "sync.conflict.resolve");
      assert.equal(args.clientMutationId, "mut_12345678");
      assert.equal(args.resolution, "force_local");
      return { ok: true, result: { accepted: true, state: { applied: true, mutationId: args.clientMutationId,
        resolution: args.resolution, replacementMutationId: "mut_87654321", syncState: "pending", pendingCount: 1, serverConfirmed: false } } };
    } });
  assert.equal(continuation.status, "COMPLETED");
  assert.deepEqual(calls, ["sync.outbox.inspect", "sync.conflict.resolve"]);
});

test("conflict intent admission recognizes explicit English, Hindi and Hinglish choices", () => {
  assert.equal(asksToInspectSyncConflicts("Show my sync conflicts"), true);
  assert.equal(asksToInspectSyncConflicts("सिंक के टकराव दिखाओ"), true);
  assert.equal(syncConflictResolutionIntent("Keep the server version"), "keep_server");
  assert.equal(syncConflictResolutionIntent("सर्वर का version रखो"), "keep_server");
  assert.equal(syncConflictResolutionIntent("server wala version rakho"), "keep_server");
  assert.equal(syncConflictResolutionIntent("Reapply my local change"), "force_local");
  assert.equal(syncConflictResolutionIntent("मेरा बदलाव फिर से लागू करो"), "force_local");
  assert.equal(syncConflictResolutionIntent("mera local change reapply karo"), "force_local");
  assert.equal(syncConflictResolutionIntent("Discard the rejected local change"), "discard_rejected");
  assert.equal(syncConflictResolutionIntent("rejected change hatao"), "discard_rejected");
  assert.equal(syncConflictResolutionIntent("अस्वीकृत बदलाव हटाओ"), "discard_rejected");
  assert.equal(syncConflictResolutionIntent("resolve my conflicts"), null,
    "the assistant must not choose server versus local without the user's explicit choice");
});

test("conflict device inputs and receipts are exact and bounded", () => {
  const inspect = parseRoutineDeviceAction(inspectAction);
  assert.ok(inspect);
  assert.equal(parseRoutineDeviceAction({ ...inspectAction, input: { anything: true } }), null);
  assert.equal(validRoutineDeviceReceiptForAction(inspect, { actionId: inspect.actionId, ordinal: 1, success: true,
    message: "Found conflicts.", state: { hasMore: false, conflicts: [{ clientMutationId: "mut_12345678", operation: "UPDATE_TASK",
      canKeepServer: true, canReapply: true }] } }), true);
  assert.equal(validRoutineDeviceReceiptForAction(inspect, { actionId: inspect.actionId, ordinal: 1, success: true,
    message: "Found conflicts.", state: { hasMore: false, conflicts: [{ clientMutationId: "mut_12345678", operation: "UPDATE_TASK",
      canKeepServer: true, canReapply: true }], extra: { payload: "untrusted" } } }), false);
  assert.equal(validRoutineDeviceReceiptForAction(inspect, { actionId: inspect.actionId, ordinal: 1, success: true,
    message: "Found conflicts.", state: { hasMore: false, conflicts: Array.from({ length: 9 }, () => ({ clientMutationId: "mut_12345678",
      operation: "UPDATE_TASK", canKeepServer: true, canReapply: true })) } }), false);
  const resolve = parseRoutineDeviceAction(resolveAction);
  assert.ok(resolve);
  assert.equal(parseRoutineDeviceAction({ ...resolveAction, input: { ...resolveAction.input, extra: "ignored" } }), null);
  assert.equal(validRoutineDeviceReceiptForAction(resolve, { actionId: resolve.actionId, ordinal: 2, success: true,
    message: "Reapplied locally.", state: { applied: true, mutationId: "mut_12345678", resolution: "force_local",
      replacementMutationId: "mut_87654321", syncState: "pending", pendingCount: 1, serverConfirmed: false } }), true);
  assert.equal(validRoutineDeviceReceiptForAction(resolve, { actionId: resolve.actionId, ordinal: 2, success: true,
    message: "Reapplied locally.", state: { applied: true, mutationId: "other-id", resolution: "force_local",
      replacementMutationId: "mut_87654321", syncState: "pending", pendingCount: 1, serverConfirmed: false } }), false);
});
