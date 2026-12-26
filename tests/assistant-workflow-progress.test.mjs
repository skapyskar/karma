import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
registerHooks({resolve(specifier,context,nextResolve){if(specifier.startsWith(".")&&!specifier.endsWith(".ts")&&context.parentURL&&existsSync(fileURLToPath(new URL(`${specifier}.ts`,context.parentURL))))return nextResolve(`${specifier}.ts`,context);return nextResolve(specifier,context);}});
const { reconstructWorkflowProgress } = await import("../src/lib/assistant/workflowProgress.ts");

const fingerprint = "a".repeat(64);
const plan = { steps: [{ id: "search", capabilityId: "tasks.search", dependsOn: [] },
  { id: "edit", capabilityId: "tasks.update", dependsOn: ["search"] },
  { id: "focus", capabilityId: "focus.start", dependsOn: ["edit"] }] };
const row = (id, state = "COMPLETED", receiptId = null) => ({ id: `row-${id}`, capabilityId: plan.steps.find(s => s.id === id).capabilityId, state, receiptId });
const start = (id, overrides = {}) => ({ code: "workflow_step_started", state: "EXECUTING", detailsJson: { stepId: `row-${id}`, planStepId: id, planVersion: 1, planFingerprint: fingerprint, ...overrides } });
const finish = (id, result, overrides = {}) => ({ code: "workflow_step_finished", state: "COMPLETED", detailsJson: { stepId: `row-${id}`, planStepId: id, result, ...overrides } });
const approval = (overrides = {}) => ({ code: "workflow_approval_step_committed", state: "COMPLETED", detailsJson: { planStepId: "edit", receiptId: "approval-1", result: { appliedCount: 1 }, ...overrides } });
const searchResult = { tasks: [{ id: "dsa" }] };
const searchEvents = [start("search"), finish("search", searchResult)];
const restore = (rows, events) => reconstructWorkflowProgress(plan, fingerprint, rows, events, id => id === "tasks.search");

test("journal reconstructs only completed outputs; pending or failed events cannot masquerade as receipts", () => {
  const result = restore([row("search"), row("edit", "WAITING_APPROVAL", "approval-1")], [...searchEvents, start("edit"),
    { ...finish("edit", { appliedCount: 1 }), state: "FAILED" }]);
  assert.equal(result.recoveryBlocker, null);
  assert.deepEqual(result.completedStepIds, ["search"]);
  assert.deepEqual({ ...result.results }, { search: searchResult });
});

test("approval receipt matches the exact journal row including historical events without stepId", () => {
  for (const event of [approval(), approval({ stepId: "row-edit" })]) {
    const result = restore([row("search"), row("edit", "COMPLETED", "approval-1")], [...searchEvents, start("edit"), event]);
    assert.equal(result.recoveryBlocker, null);
    assert.deepEqual(result.completedStepIds, ["search", "edit"]);
    assert.deepEqual(result.results.edit, { appliedCount: 1 });
  }
  for (const event of [approval({ receiptId: "wrong" }), approval({ stepId: "row-other" })]) {
    const result = restore([row("search"), row("edit", "COMPLETED", "approval-1")], [...searchEvents, start("edit"), event]);
    assert.equal(result.recoveryBlocker, "missing-or-duplicate-step-result");
  }
});

test("missing, duplicate or mismatched effect evidence blocks continuation", () => {
  for (const events of [[start("search")], [start("search"), finish("search", searchResult), finish("search", searchResult)],
    [start("search", { planFingerprint: "b".repeat(64) }), finish("search", searchResult)],
    [start("search"), start("search"), finish("search", searchResult)], [start("search"), finish("search", undefined)]]) {
    assert.ok(restore([row("search")], events).recoveryBlocker);
  }
  const orphan = restore([], [start("search")]);
  assert.equal(orphan.recoveryBlocker, "orphan-plan-step-start");
});

test("recovery never accepts a duplicate logical step under a second operation or missing prerequisites", () => {
  const duplicate = restore([row("search"), { ...row("search"), id: "duplicate" }],
    [...searchEvents, start("search", { stepId: "duplicate" }), finish("search", searchResult, { stepId: "duplicate" })]);
  assert.equal(duplicate.recoveryBlocker, "invalid-or-duplicate-plan-binding");
  const incomplete = restore([row("edit", "COMPLETED", "approval-1")], [start("edit"), approval()]);
  assert.equal(incomplete.recoveryBlocker, "incomplete-step-dependency");
});

test("unbound earlier reads are ignored but unbound unresolved work blocks resume", () => {
  const previous = { id: "earlier", capabilityId: "tasks.search", state: "COMPLETED", receiptId: null };
  const event = { code: "workflow_step_started", state: "EXECUTING", detailsJson: { stepId: "earlier" } };
  assert.equal(restore([previous, row("search")], [event, ...searchEvents]).recoveryBlocker, null);
  assert.equal(restore([{ ...previous, state: "RUNNING" }], [event]).recoveryBlocker, "unbound-step");
  assert.equal(restore([{ ...previous, capabilityId: "tasks.create" }], [event]).recoveryBlocker, "unbound-step");
});

test("cyclic or dangling stored graph cannot become resumable even without completed rows", () => {
  for (const dependsOn of [["focus"], ["absent"], ["search"], [3]]) {
    const invalid = {...plan, steps: [{...plan.steps[0], dependsOn}, ...plan.steps.slice(1)]};
    assert.equal(reconstructWorkflowProgress(invalid, fingerprint, [], []).recoveryBlocker, "invalid-plan-dependencies");
  }
});
