import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createJiti } from "./prisma-jiti.mjs";
import { Pool } from "pg";
import { PrismaPg } from "@prisma/adapter-pg";

const url = new URL(process.env.KARMA_TEST_DATABASE_URL ?? "");
assert.ok(["127.0.0.1", "localhost"].includes(url.hostname) && ["/karma_test", "/karma_manual"].includes(url.pathname),
  "Routine integration requires a disposable loopback karma_test or karma_manual database.");
const jiti = createJiti(import.meta.url, { alias: {
  "@/lib/api": fileURLToPath(new URL("./fixtures/routine-auth.ts", import.meta.url)),
  "@": fileURLToPath(new URL("../src", import.meta.url)),
} });
const { PrismaClient } = await jiti.import("../prisma/generated/client.ts");
const pool = new Pool({ connectionString: url.href });
const db = new PrismaClient({ adapter: new PrismaPg(pool) });
globalThis.prisma = db;
const user = await db.user.create({ data: { email: `${randomUUID()}@example.invalid` } });
globalThis.routineTestUser = user;
try {
  const { POST } = await jiti.import("../src/app/api/assistant/routines/[routineId]/run/route.ts");
  const { GET: readRoutines, POST: saveRoutine, DELETE: deleteRoutine } = await jiti.import("../src/app/api/assistant/routines/route.ts");
  const { runAssistantTurn } = await jiti.import("../src/lib/assistant/provider.ts");
  const routine = await db.assistantRoutine.create({ data: { userId: user.id, name: "Focus check", normalizedName: "focus check", version: 1,
    stepsJson: [{ capabilityId: "focus.start", input: { minutes: 25, taskSelection: "none" } }] } });
  const deletionCandidate = await db.assistantRoutine.create({ data: { userId: user.id, name: "Remove this routine", normalizedName: "remove this routine", version: 2,
    stepsJson: [{ capabilityId: "focus.start", input: { minutes: 25, taskSelection: "none" } }] } });
  const invokeRoutineGet = (id, account = user.id) => readRoutines(new Request(`http://localhost/api/assistant/routines?id=${encodeURIComponent(id)}`, {
    headers: { "X-Karma-Account": account },
  }));
  const invokeRoutineDelete = (body, account = user.id) => deleteRoutine(new Request("http://localhost/api/assistant/routines", { method: "DELETE",
    headers: { "Content-Type": "application/json", "X-Karma-Account": account }, body: JSON.stringify(body) }));
  assert.equal((await invokeRoutineGet(deletionCandidate.id, "other-account")).status, 403);
  assert.equal((await (await invokeRoutineGet(deletionCandidate.id)).json()).routine.version, 2);
  const deleteBody = { id: deletionCandidate.id, expectedVersion: 2, confirmed: true };
  assert.equal((await invokeRoutineDelete({ ...deleteBody, confirmed: false })).status, 409);
  assert.equal((await invokeRoutineDelete({ ...deleteBody, expectedVersion: 1 })).status, 409);
  assert.deepEqual(await (await invokeRoutineDelete(deleteBody)).json(), { deleted: true });
  assert.equal((await (await invokeRoutineGet(deletionCandidate.id)).json()).routine, null);
  const requestId = randomUUID();
  const body = { confirmed: true, expectedVersion: 1, requestId };
  const invoke = (data, account = user.id) => POST(new Request("http://localhost/api/assistant/routines/test/run", { method: "POST",
    headers: { "Content-Type": "application/json", "X-Karma-Account": account }, body: JSON.stringify(data) }),
  { params: Promise.resolve({ routineId: routine.id }) });
  assert.equal((await invoke(body, "other-account")).status, 403);
  const first = await invoke(body);
  assert.equal(first.status, 202);
  const pending = await first.json();
  assert.equal(pending.status, "WAITING_DEVICE");
  const tokens = [randomUUID(), randomUUID()];
  const attempts = await Promise.all(tokens.map(token => invoke({ ...body, claimAction: { actionId: pending.pendingAction.actionId, token } })));
  assert.deepEqual(attempts.map(response => response.status).sort(), [200, 409]);
  const winner = tokens[attempts.findIndex(response => response.status === 200)];
  const receipt = { actionId: pending.pendingAction.actionId, ordinal: 1, success: true, message: "Focus session started.",
    state: { state: "running", remainingSeconds: 1500, durationSeconds: 1500, taskId: null, taskTitle: null, sessionId: randomUUID() } };
  assert.equal((await invoke({ ...body, claimToken: randomUUID(), deviceReceipt: receipt })).status, 409);
  const { sessionId: omittedSessionId, ...withoutSession } = receipt.state;
  assert.equal(omittedSessionId, receipt.state.sessionId);
  assert.equal((await invoke({ ...body, claimToken: winner, deviceReceipt: { ...receipt, state: withoutSession } })).status, 409,
    "A successful routine Focus receipt must identify the session.");
  const completed = await invoke({ ...body, claimToken: winner, deviceReceipt: receipt });
  assert.equal((await completed.json()).status, "COMPLETED");
  const replay = await invoke({ ...body, claimToken: winner, deviceReceipt: receipt });
  assert.equal((await replay.json()).status, "COMPLETED");
  assert.equal((await invoke({ ...body, claimToken: winner, deviceReceipt: { ...receipt, message: "Different result" } })).status, 409);
  const failedBody = { ...body, requestId: randomUUID() };
  const failedPending = await (await invoke(failedBody)).json();
  const failedToken = randomUUID();
  assert.equal((await invoke({ ...failedBody, claimAction: { actionId: failedPending.pendingAction.actionId, token: failedToken } })).status, 200);
  const failedReceipt = { actionId: failedPending.pendingAction.actionId, ordinal: 1, success: false, message: "Outcome uncertain." };
  const failed = await (await invoke({ ...failedBody, claimToken: failedToken, deviceReceipt: failedReceipt })).json();
  assert.equal(failed.status, "PARTIALLY_COMMITTED");
  const blocked = await invoke({ ...failedBody, resumeRunId: failed.runId, resumeConfirmed: true });
  assert.equal(blocked.status, 409);
  const interruptedBody = { ...body, requestId: randomUUID() };
  const interrupted = await (await invoke(interruptedBody)).json();
  const interruptedWorkflow = await db.assistantWorkflow.findFirstOrThrow({ where: { id: interrupted.workflowId, userId: user.id } });
  await db.assistantWorkflowStep.updateMany({ where: { workflowId: interruptedWorkflow.id }, data: { state: "RUNNING" } });
  await db.assistantRoutineRun.update({ where: { id: interrupted.runId }, data: { status: "RUNNING", updatedAt: new Date(Date.now() - 120_000) } });
  const checks = await Promise.all([invoke(interruptedBody), invoke(interruptedBody)]);
  assert.ok(checks.every(response => [200, 202].includes(response.status)));
  assert.equal((await db.assistantRoutineRun.findUniqueOrThrow({ where: { id: interrupted.runId } })).status, "FAILED");
  assert.equal((await db.assistantWorkflowStep.findFirstOrThrow({ where: { workflowId: interruptedWorkflow.id } })).state, "FAILED");
  const resumed = await (await invoke({ ...interruptedBody, resumeRunId: interrupted.runId, resumeConfirmed: true })).json();
  assert.equal(resumed.runId, interrupted.runId);
  assert.equal(resumed.status, "WAITING_DEVICE");
  const topTask = await db.task.create({ data: { userId: user.id, title: "Important task", tier: "S", type: "DAILY", category: "ACADEMICS", plannedDate: new Date() } });
  await db.task.create({ data: { userId: user.id, title: "Lower priority", tier: "C", type: "DAILY", category: "ACADEMICS", plannedDate: new Date() } });
  await db.task.createMany({ data: Array.from({ length: 501 }, (_, index) => ({ userId: user.id,
    title: `Exhausted ${index}`, tier: "S", type: "DAILY", category: "ACADEMICS", plannedDate: new Date("2020-01-01T00:00:00Z"),
    frequency: 1, completedFrequency: 1 })) });
  const priorityRoutine = await db.assistantRoutine.create({ data: { userId: user.id, name: "Priority focus", normalizedName: "priority focus", version: 1,
    stepsJson: [{ capabilityId: "tasks.priority.resolve", input: {} }, { capabilityId: "focus.start", input: { minutes: 25, taskSelection: "highest_priority" } }] } });
  const priorityResponse = await POST(new Request("http://localhost/api/assistant/routines/test/run", { method: "POST",
    headers: { "Content-Type": "application/json", "X-Karma-Account": user.id }, body: JSON.stringify({ ...body, requestId: randomUUID() }) }),
  { params: Promise.resolve({ routineId: priorityRoutine.id }) });
  const priorityResult = await priorityResponse.json();
  assert.equal(priorityResult.status, "WAITING_DEVICE");
  assert.equal(priorityResult.pendingAction.input.taskId, topTask.id);
  assert.equal(priorityResult.pendingAction.input.taskTitle, topTask.title);
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    const request = JSON.parse(init.body);
    assert.ok(request.tools.some(item => item.function.name === "draft_routine"));
    return new Response(JSON.stringify({ choices: [{ message: { content: null, tool_calls: [
      { id: "routine-draft", type: "function", function: { name: "draft_routine", arguments: JSON.stringify({
        name: "Priority focus and pause", steps: [
          { capabilityId: "tasks.priority.resolve", input: {} },
          { capabilityId: "focus.start", input: { minutes: 25, taskSelection: "highest_priority" } },
          { capabilityId: "audio.music.control", input: { action: "pause" } },
        ],
      }) } },
    ] } }] }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  let providerDraft;
  try {
    providerDraft = await runAssistantTurn(user.id,
      "Create a routine called Priority focus and pause: resolve my highest-priority task, start a 25-minute linked Focus session, then pause music.",
      { screen: "assistant", timeZone: "UTC" }, [], { apiKey: "synthetic-only", model: "synthetic-tool-model" });
  } finally { globalThis.fetch = realFetch; }
  const routineDraft = providerDraft.toolResults.find(item => item.tool === "draft_routine")?.result?.routineDraft;
  assert.ok(routineDraft, "The production provider path can now draft device-capable routines.");
  assert.deepEqual(routineDraft.steps.map(step => step.capabilityId), ["tasks.priority.resolve", "focus.start", "audio.music.control"]);
  const savedRoutineResponse = await saveRoutine(new Request("http://localhost/api/assistant/routines", { method: "POST",
    headers: { "Content-Type": "application/json", "X-Karma-Account": user.id },
    body: JSON.stringify({ name: routineDraft.name, steps: routineDraft.steps, confirmed: true }) }));
  const savedRoutine = await savedRoutineResponse.json();
  assert.equal(savedRoutineResponse.status, 201, JSON.stringify(savedRoutine));
  const linkedFocusPauseRoutine = savedRoutine.routine;
  const linkedBody = { confirmed: true, expectedVersion: 1, requestId: randomUUID() };
  const invokeLinked = data => POST(new Request("http://localhost/api/assistant/routines/test/run", { method: "POST",
    headers: { "Content-Type": "application/json", "X-Karma-Account": user.id }, body: JSON.stringify(data) }),
  { params: Promise.resolve({ routineId: linkedFocusPauseRoutine.id }) });
  let linkedResult = await (await invokeLinked(linkedBody)).json();
  assert.equal(linkedResult.status, "WAITING_DEVICE");
  assert.equal(linkedResult.pendingAction.capabilityId, "focus.start");
  assert.equal(linkedResult.pendingAction.input.taskId, topTask.id);
  assert.equal(linkedResult.pendingAction.input.taskTitle, topTask.title);
  let linkedAction = linkedResult.pendingAction;
  let linkedClaim = randomUUID();
  assert.equal((await invokeLinked({ ...linkedBody, claimAction: { actionId: linkedAction.actionId, token: linkedClaim } })).status, 200);
  linkedResult = await (await invokeLinked({ ...linkedBody, claimToken: linkedClaim,
    deviceReceipt: { actionId: linkedAction.actionId, ordinal: linkedAction.ordinal, success: true, message: "Focus session started.",
      state: { state: "running", remainingSeconds: 1500, durationSeconds: 1500, taskId: topTask.id, taskTitle: topTask.title, sessionId: randomUUID() } } })).json();
  assert.equal(linkedResult.status, "WAITING_DEVICE");
  linkedAction = linkedResult.pendingAction;
  assert.equal(linkedAction.capabilityId, "audio.music.control");
  assert.equal(linkedAction.input.action, "pause");
  linkedClaim = randomUUID();
  assert.equal((await invokeLinked({ ...linkedBody, claimAction: { actionId: linkedAction.actionId, token: linkedClaim } })).status, 200);
  linkedResult = await (await invokeLinked({ ...linkedBody, claimToken: linkedClaim,
    deviceReceipt: { actionId: linkedAction.actionId, ordinal: linkedAction.ordinal, success: true, message: "Music paused.",
      state: { playing: false, asset: "/audio/music/study.mp3", currentTime: 0, duration: 180, volume: 65 } } })).json();
  assert.equal(linkedResult.status, "COMPLETED");
  assert.deepEqual(linkedResult.results.map(item => item.capabilityId), ["tasks.priority.resolve", "focus.start", "audio.music.control"]);
  const linkedRun = await db.assistantRoutineRun.findUniqueOrThrow({ where: { id: linkedResult.runId } });
  assert.equal(linkedRun.status, "COMPLETED");
  assert.deepEqual(linkedRun.resultsJson.map(item => item.capabilityId), ["tasks.priority.resolve", "focus.start", "audio.music.control"]);
  const linkedWorkflow = await db.assistantWorkflow.findUniqueOrThrow({ where: { userId_requestId: {
    userId: user.id, requestId: `routine-${linkedFocusPauseRoutine.id.slice(0, 16)}-${linkedBody.requestId}`,
  } } });
  const routinePlanEvent = await db.assistantWorkflowEvent.findFirstOrThrow({ where: { workflowId: linkedWorkflow.id,
    code: "workflow_plan_validated" }, orderBy: { createdAt: "desc" } });
  const routinePlan = routinePlanEvent.detailsJson;
  assert.equal(routinePlan.scene.source, "saved_routine");
  assert.equal(routinePlan.scene.routineId, linkedFocusPauseRoutine.id);
  assert.equal(routinePlan.scene.routineRunId, linkedRun.id);
  assert.equal(routinePlan.scene.requestId, linkedBody.requestId);
  const linkedSteps = await db.assistantWorkflowStep.findMany({ where: { workflowId: linkedWorkflow.id }, orderBy: { ordinal: "asc" } });
  assert.deepEqual(linkedSteps.map(step => step.state), ["COMPLETED", "COMPLETED", "COMPLETED"]);
  const linkedStarts = await db.assistantWorkflowEvent.findMany({ where: { workflowId: linkedWorkflow.id, code: "workflow_step_started" },
    orderBy: { createdAt: "asc" }, select: { detailsJson: true } });
  assert.deepEqual(linkedStarts.map(event => event.detailsJson.planStepId), ["step-1", "step-2", "step-3"]);
  assert.equal(await db.assistantActionLog.count({ where: { userId: user.id, workflowId: linkedWorkflow.id } }), 3,
    "The resolver and both simulated device effects have durable action receipts.");
  const fullRoutine = await db.assistantRoutine.create({ data: { userId: user.id, name: "Study with break", normalizedName: "study with break", version: 1,
    stepsJson: [
      { capabilityId: "focus.start", input: { minutes: 25, taskSelection: "none" } },
      { capabilityId: "audio.music.control", input: { action: "play" } },
      { capabilityId: "focus.break-reminder", input: {} },
    ] } });
  const fullBody = { confirmed: true, expectedVersion: 1, requestId: randomUUID() };
  const invokeFull = data => POST(new Request("http://localhost/api/assistant/routines/test/run", { method: "POST",
    headers: { "Content-Type": "application/json", "X-Karma-Account": user.id }, body: JSON.stringify(data) }),
  { params: Promise.resolve({ routineId: fullRoutine.id }) });
  let pendingStep = await (await invokeFull(fullBody)).json();
  assert.equal(pendingStep.pendingAction.capabilityId, "focus.start");
  for (const [expectedCapability, expectedMessage] of [
    ["focus.start", "Focus session started."],
    ["audio.music.control", "Playing Study mix."],
    ["focus.break-reminder", "Break cue scheduled for the end of Focus."],
  ]) {
    assert.equal(pendingStep.pendingAction.capabilityId, expectedCapability);
    const action = pendingStep.pendingAction;
    const claimToken = randomUUID();
    assert.equal((await invokeFull({ ...fullBody, claimAction: { actionId: action.actionId, token: claimToken } })).status, 200);
    const receipt = { actionId: action.actionId, ordinal: action.ordinal, success: true, message: expectedMessage,
      state: expectedCapability === "focus.start"
        ? { state: "running", remainingSeconds: 1500, durationSeconds: 1500, taskId: null, taskTitle: null, sessionId: randomUUID() }
        : expectedCapability === "audio.music.control" ? { playing: true, asset: "/audio/music/study.mp3", currentTime: 0, duration: 180, volume: 65 }
          : undefined };
    const response = await invokeFull({ ...fullBody, claimToken, deviceReceipt: receipt });
    pendingStep = await response.json();
    if (expectedCapability !== "focus.break-reminder") assert.equal(pendingStep.status, "WAITING_DEVICE");
  }
  assert.equal(pendingStep.status, "COMPLETED");
  assert.deepEqual(pendingStep.results.map(item => item.capabilityId), ["focus.start", "audio.music.control", "focus.break-reminder"]);
  console.log("Verified routine endpoint claim contention, device receipt and replay");
} finally {
  await db.user.delete({ where: { id: user.id } });
  await db.$disconnect();
  await pool.end();
}
