import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createJiti } from "./prisma-jiti.mjs";
import { Pool } from "pg";
import { PrismaPg } from "@prisma/adapter-pg";

const url = new URL(process.env.KARMA_TEST_DATABASE_URL ?? "");
assert.ok(["127.0.0.1", "localhost"].includes(url.hostname) && url.pathname === "/karma_test",
  "Integration test requires the disposable loopback karma_test database.");
const jiti = createJiti(import.meta.url, { alias: {
  "@": fileURLToPath(new URL("../src", import.meta.url)),
  "@/lib/api": fileURLToPath(new URL("./fixtures/routine-auth.ts", import.meta.url)),
} });
const { PrismaClient } = await jiti.import("../prisma/generated/client.ts");
const pool = new Pool({ connectionString: url.href });
const db = new PrismaClient({ adapter: new PrismaPg(pool) });
globalThis.prisma = db;
const user = await db.user.create({ data: { email: `${randomUUID()}@example.invalid` } });
let secondUser;
globalThis.routineTestUser = user;

try {
  const { GET } = await jiti.import("../src/app/api/assistant/workflow/route.ts");
  const status = async requestId => {
    const response = await GET({ nextUrl: new URL(`http://localhost/api/assistant/workflow?requestId=${requestId}`),
      headers: new Headers({ "X-Karma-Account": user.id }) });
    assert.equal(response.status, 200);
    return response.json();
  };
  const stale = new Date(Date.now() - 120_000);
  const lateTaskTitle = `Skar late receipt ${randomUUID().slice(0, 8)}`;
  const requestId = randomUUID();
  const operationId = randomUUID();
  const workflow = await db.assistantWorkflow.create({ data: { userId: user.id, requestId,
    inputFingerprint: "f".repeat(64), status: "EXECUTING", updatedAt: stale } });
  await db.assistantWorkflowStep.create({ data: { workflowId: workflow.id, ordinal: 0, operationId,
    capabilityId: "tasks.create", inputFingerprint: "e".repeat(64), state: "RUNNING", createdAt: stale, updatedAt: stale } });

  const mismatchedAccount = await GET({ nextUrl: new URL(`http://localhost/api/assistant/workflow?requestId=${requestId}`),
    headers: new Headers({ "X-Karma-Account": randomUUID() }) });
  assert.equal(mismatchedAccount.status, 403, "The session account must match the requested account header.");
  secondUser = await db.user.create({ data: { email: `${randomUUID()}@example.invalid` } });
  globalThis.routineTestUser = secondUser;
  try {
    const foreignWorkflow = await GET({ nextUrl: new URL(`http://localhost/api/assistant/workflow?requestId=${requestId}`),
      headers: new Headers({ "X-Karma-Account": secondUser.id }) });
    assert.equal(foreignWorkflow.status, 404, "A different authenticated account cannot inspect this workflow by request ID.");
  } finally {
    globalThis.routineTestUser = user;
  }

  const first = await status(requestId);
  assert.equal(first.status, "OUTCOME_UNKNOWN", "A missing receipt after timeout is uncertainty, not proof of failure.");
  assert.equal(first.steps[0].state, "OUTCOME_UNKNOWN");
  assert.equal(await db.task.count({ where: { userId: user.id, title: lateTaskTitle } }), 0,
    "Status reconciliation itself must not replay or apply the mutation.");

  const duplicateStatus = await status(requestId);
  assert.equal(duplicateStatus.status, "OUTCOME_UNKNOWN", "Repeated status reads must preserve uncertainty.");
  assert.equal(duplicateStatus.steps[0].state, "OUTCOME_UNKNOWN");
  const uncertaintyEvents = await db.assistantWorkflowEvent.count({ where: { workflowId: workflow.id,
    code: "recovered_stalled_workflow_step" } });
  assert.equal(uncertaintyEvents, 1, "Repeated polling must not append duplicate recovery events.");

  // Simulate the durable result of a server mutation that was already in flight when
  // the status poll timed out; the route must discover its receipt without replaying it.
  const lateTask = await db.task.create({ data: { userId: user.id, title: lateTaskTitle,
    type: "BACKLOG", tier: "C", category: "LIFE", plannedDate: new Date() } });
  const receipt = await db.assistantActionLog.create({ data: { userId: user.id, requestId, workflowId: workflow.id,
    operationId, toolName: "create_task", argsJson: { title: lateTaskTitle, type: "BACKLOG", tier: "C" },
    resultJson: { taskId: lateTask.id, title: lateTask.title } } });
  await db.assistantWorkflow.update({ where: { id: workflow.id }, data: { updatedAt: stale } });
  const resolved = await status(requestId);
  assert.equal(resolved.status, "COMMITTED", "A later authoritative receipt must resolve a previously uncertain step.");
  assert.equal(resolved.steps[0].state, "COMPLETED");
  assert.equal(resolved.steps[0].receiptId, receipt.id);
  assert.equal(await db.task.count({ where: { userId: user.id, title: lateTaskTitle } }), 1);

  const cancelRequestId = randomUUID();
  const cancelWorkflow = await db.assistantWorkflow.create({ data: { userId: user.id, requestId: cancelRequestId,
    inputFingerprint: "d".repeat(64), status: "CANCEL_REQUESTED", updatedAt: stale } });
  await db.assistantWorkflowStep.create({ data: { workflowId: cancelWorkflow.id, ordinal: 0,
    operationId: randomUUID(), capabilityId: "tasks.create", inputFingerprint: "c".repeat(64),
    state: "RUNNING", createdAt: stale, updatedAt: stale } });
  const cancelPending = await status(cancelRequestId);
  assert.equal(cancelPending.status, "OUTCOME_UNKNOWN",
    "A stale cancellation request cannot claim an in-flight action was cancelled without a receipt.");
  assert.equal(cancelPending.steps[0].state, "OUTCOME_UNKNOWN");

  const legacyRequestId = randomUUID();
  const legacyWorkflow = await db.assistantWorkflow.create({ data: { userId: user.id, requestId: legacyRequestId,
    inputFingerprint: "b".repeat(64), status: "FAILED", updatedAt: stale } });
  await db.assistantWorkflowStep.create({ data: { workflowId: legacyWorkflow.id, ordinal: 0,
    operationId: randomUUID(), capabilityId: "tasks.create", inputFingerprint: "a".repeat(64), state: "FAILED",
    errorCode: "no_action_receipt_after_timeout", createdAt: stale, updatedAt: stale, completedAt: stale } });
  const legacy = await status(legacyRequestId);
  assert.equal(legacy.status, "OUTCOME_UNKNOWN", "Previously misclassified timeout failures remain recoverable.");
  assert.equal(legacy.steps[0].state, "OUTCOME_UNKNOWN");

  const deviceRequestId = randomUUID();
  const deviceOperationId = randomUUID();
  const claimToken = randomUUID();
  const deviceWorkflow = await db.assistantWorkflow.create({ data: { userId: user.id, requestId: deviceRequestId,
    inputFingerprint: "9".repeat(64), status: "CANCEL_REQUESTED", updatedAt: stale } });
  await db.assistantWorkflowStep.create({ data: { workflowId: deviceWorkflow.id, ordinal: 0,
    operationId: deviceOperationId, capabilityId: "focus.start", inputFingerprint: "8".repeat(64),
    state: "WAITING_DEVICE", errorCode: `device_claim:${claimToken}`, createdAt: stale, updatedAt: stale } });
  const claimedDevice = await status(deviceRequestId);
  assert.equal(claimedDevice.status, "OUTCOME_UNKNOWN", "A claimed native action cannot be reported cancelled before its receipt.");
  assert.equal(claimedDevice.steps[0].state, "WAITING_DEVICE", "Keep the claimed step receivable while its effect is in flight.");
  assert.equal(claimedDevice.steps[0].errorCode, "device_action_in_progress");
  assert.equal(JSON.stringify(claimedDevice).includes(claimToken), false, "Never return the device claim token in status JSON.");

  const deviceReceipt = await db.assistantActionLog.create({ data: { userId: user.id, requestId: deviceRequestId,
    workflowId: deviceWorkflow.id, operationId: deviceOperationId, toolName: "assistant_device_focus.start",
    argsJson: { minutes: 25 }, resultJson: { accepted: true, message: "Focus started." } } });
  await db.assistantWorkflow.update({ where: { id: deviceWorkflow.id }, data: { updatedAt: stale } });
  const confirmedDevice = await status(deviceRequestId);
  assert.equal(confirmedDevice.status, "COMMITTED", "A confirmed native receipt resolves the pending claimed action.");
  assert.equal(confirmedDevice.steps[0].state, "COMPLETED");
  assert.equal(confirmedDevice.steps[0].receiptId, deviceReceipt.id);

  const interruptedPlanRequestId = randomUUID();
  const interruptedPlan = await db.assistantWorkflow.create({ data: { userId: user.id, requestId: interruptedPlanRequestId,
    inputFingerprint: "7".repeat(64), status: "EXECUTING", updatedAt: stale } });
  const planFingerprint = "6".repeat(64);
  const planSteps = [
    { id: "create", capabilityId: "tasks.create", input: { title: "recovery test task" }, dependsOn: [] },
    { id: "focus", capabilityId: "focus.start", input: { taskId: { $result: { stepId: "create", path: "taskId" } }, minutes: 25 }, dependsOn: ["create"] },
  ];
  await db.assistantWorkflowEvent.create({ data: { workflowId: interruptedPlan.id, state: "VALIDATING", code: "workflow_plan_validated",
    detailsJson: { planVersion: 1, fingerprint: planFingerprint, plan: { version: 1, steps: planSteps }, scene: { contextDomains: ["tasks"] } } } });
  const plannedOperationId = randomUUID();
  const completedPlanStep = await db.assistantWorkflowStep.create({ data: { workflowId: interruptedPlan.id, ordinal: 0,
    operationId: plannedOperationId, capabilityId: "tasks.create", inputFingerprint: "5".repeat(64), state: "COMPLETED",
    createdAt: stale, updatedAt: stale, completedAt: stale } });
  await db.assistantWorkflowEvent.create({ data: { workflowId: interruptedPlan.id, state: "EXECUTING", code: "workflow_step_started",
    detailsJson: { stepId: completedPlanStep.id, planStepId: "create" } } });
  await db.assistantWorkflowEvent.create({ data: { workflowId: interruptedPlan.id, state: "COMPLETED", code: "workflow_step_finished",
    detailsJson: { stepId: completedPlanStep.id, planStepId: "create", result: { taskId: "task-reference" } } } });
  await db.assistantActionLog.create({ data: { userId: user.id, requestId: interruptedPlanRequestId, workflowId: interruptedPlan.id,
    operationId: plannedOperationId, toolName: "create_task", argsJson: { title: "recovery test task" }, resultJson: { taskId: "task-reference" } } });
  const interrupted = await status(interruptedPlanRequestId);
  assert.equal(interrupted.status, "PARTIALLY_COMMITTED",
    "A saved plan with an unfinished dependent step cannot be reported as fully committed after a timeout.");
  assert.equal(interrupted.steps.length, 1, "Only the completed step has started; the dependent Focus step remains unexecuted.");
  console.log("Verified workflow status preserves uncertain outcomes, avoids duplicate recovery events, and reconciles a late committed receipt without replay.");
} finally {
  await db.user.delete({ where: { id: user.id } });
  if (secondUser) await db.user.delete({ where: { id: secondUser.id } });
  await db.$disconnect();
  await pool.end();
}
