import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createJiti } from "./prisma-jiti.mjs";
import { Pool } from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import { createSkarDeviceProviderServer, SKAR_DEVICE_PLAN, SKAR_DEVICE_REQUEST } from "./fixtures/skar-device-provider.mjs";

const url = new URL(process.env.KARMA_TEST_DATABASE_URL ?? "");
assert.ok(["127.0.0.1", "localhost"].includes(url.hostname) && ["/karma_test", "/karma_manual"].includes(url.pathname),
  "Integration test requires a disposable loopback karma_test or karma_manual database.");
const jiti = createJiti(import.meta.url, { alias: {
  "@": fileURLToPath(new URL("../src", import.meta.url)),
  "@/lib/api": fileURLToPath(new URL("./fixtures/routine-auth.ts", import.meta.url)),
} });
const { PrismaClient } = await jiti.import("../prisma/generated/client.ts");
const pool = new Pool({ connectionString: url.href });
const db = new PrismaClient({ adapter: new PrismaPg(pool) });
globalThis.prisma = db;
const user = await db.user.create({ data: { email: `${randomUUID()}@example.invalid` } });
globalThis.routineTestUser = user;
try {
  const { ASSISTANT_CAPABILITIES, executeAssistantTool } = await jiti.import("../src/lib/assistant/tools.ts");
  const { createTaskForUser } = await jiti.import("../src/lib/services/taskService.ts");
  const { routineCapabilities } = await jiti.import("../src/lib/assistant/routinePolicy.ts");
  const { executeValidatedWorkflowPlan, validateWorkflowPlan } = await jiti.import("../src/lib/assistant/workflowPlan.ts");
  const devices = routineCapabilities(ASSISTANT_CAPABILITIES, { includeWorkflowContinuations: true }).filter(item => item.target === "device");
  const capabilities = [...ASSISTANT_CAPABILITIES, ...devices];
  const constraints = { maxSteps: 8, validateAllBeforeExecution: true };
  const deviceReceipts = [];
  const run = async (name, steps) => {
    const checked = validateWorkflowPlan({ version: 1, constraints, steps }, capabilities,
      capability => capability.requiredPermissions.length === 0);
    assert.equal(checked.valid, true, checked.valid ? undefined : checked.error);
    const requestId = randomUUID();
    return executeValidatedWorkflowPlan({ plan: checked.plan, execute: async (step, args) => {
      if (step.capability.target === "device") {
        const receipt = { plan: name, stepId: step.id, capabilityId: step.capabilityId, args, accepted: true };
        deviceReceipts.push(receipt);
        return { ok: true, result: { accepted: true, sessionId: `sim-${step.id}`, action: args.action } };
      }
      const result = await executeAssistantTool(user.id, step.capability.tool.name, args,
        { screen: "assistant", activeDate: new Date().toISOString(), timeZone: "UTC", contextDomains: ["tasks"] },
        undefined, `${requestId}_${step.id}`, requestId);
      return { ok: result.ok, result: result.result, outcomeUnknown: Boolean(result.result?.outcomeUnknown) };
    } });
  };

  const firstName = `skar-plan-focus-${randomUUID().slice(0, 8)}`;
  const first = await run("create-search-focus", [
    { id: "create", capabilityId: "tasks.create", input: { title: firstName, type: "DAILY", tier: "B" }, dependsOn: [] },
    { id: "find", capabilityId: "tasks.search", input: { query: firstName, list: "all", status: "open" }, dependsOn: ["create"] },
    { id: "focus", capabilityId: "focus.start", input: { minutes: 25, taskSelection: "none",
      taskId: { $result: { stepId: "find", path: "tasks.0.id" } }, taskTitle: { $result: { stepId: "find", path: "tasks.0.title" } } }, dependsOn: ["find"] },
  ]);
  assert.equal(first.status, "COMPLETED");
  const firstTask = await db.task.findFirstOrThrow({ where: { userId: user.id, title: firstName } });
  const firstDevice = deviceReceipts.find(item => item.plan === "create-search-focus");
  assert.equal(firstDevice.args.taskId, firstTask.id);
  assert.equal(firstDevice.args.taskTitle, firstName);

  const sourceTitle = `skar-plan-source-${randomUUID().slice(0, 8)}`;
  await createTaskForUser(user.id, { title: sourceTitle, type: "BACKLOG", tier: "C", category: "LIFE" });
  const second = await run("search-copy-music", [
    { id: "find", capabilityId: "tasks.search", input: { query: sourceTitle, list: "all", status: "open" }, dependsOn: [] },
    { id: "copy", capabilityId: "tasks.create", input: { title: { $result: { stepId: "find", path: "tasks.0.title" } },
      type: "BACKLOG", tier: "C" }, dependsOn: ["find"] },
    { id: "music", capabilityId: "audio.music.control", input: { channel: "music", action: "play" }, dependsOn: ["copy"] },
  ]);
  assert.equal(second.status, "COMPLETED");
  assert.equal(await db.task.count({ where: { userId: user.id, title: sourceTitle } }), 2,
    "The real task service persisted the result-dependent copy.");
  assert.ok(deviceReceipts.some(item => item.plan === "search-copy-music" && item.capabilityId === "audio.music.control"));
  assert.deepEqual(first.outcomes.map(item => item.status), ["COMPLETED", "COMPLETED", "COMPLETED"]);
  assert.deepEqual(second.outcomes.map(item => item.status), ["COMPLETED", "COMPLETED", "COMPLETED"]);

  const { runAssistantTurn } = await jiti.import("../src/lib/assistant/provider.ts");
  const { beginAssistantWorkflow, transitionAssistantWorkflow, requestAssistantWorkflowCancellation,
    classifyAssistantWorkflowOutcome } = await jiti.import("../src/lib/assistant/workflow.ts");
  const { approveChanges, invalidatePendingApproval } = await jiti.import("../src/lib/assistant/approval.ts");
  const { resumeApprovedAssistantWorkflow } = await jiti.import("../src/lib/assistant/workflowResume.ts");
  const { workflowPlanFingerprint, validateWorkflowPlan: validateSavedPlan } = await jiti.import("../src/lib/assistant/workflowPlan.ts");
  const { POST: postDeviceReceipt } = await jiti.import("../src/app/api/assistant/workflow/device/route.ts");
  // Stage 10C1: logical identity cannot be replayed by changing the transport operation ID.
  const { beginAssistantWorkflowStep, finishAssistantWorkflowStep, saveAssistantWorkflowPlan, getSavedAssistantWorkflowPlan } =
    await jiti.import("../src/lib/assistant/workflow.ts");
  const identityRequestId = randomUUID();
  const identityWorkflow = await beginAssistantWorkflow({ userId: user.id, requestId: identityRequestId,
    message: "Search for the workflow fixture", history: [], scene: { screen: "assistant" } });
  await transitionAssistantWorkflow(user.id, identityWorkflow.workflow.id, "EXECUTING", "integration_identity_started");
  const identityPlan = { version: 1, constraints, steps: [{ id: "lookup", capabilityId: "tasks.search", input: { query: "fixture" }, dependsOn: [] }] };
  const identityFingerprint = workflowPlanFingerprint(identityPlan);
  await saveAssistantWorkflowPlan({ userId: user.id, workflowId: identityWorkflow.workflow.id, planVersion: 1,
    fingerprint: identityFingerprint, plan: identityPlan, scene: { contextDomains: ["tasks"] } });
  const identityBinding = { userId: user.id, workflowId: identityWorkflow.workflow.id, capabilityId: "tasks.search",
    arguments: { query: "fixture" }, planVersion: 1, planFingerprint: identityFingerprint, planStepId: "lookup" };
  await assert.rejects(beginAssistantWorkflowStep({ ...identityBinding, operationId: randomUUID(), planFingerprint: "b".repeat(64) }), /not bound/);
  const competing = await Promise.allSettled([randomUUID(), randomUUID()].map(operationId => beginAssistantWorkflowStep({ ...identityBinding, operationId })));
  assert.equal(competing.filter(item => item.status === "fulfilled").length, 1, "Only one logical step may start across competing operation IDs");
  const claimedIdentityStep = competing.find(item => item.status === "fulfilled").value;
  assert.equal(await finishAssistantWorkflowStep({ userId: user.id, workflowId: identityWorkflow.workflow.id,
    stepId: claimedIdentityStep.id, state: "COMPLETED", planStepId: "lookup", result: { tasks: [] } }), true);
  const restoredIdentity = await getSavedAssistantWorkflowPlan(user.id, identityWorkflow.workflow.id);
  assert.equal(restoredIdentity.recoveryBlocker, null);
  assert.deepEqual(restoredIdentity.completedStepIds, ["lookup"]);
  assert.deepEqual(restoredIdentity.results.lookup, { tasks: [] });
  await assert.rejects(beginAssistantWorkflowStep({ ...identityBinding, operationId: randomUUID() }), /already started/);
  assert.equal(await db.assistantWorkflowStep.count({ where: { workflowId: identityWorkflow.workflow.id } }), 1);
  // R15: V2 target-grounding policy must survive persisted plan recovery.
  // An exact named task may disappear after planning; a unique fuzzy result is
  // not authority to mutate a different task when the approved plan resumes.
  const groundedTargetName = `r15-grounding-${randomUUID().slice(0, 8)}`;
  const fuzzyTarget = await createTaskForUser(user.id, {
    title: groundedTargetName + " notes", type: "BACKLOG", tier: "C",
  });
  const groundedRequestId = randomUUID();
  const groundedScene = { screen: "assistant", timeZone: "UTC", contextDomains: ["tasks", "focus"] };
  const groundedTurn = await beginAssistantWorkflow({ userId: user.id, requestId: groundedRequestId,
    message: "Change priority to tier A for the exact task " + groundedTargetName + " and start a 25-minute standalone Focus timer", history: [], scene: groundedScene });
  const groundedWorkflowId = groundedTurn.workflow.id;
  assert.equal(await transitionAssistantWorkflow(user.id, groundedWorkflowId, "EXECUTING", "r15_grounded_lookup_started"), true);
  const groundedPlan = { version: 1, constraints, objective: "Change priority of only the named task; start standalone Focus", userConstraints: [],
    steps: [
      { id: "focus", capabilityId: "focus.start", input: { minutes: 25, taskSelection: "none" }, dependsOn: [] },
      { id: "lookup", capabilityId: "tasks.search", input: { query: groundedTargetName, list: "all", status: "open" }, dependsOn: [] },
      { id: "update", capabilityId: "tasks.update", input: { taskId: { $result: { stepId: "lookup", path: "tasks.0.id" } }, tier: "A" }, dependsOn: ["lookup"] },
    ] };
  const groundedFingerprint = workflowPlanFingerprint(groundedPlan);
  const groundedBinding = { userId: user.id, workflowId: groundedWorkflowId, planVersion: 1,
    fingerprint: groundedFingerprint, plan: groundedPlan, scene: groundedScene, executionGrounding: "exact-named-task-v1" };
  await saveAssistantWorkflowPlan(groundedBinding);
  await saveAssistantWorkflowPlan(groundedBinding);
  const restoredGroundedMode = await getSavedAssistantWorkflowPlan(user.id, groundedWorkflowId);
  assert.equal(restoredGroundedMode.executionGrounding, "exact-named-task-v1");
  assert.deepEqual(restoredGroundedMode.scene.contextDomains, ["tasks", "focus"]);
  // The trusted grounding mode must not be silently downgraded by a stale retry.
  await assert.rejects(saveAssistantWorkflowPlan({ ...groundedBinding, executionGrounding: undefined }));
  const groundedLookupArgs = groundedPlan.steps.find(step => step.id === "lookup").input;
  const groundedLookupOperationId = randomUUID();
  const lookupStep = await beginAssistantWorkflowStep({ userId: user.id, workflowId: groundedWorkflowId,
    operationId: groundedLookupOperationId, capabilityId: "tasks.search", arguments: groundedLookupArgs,
    planVersion: 1, planFingerprint: groundedFingerprint, planStepId: "lookup" });
  const lookupReceipt = await executeAssistantTool(user.id, "search_tasks", groundedLookupArgs, groundedScene,
    undefined, groundedLookupOperationId, groundedRequestId, groundedWorkflowId);
  assert.equal(lookupReceipt.ok, true);
  assert.deepEqual(lookupReceipt.result.tasks.map(task => task.id), [fuzzyTarget.id],
    "Fixture must exercise one fuzzy but non-exact candidate.");
  assert.equal(await finishAssistantWorkflowStep({ userId: user.id, workflowId: groundedWorkflowId,
    stepId: lookupStep.id, state: "COMPLETED", planStepId: "lookup", result: lookupReceipt.result }), true);
  const recoveredGrounded = await getSavedAssistantWorkflowPlan(user.id, groundedWorkflowId);
  assert.equal(recoveredGrounded.executionGrounding, "exact-named-task-v1");
  assert.deepEqual(recoveredGrounded.completedStepIds, ["lookup"]);
  // Simulate an authorized recovery boundary without creating or approving an
  // unrelated mutation: the next step still must enforce exact target grounding.
  assert.equal(await transitionAssistantWorkflow(user.id, groundedWorkflowId, "AWAITING_APPROVAL", "r15_fixture_review_boundary"), true);
  assert.equal(await transitionAssistantWorkflow(user.id, groundedWorkflowId, "AUTHORIZED", "r15_fixture_authorized"), true);
  const groundedContinuation = await resumeApprovedAssistantWorkflow(user.id, groundedWorkflowId);
  assert.equal(groundedContinuation.resumed, true, JSON.stringify(groundedContinuation));
  assert.notEqual(groundedContinuation.status, "COMMITTED");
  assert.equal((await db.task.findUniqueOrThrow({ where: { id: fuzzyTarget.id } })).tier, "C");
  assert.equal(await db.assistantWorkflowStep.count({ where: { workflowId: groundedWorkflowId, capabilityId: "tasks.update" } }), 0,
    "The wrong-target mutation must not be admitted to the durable journal.");
  assert.equal(await db.assistantWorkflowStep.count({ where: { workflowId: groundedWorkflowId, capabilityId: "focus.start" } }), 0,
    "Mixed-graph recovery preflight must block even an otherwise ready device effect before a bad named-task update.");
  assert.equal((await resumeApprovedAssistantWorkflow(user.id, groundedWorkflowId)).resumed, false);
  const validBatchTitle = `skar-provider-batch-${randomUUID().slice(0, 8)}`;
  const realFetch = globalThis.fetch;
  let fetchIndex = 0;
  globalThis.fetch = async (_url, init) => {
    fetchIndex++;
    const body = JSON.parse(init.body);
    assert.equal(body.stream, false);
    const completion = fetchIndex === 1 ? { choices: [{ message: { content: null, tool_calls: [
      { id: "create-1", type: "function", function: { name: "create_task", arguments: JSON.stringify({ title: validBatchTitle, type: "DAILY", tier: "B" }) } },
      { id: "search-1", type: "function", function: { name: "search_tasks", arguments: JSON.stringify({ query: validBatchTitle, list: "all", status: "open" }) } },
    ] } }] } : { choices: [{ message: { content: "Created the task and confirmed it is in your task list." } }] };
    return new Response(JSON.stringify(completion), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  try {
    const response = await runAssistantTurn(user.id, "Create this task and confirm it appears: " + validBatchTitle,
      { screen: "overview", timeZone: "UTC", activeDate: new Date().toISOString() }, [],
      { apiKey: "synthetic-only", model: "synthetic-tool-model" }, undefined, randomUUID());
    assert.equal(response.issue, undefined);
    assert.deepEqual(response.toolResults.filter(item => item.tool !== "get_scene").map(item => item.tool), ["create_task", "search_tasks"]);
    assert.equal(await db.task.count({ where: { userId: user.id, title: validBatchTitle } }), 1,
      "Production provider dispatch persisted its direct task action through the shared plan executor.");
    const persistedBatchTask = await db.task.findFirstOrThrow({ where: { userId: user.id, title: validBatchTitle } });
    const confirmationSearch = response.toolResults.find(item => item.tool === "search_tasks");
    assert.ok(confirmationSearch?.ok && confirmationSearch.result.tasks.some(item => item.id === persistedBatchTask.id),
      "The post-create search must observe the newly persisted task, not a pre-create snapshot.");
  } finally { globalThis.fetch = realFetch; }

  // Two entity lookups in one typed plan must keep their separate provenance,
  // even when the second lookup was the most recent search before approval.
  const firstTitle = `stage10c-first-${randomUUID().slice(0, 8)}`;
  const secondTitle = `stage10c-second-${randomUUID().slice(0, 8)}`;
  const renamedTitle = `stage10c-renamed-${randomUUID().slice(0, 8)}`;
  const firstEntity = await createTaskForUser(user.id, { title: firstTitle, type: "BACKLOG", tier: "C" });
  const secondEntity = await createTaskForUser(user.id, { title: secondTitle, type: "BACKLOG", tier: "C" });
  const twoEntityMessage = `Rename the task called ${firstTitle} to ${renamedTitle} and change the priority of the task called ${secondTitle} to tier A.`;
  const twoEntityPlan = { version: 1, objective: twoEntityMessage, userConstraints: ["Only change the two named tasks"], constraints, steps: [
    { id: "find-first", capabilityId: "tasks.search", input: { query: firstTitle, list: "all", status: "open" }, dependsOn: [] },
    { id: "find-second", capabilityId: "tasks.search", input: { query: secondTitle, list: "all", status: "open" }, dependsOn: [] },
    { id: "rename-first", capabilityId: "tasks.update", input: { taskId: { $result: { stepId: "find-first", path: "tasks.0.id" } }, title: renamedTitle }, dependsOn: ["find-first", "find-second"] },
    { id: "priority-second", capabilityId: "tasks.update", input: { taskId: { $result: { stepId: "find-second", path: "tasks.0.id" } }, tier: "A" }, dependsOn: ["find-second", "rename-first"] },
  ] };
  globalThis.fetch = async () => Response.json({ choices: [{ message: { content: null, tool_calls: [
    { id: "two-entity-plan", type: "function", function: { name: "execute_workflow_plan", arguments: JSON.stringify(twoEntityPlan) } },
  ] } }] });
  try {
    const requestId = randomUUID();
    const scene = { screen: "assistant", timeZone: "UTC", contextDomains: ["tasks"] };
    const workflow = await beginAssistantWorkflow({ userId: user.id, requestId, message: twoEntityMessage, history: [], scene });
    await transitionAssistantWorkflow(user.id, workflow.workflow.id, "EXECUTING", "integration_two_entity_started");
    const response = await runAssistantTurn(user.id, twoEntityMessage, scene, [],
      { apiKey: "synthetic-only", model: "synthetic-tool-model" }, undefined, requestId, [], workflow.workflow.id);
    assert.equal(response.issue, undefined, JSON.stringify(response));
    const firstApproval = response.toolResults.find(item => item.tool === "update_task" && item.result?.requiresConfirmation);
    assert.ok(firstApproval, "The first lookup remains valid after the second lookup");
    assert.equal((await db.task.findUniqueOrThrow({ where: { id: firstEntity.id } })).title, firstTitle);
    assert.equal((await db.task.findUniqueOrThrow({ where: { id: secondEntity.id } })).tier, "C");
    assert.equal(await transitionAssistantWorkflow(user.id, workflow.workflow.id, "AWAITING_APPROVAL", "integration_two_entity_review"), true);
    await approveChanges(user.id, firstApproval.result.approvalId);
    const continuation = await resumeApprovedAssistantWorkflow(user.id, workflow.workflow.id);
    assert.equal(continuation.status, "AWAITING_APPROVAL", JSON.stringify(continuation));
    assert.equal((await db.task.findUniqueOrThrow({ where: { id: firstEntity.id } })).title, renamedTitle);
    assert.equal((await db.task.findUniqueOrThrow({ where: { id: secondEntity.id } })).tier, "C");
    const nextApproval = continuation.outcomes.find(outcome => outcome.stepId === "priority-second");
    assert.equal(nextApproval.status, "WAITING_APPROVAL");
    await approveChanges(user.id, nextApproval.result.approvalId);
    assert.equal((await db.task.findUniqueOrThrow({ where: { id: secondEntity.id } })).tier, "A");
    assert.equal((await db.task.findUniqueOrThrow({ where: { id: firstEntity.id } })).tier, "C");
    assert.equal((await db.assistantWorkflow.findUniqueOrThrow({ where: { id: workflow.workflow.id } })).status, "COMMITTED");
    const completed = await getSavedAssistantWorkflowPlan(user.id, workflow.workflow.id);
    assert.equal(completed.recoveryBlocker, null);
    assert.equal(completed.completedStepIds.length, 4);
  } finally { globalThis.fetch = realFetch; }

  const duplicateHabitTitle = `skar-duplicate-habit-${randomUUID().slice(0, 8)}`;
  globalThis.fetch = async () => Response.json({ choices: [{ message: { content: null, tool_calls: [
    { id: "weekly-copy", type: "function", function: { name: "create_task", arguments: JSON.stringify({ title: duplicateHabitTitle, type: "WEEKLY", repeatDays: "0,1,2,3,4,5,6" }) } },
    { id: "daily-copy", type: "function", function: { name: "create_task", arguments: JSON.stringify({ title: ` ${duplicateHabitTitle.toUpperCase()} `, type: "DAILY" }) } },
  ] } }] });
  try {
    const duplicateResponse = await runAssistantTurn(user.id, `Create a daily habit named ${duplicateHabitTitle} across all seven days.`,
      { screen: "assistant", timeZone: "UTC", activeDate: new Date().toISOString(), contextDomains: ["tasks"] }, [],
      { apiKey: "synthetic-only", model: "synthetic-tool-model" }, undefined, randomUUID());
    assert.equal(duplicateResponse.issue, "invalid-action-plan");
    assert.equal(await db.task.count({ where: { userId: user.id, title: { equals: duplicateHabitTitle, mode: "insensitive" } } }), 0,
      "Whole-batch validation must stop duplicate/conflicting task creates before either writes.");
  } finally { globalThis.fetch = realFetch; }

  const oldHabitTitle = `skar-old-tea-${randomUUID().slice(0, 7)}`;
  const newHabitTitle = `skar-new-tea-${randomUUID().slice(0, 7)}`;
  const oldHabit = await createTaskForUser(user.id, { title: oldHabitTitle, type: "WEEKLY", repeatDays: "0,1,2,3,4,5,6", tier: "C" });
  const requestId = randomUUID();
  const turn = await db.assistantWorkflow.create({ data: { userId: user.id, requestId,
    inputFingerprint: "synthetic-workflow-input", status: "EXECUTING" } });
  await db.assistantWorkflowEvent.create({ data: { workflowId: turn.id, state: "EXECUTING", code: "provider_turn_started" } });
  const previousFetch = globalThis.fetch;
  const calls = [
    { id: "search-old", type: "function", function: { name: "search_tasks", arguments: JSON.stringify({ query: oldHabitTitle, list: "habits", status: "open" }) } },
    { id: "create-new", type: "function", function: { name: "create_task", arguments: JSON.stringify({ title: newHabitTitle, type: "WEEKLY", repeatDays: "0,1,2,3,4,5,6", tier: "A",
      plannedStartTime: "2026-12-21T19:00:00+05:30", plannedEndTime: "2026-12-21T20:00:00+05:30" }) } },
    { id: "delete-old", type: "function", function: { name: "delete_task", arguments: JSON.stringify({ taskId: oldHabit.id }) } },
  ];
  globalThis.fetch = async () => Response.json({ choices: [{ message: { content: null, tool_calls: calls } }] });
  try {
    const { runAssistantTurn } = await jiti.import("../src/lib/assistant/provider.ts");
    const { approveChanges } = await jiti.import("../src/lib/assistant/approval.ts");
    const { resumeApprovedAssistantWorkflow } = await jiti.import("../src/lib/assistant/workflowResume.ts");
    const { transitionAssistantWorkflow } = await jiti.import("../src/lib/assistant/workflow.ts");
    const response = await runAssistantTurn(user.id, `Delete the existing habit ${oldHabitTitle}; create one new daily habit named ${newHabitTitle} across every day from 7pm to 8pm Asia/Kolkata, tier A, no venue.`,
      { screen: "assistant", timeZone: "Asia/Kolkata", activeDate: new Date().toISOString() }, [],
      { apiKey: "synthetic-only", model: "synthetic-tool-model" }, undefined, requestId, [], turn.id);
    assert.equal(response.issue, undefined);
    assert.match(response.reply, /ready to review/i);
    assert.equal(await transitionAssistantWorkflow(user.id, turn.id, "AWAITING_APPROVAL", "test_approval_pending"), true);
    assert.equal(await db.task.count({ where: { userId: user.id, title: newHabitTitle } }), 0,
      "The create must remain unexecuted while the delete awaits approval.");
    const proposal = await db.assistantActionLog.findFirstOrThrow({ where: { userId: user.id, workflowId: turn.id, toolName: "pending_approval" } });
    const stepStatesBefore = await db.assistantWorkflowStep.findMany({ where: { workflowId: turn.id }, orderBy: { ordinal: "asc" }, select: { capabilityId: true, state: true } });
    assert.deepEqual(stepStatesBefore.map(step => step.state), ["COMPLETED", "WAITING_APPROVAL"]);
    await approveChanges(user.id, proposal.id);
    const continuation = await resumeApprovedAssistantWorkflow(user.id, turn.id);
    assert.equal(continuation.resumed, true, JSON.stringify(continuation));
    assert.equal(await db.task.count({ where: { userId: user.id, id: oldHabit.id } }), 0);
    const replacement = await db.task.findFirstOrThrow({ where: { userId: user.id, title: newHabitTitle } });
    assert.equal(replacement.type, "WEEKLY");
    assert.equal(replacement.repeatDays, "0,1,2,3,4,5,6");
    assert.equal(replacement.tier, "A");
    assert.equal(replacement.venue, null);
    assert.equal(replacement.plannedStartTime.toISOString(), "2026-12-21T13:30:00.000Z");
    assert.equal(replacement.plannedEndTime.toISOString(), "2026-12-21T14:30:00.000Z");
  } finally { globalThis.fetch = previousFetch; }

  const topPriority = await createTaskForUser(user.id, { title: `skar-oneoff-top-${randomUUID().slice(0, 6)}`, type: "BACKLOG", tier: "S" });
  await createTaskForUser(user.id, { title: `skar-oneoff-lower-${randomUUID().slice(0, 6)}`, type: "BACKLOG", tier: "C" });
  const oneOffRequestId = randomUUID();
  const oneOffMessage = SKAR_DEVICE_REQUEST;
  const fixture = createSkarDeviceProviderServer();
  await new Promise((resolve, reject) => { fixture.server.once("error", reject); fixture.server.listen(0, "127.0.0.1", resolve); });
  const fixtureAddress = fixture.server.address();
  assert.ok(fixtureAddress && typeof fixtureAddress === "object");
  const priorProviderEnv = { AI_PROVIDER: process.env.AI_PROVIDER, AI_API_KEY: process.env.AI_API_KEY,
    AI_MODEL: process.env.AI_MODEL, SKAR_PROVIDER_ENDPOINT: process.env.SKAR_PROVIDER_ENDPOINT };
  process.env.AI_PROVIDER = "openai";
  process.env.AI_API_KEY = "synthetic-fixture-only";
  process.env.AI_MODEL = "skar-device-fixture";
  process.env.SKAR_PROVIDER_ENDPOINT = `http://127.0.0.1:${fixtureAddress.port}/v1/chat/completions`;
  globalThis.fetch = realFetch;
  try {
    const workflow = await beginAssistantWorkflow({ userId: user.id, requestId: oneOffRequestId,
      message: oneOffMessage, history: [], scene: { screen: "assistant", timeZone: "UTC", contextDomains: ["tasks"] } });
    await transitionAssistantWorkflow(user.id, workflow.workflow.id, "EXECUTING", "integration_oneoff_started");
    const response = await runAssistantTurn(user.id, oneOffMessage,
      { screen: "assistant", timeZone: "UTC", contextDomains: ["tasks"] }, [],
      undefined, undefined, oneOffRequestId, [], workflow.workflow.id);
    assert.equal(response.issue, "device-action-pending", JSON.stringify({ reply: response.reply, toolResults: response.toolResults }));
    assert.deepEqual(fixture.trace.proposedPlan, SKAR_DEVICE_PLAN, "The request-specific fixture emitted the exact reviewed plan before any device execution.");
    assert.deepEqual(fixture.trace.proposedPlan.steps.map(step => step.capabilityId), ["tasks.priority.resolve", "focus.start", "audio.music.control"]);
    assert.equal(fixture.trace.proposedPlan.steps.some(step => step.capabilityId === "tasks.update" || step.capabilityId === "tasks.delete"), false,
      "The fixture cannot propose an unrelated mutation for this Focus/music request.");
    assert.deepEqual(response.toolResults.filter(item => item.tool !== "get_scene").map(item => item.tool), ["resolve_priority_task", "start_focus_session"]);
    const savedPlanEvent = await db.assistantWorkflowEvent.findFirstOrThrow({ where: { workflowId: workflow.workflow.id,
      code: "workflow_plan_validated" }, orderBy: { createdAt: "desc" } });
    const savedDetails = savedPlanEvent.detailsJson;
    const savedValidation = validateSavedPlan(savedDetails.plan, [...ASSISTANT_CAPABILITIES, ...routineCapabilities(ASSISTANT_CAPABILITIES).filter(item => item.target === "device" || item.id === "tasks.priority.resolve")]);
    assert.equal(savedValidation.valid, true, savedValidation.valid ? undefined : savedValidation.error);
    assert.equal(workflowPlanFingerprint(savedValidation.plan), savedDetails.fingerprint, JSON.stringify({ stored: savedDetails.fingerprint,
      calculated: workflowPlanFingerprint(savedValidation.plan), scene: savedDetails.scene }));
    const pending = response.toolResults.find(item => item.tool === "start_focus_session")?.result?.pendingDeviceAction;
    assert.equal(pending.input.taskId, topPriority.id, "The linked Focus action uses the actual top-tier task ID.");
    assert.equal(pending.input.taskTitle, topPriority.title);
    const outcome = classifyAssistantWorkflowOutcome(response);
    assert.equal(outcome.state, "WAITING_DEVICE");
    await transitionAssistantWorkflow(user.id, workflow.workflow.id, outcome.state, "integration_oneoff_waiting_device");
    const invokeDevice = (body, account = user.id) => postDeviceReceipt(new Request("http://localhost/api/assistant/workflow/device", {
      method: "POST", headers: { "Content-Type": "application/json", "X-Karma-Account": account }, body: JSON.stringify(body),
    }));
    assert.equal((await invokeDevice({ requestId: oneOffRequestId, claimAction: { actionId: pending.actionId, token: randomUUID() } }, "other-user")).status, 403);
    const focusSessionId = randomUUID();
    let action = pending;
    let status = "WAITING_DEVICE";
    const seen = [];
    while (status === "WAITING_DEVICE" && seen.length < 2) {
      const token = randomUUID();
      const claimResponse = await invokeDevice({ requestId: oneOffRequestId, claimAction: { actionId: action.actionId, token } });
      assert.equal(claimResponse.status, 200, JSON.stringify(await claimResponse.clone().json()));
      const claim = await claimResponse.json();
      assert.equal(claim.status, "CLAIMED");
      if (seen.length === 0) {
        const duplicateClaim = await invokeDevice({ requestId: oneOffRequestId,
          claimAction: { actionId: action.actionId, token: randomUUID() } });
        assert.equal(duplicateClaim.status, 409, "A second device claim cannot take over an in-flight action.");
      }
      const receipt = { actionId: action.actionId, ordinal: action.ordinal, success: true,
        message: action.capabilityId === "focus.start" ? "Focus session started." : "Paused the music.",
        state: action.capabilityId === "focus.start"
          ? { state: "running", remainingSeconds: 1500, durationSeconds: 1500, taskId: topPriority.id, taskTitle: topPriority.title,
            sessionId: focusSessionId }
          : { playing: false, asset: "synthetic-current-track", volume: 65 } };
      if (action.capabilityId === "focus.start") {
        const { sessionId: omittedSessionId, ...withoutSession } = receipt.state;
        assert.equal(omittedSessionId, focusSessionId);
        const incomplete = await invokeDevice({ requestId: oneOffRequestId,
          deviceReceipt: { ...receipt, state: withoutSession }, claimToken: token });
        assert.equal(incomplete.status, 409, "A successful Focus start requires a session-bound receipt.");
      }
      const receiptResponse = await invokeDevice({ requestId: oneOffRequestId, deviceReceipt: receipt, claimToken: token });
      assert.equal(receiptResponse.status, 200);
      const result = await receiptResponse.json();
      if (seen.length === 0) {
        const reorderedState = Object.fromEntries(Object.entries(receipt.state).reverse());
        const replay = await invokeDevice({ requestId: oneOffRequestId,
          deviceReceipt: { ...receipt, state: reorderedState }, claimToken: token });
        assert.equal(replay.status, 200, JSON.stringify(await replay.clone().json()));
        assert.equal((await replay.json()).duplicate, true, "An exact device receipt retry is acknowledged without replaying its effect.");
        const altered = await invokeDevice({ requestId: oneOffRequestId,
          deviceReceipt: { ...receipt, message: "A different outcome." }, claimToken: token });
        assert.equal(altered.status, 409, "A conflicting receipt cannot replace the recorded outcome.");
        const alteredState = await invokeDevice({ requestId: oneOffRequestId,
          deviceReceipt: { ...receipt, state: { ...receipt.state, playing: true, taskId: "other-task" } }, claimToken: token });
        assert.equal(alteredState.status, 409, "An exact retry must also match the actual device state snapshot.");
        const alteredSession = await invokeDevice({ requestId: oneOffRequestId,
          deviceReceipt: { ...receipt, state: { ...receipt.state, sessionId: randomUUID() } }, claimToken: token });
        assert.equal(alteredSession.status, 409, "A different Focus session cannot replace the recorded receipt.");
      }
      status = result.status;
      seen.push(action.capabilityId);
      action = result.pendingAction;
    }
    assert.equal(status, "COMMITTED");
    assert.deepEqual(seen, ["focus.start", "audio.music.control"]);
    const deviceWorkflow = await db.assistantWorkflow.findUniqueOrThrow({ where: { id: workflow.workflow.id } });
    assert.equal(deviceWorkflow.status, "COMMITTED");
    const completedSteps = await db.assistantWorkflowStep.findMany({ where: { workflowId: workflow.workflow.id },
      orderBy: { ordinal: "asc" }, select: { capabilityId: true, state: true, receiptId: true } });
    assert.deepEqual(completedSteps.map(step => [step.capabilityId, step.state]), [
      ["tasks.priority.resolve", "COMPLETED"], ["focus.start", "COMPLETED"], ["audio.music.control", "COMPLETED"],
    ]);
    assert.ok(completedSteps.slice(1).every(step => step.receiptId), "Both device steps have durable receipts.");
    const persistedReceipts = await db.assistantActionLog.findMany({ where: { userId: user.id, workflowId: workflow.workflow.id,
      toolName: { startsWith: "assistant_device_" } }, orderBy: { createdAt: "asc" }, select: { resultJson: true } });
    assert.equal(persistedReceipts.length, 2);
    assert.deepEqual(persistedReceipts.map(item => item.resultJson.state), [
      { state: "running", remainingSeconds: 1500, durationSeconds: 1500, taskId: topPriority.id, taskTitle: topPriority.title, sessionId: focusSessionId },
      { playing: false, asset: "synthetic-current-track", volume: 65 },
    ], "The workflow stores each handler state snapshot in its receipt.");
    assert.equal(await db.assistantActionLog.count({ where: { userId: user.id, workflowId: workflow.workflow.id, toolName: { startsWith: "assistant_device_" } } }), 2);

    const preparePendingDeviceWorkflow = async requestId => {
      const pendingWorkflow = await beginAssistantWorkflow({ userId: user.id, requestId,
        message: oneOffMessage, history: [], scene: { screen: "assistant", timeZone: "UTC", contextDomains: ["tasks"] } });
      await transitionAssistantWorkflow(user.id, pendingWorkflow.workflow.id, "EXECUTING", "integration_cancel_device_started");
      const pendingResponse = await runAssistantTurn(user.id, oneOffMessage,
        { screen: "assistant", timeZone: "UTC", contextDomains: ["tasks"] }, [],
        undefined, undefined, requestId, [], pendingWorkflow.workflow.id);
      assert.equal(pendingResponse.issue, "device-action-pending");
      await transitionAssistantWorkflow(user.id, pendingWorkflow.workflow.id, "WAITING_DEVICE", "integration_cancel_device_waiting");
      return { workflowId: pendingWorkflow.workflow.id,
        action: pendingResponse.toolResults.find(item => item.tool === "start_focus_session")?.result?.pendingDeviceAction };
    };

    const unclaimedRequestId = randomUUID();
    const unclaimed = await preparePendingDeviceWorkflow(unclaimedRequestId);
    const unclaimedCancel = await requestAssistantWorkflowCancellation(user.id, unclaimedRequestId);
    assert.equal(unclaimedCancel.status, "CANCELLED", "An unclaimed device effect can be cancelled without starting it.");
    const cancelledDeviceStep = await db.assistantWorkflowStep.findFirstOrThrow({ where: { workflowId: unclaimed.workflowId,
      capabilityId: "focus.start" } });
    assert.equal(cancelledDeviceStep.state, "CANCELLED");
    const refusedClaim = await invokeDevice({ requestId: unclaimedRequestId,
      claimAction: { actionId: unclaimed.action.actionId, token: randomUUID() } });
    assert.equal(refusedClaim.status, 409, "A cancelled, unclaimed effect cannot be claimed afterward.");

    const claimedRequestId = randomUUID();
    const claimed = await preparePendingDeviceWorkflow(claimedRequestId);
    const claimedToken = randomUUID();
    const claimedResponse = await invokeDevice({ requestId: claimedRequestId,
      claimAction: { actionId: claimed.action.actionId, token: claimedToken } });
    assert.equal(claimedResponse.status, 200);
    assert.equal((await requestAssistantWorkflowCancellation(user.id, claimedRequestId)).status, "CANCEL_REQUESTED",
      "A claimed device effect has an uncertain in-flight outcome and cannot be reported cancelled yet.");
    const appliedFocusReceipt = await invokeDevice({ requestId: claimedRequestId, claimToken: claimedToken,
      deviceReceipt: { actionId: claimed.action.actionId, ordinal: claimed.action.ordinal, success: true,
        message: "Focus session started.", state: { state: "running", remainingSeconds: 1500, durationSeconds: 1500,
          taskId: topPriority.id, taskTitle: topPriority.title, sessionId: randomUUID() } } });
    assert.equal(appliedFocusReceipt.status, 200);
    const appliedFocusResult = await appliedFocusReceipt.json();
    assert.equal(appliedFocusResult.status, "PARTIALLY_COMMITTED",
      "A confirmed in-flight effect remains recorded while the unstarted rest of the plan is not resumed.");
    assert.equal(appliedFocusResult.continuation.resumed, false);
    assert.equal(await db.assistantWorkflowStep.count({ where: { workflowId: claimed.workflowId,
      capabilityId: "audio.music.control" } }), 0, "Cancellation prevents creation/execution of the next device step.");
    const claimedAfterCancel = await db.assistantWorkflow.findUniqueOrThrow({ where: { id: claimed.workflowId } });
    assert.equal(claimedAfterCancel.status, "PARTIALLY_COMMITTED");
    const confirmedFocus = await db.assistantWorkflowStep.findFirstOrThrow({ where: { workflowId: claimed.workflowId,
      capabilityId: "focus.start" } });
    assert.equal(confirmedFocus.state, "COMPLETED");
    assert.ok(confirmedFocus.receiptId, "The actual completed effect keeps its durable receipt after cancellation.");
  } finally {
    globalThis.fetch = realFetch;
    fixture.server.close();
    for (const [key, value] of Object.entries(priorProviderEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }

  const targetTitle = "Tea Time";
  const targetTask = await createTaskForUser(user.id, { title: targetTitle, type: "WEEKLY", repeatDays: "0,1,2,3,4,5,6",
    tier: "C", category: "LIFE", venue: null, plannedStartTime: new Date("2026-12-21T13:30:00.000Z"),
    plannedEndTime: new Date("2026-12-21T14:30:00.000Z") });
  let providerTurns = 0;
  globalThis.fetch = async (_url, init) => {
    providerTurns++;
    const body = JSON.parse(init.body);
    const planner = body.tools.find(tool => tool.function.name === "execute_workflow_plan");
    assert.ok(planner, "The provider receives the bounded typed-plan contract.");
    const exposedTools = new Set(body.tools.map(tool => tool.function.name));
    assert.ok(exposedTools.has("search_tasks") && exposedTools.has("update_task") && exposedTools.has("create_task"),
      "Natural task updates expose exact search, approval-gated update, and dependent create tools.");
    assert.match(body.messages[0].content, /do not claim that task creation, tier or schedule edits, completion, reopening, or deletion are unsupported/i);
    if (providerTurns === 1) return new Response(JSON.stringify({ choices: [{ message: { content:
      "I don't have a tool to modify an existing task's tier. I can only create new tasks." } }] }),
    { status: 200, headers: { "Content-Type": "application/json" } });
    assert.match(body.messages[0].content, /previous text-only response incorrectly claimed a task action was unavailable/i,
      "A false capability refusal gets only one bounded reconsideration with the original scoped tools.");
    const plan = { version: 1, objective: "Change Tea Time to tier A and create its backlog follow-up",
      userConstraints: ["Resolve the existing habit first", "Preserve its schedule and recurrence", "Do not update before approval"],
      constraints, steps: [
        { id: "resolve", capabilityId: "tasks.search", input: { query: targetTitle, list: "habits", status: "open" }, dependsOn: [] },
        { id: "priority", capabilityId: "tasks.update", input: { taskId: { $result: { stepId: "resolve", path: "tasks.0.id" } }, tier: "A" }, dependsOn: ["resolve"] },
        { id: "followup", capabilityId: "tasks.create", input: { title: `follow-up for ${targetTitle}`, type: "BACKLOG" }, dependsOn: ["priority"] },
      ] };
    return new Response(JSON.stringify({ choices: [{ message: { content: null, tool_calls: [
      { id: "typed-plan-1", type: "function", function: { name: "execute_workflow_plan", arguments: JSON.stringify(plan) } },
    ] } }] }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  try {
    const requestId = randomUUID();
    const message = `Change my ${targetTitle} habit to tier A, then add a backlog follow-up task called follow-up for ${targetTitle}.`;
    const workflow = await beginAssistantWorkflow({ userId: user.id, requestId,
      message, history: [],
      scene: { screen: "overview", timeZone: "UTC", contextDomains: ["tasks"] } });
    assert.equal(workflow.created, true);
    assert.equal(await transitionAssistantWorkflow(user.id, workflow.workflow.id, "EXECUTING", "integration_provider_started"), true);
    const response = await runAssistantTurn(user.id, message,
      { screen: "overview", timeZone: "UTC", contextDomains: ["tasks"] }, [],
      { apiKey: "synthetic-only", model: "synthetic-tool-model" }, undefined, requestId, [], workflow.workflow.id);
    assert.equal(providerTurns, 2, "The false text-only refusal is reconsidered once, then execution uses the original task request.");
    assert.equal(response.issue, undefined);
    assert.match(response.reply, /ready to review/i);
    assert.deepEqual(response.toolResults.filter(item => item.tool !== "get_scene").map(item => item.tool), ["search_tasks", "update_task"]);
    const unchanged = await db.task.findUniqueOrThrow({ where: { id: targetTask.id } });
    assert.equal(unchanged.tier, "C", "The retry creates an approval proposal; it does not apply the tier change directly.");
    const proposal = response.toolResults.find(item => item.tool === "update_task" && item.ok && item.result?.requiresConfirmation);
    assert.ok(proposal, "The resolved update remains an explicit approval preview.");
    const planEvent = await db.assistantWorkflowEvent.findFirstOrThrow({ where: { workflowId: workflow.workflow.id,
      code: "workflow_step_started" }, orderBy: { createdAt: "desc" } });
    assert.equal(planEvent.detailsJson.planVersion, 1);
    assert.match(planEvent.detailsJson.planFingerprint, /^[a-f0-9]{64}$/);
    assert.equal(planEvent.detailsJson.planStepId, "priority");
    assert.equal(await db.task.count({ where: { userId: user.id, title: { startsWith: `follow-up for ${targetTitle}` } } }), 0,
      "The dependent action remains pending until the user approves the update.");
    const outcome = classifyAssistantWorkflowOutcome(response);
    assert.equal(outcome.state, "AWAITING_APPROVAL");
    assert.equal(await transitionAssistantWorkflow(user.id, workflow.workflow.id, outcome.state, "integration_preview"), true);
    assert.equal((await approveChanges(user.id, proposal.result.approvalId)).appliedCount, 1);
    const approved = await db.task.findUniqueOrThrow({ where: { id: targetTask.id } });
    assert.equal(approved.tier, "A", "Approval applied the proposed priority to the search-resolved habit.");
    assert.equal(approved.repeatDays, "0,1,2,3,4,5,6");
    assert.equal(approved.type, "WEEKLY");
    assert.equal(approved.venue, null);
    assert.equal(approved.plannedStartTime.toISOString(), "2026-12-21T13:30:00.000Z");
    assert.equal(approved.plannedEndTime.toISOString(), "2026-12-21T14:30:00.000Z");
    assert.equal((await db.assistantWorkflow.findUniqueOrThrow({ where: { id: workflow.workflow.id } })).status, "AUTHORIZED");
    const continuation = await resumeApprovedAssistantWorkflow(user.id, workflow.workflow.id);
    assert.equal(continuation.resumed, true);
    assert.equal(continuation.status, "COMMITTED");
    assert.equal(await db.task.count({ where: { userId: user.id, title: `follow-up for ${targetTitle}`, type: "BACKLOG" } }), 1,
      "The dependent action executes once after approval and uses persisted plan state.");
    assert.equal((await resumeApprovedAssistantWorkflow(user.id, workflow.workflow.id)).resumed, false,
      "A duplicate continuation cannot replay completed steps.");
    assert.equal((await db.assistantWorkflow.findUniqueOrThrow({ where: { id: workflow.workflow.id } })).status, "COMMITTED");

    const staleTitle = `skar-provider-stale-${randomUUID().slice(0, 8)}`;
    const staleTask = await createTaskForUser(user.id, { title: staleTitle, type: "BACKLOG", tier: "C", category: "LIFE" });
    globalThis.fetch = async () => new Response(JSON.stringify({ choices: [{ message: { content: null, tool_calls: [
      { id: "stale-plan", type: "function", function: { name: "execute_workflow_plan", arguments: JSON.stringify({
        version: 1, objective: "Change stale test task", userConstraints: ["Resolve before updating"], constraints,
        steps: [
          { id: "resolve", capabilityId: "tasks.search", input: { query: staleTitle, list: "all", status: "open" }, dependsOn: [] },
          { id: "update", capabilityId: "tasks.update", input: { taskId: { $result: { stepId: "resolve", path: "tasks.0.id" } }, tier: "S" }, dependsOn: ["resolve"] },
        ],
      }) } },
    ] } }] }), { status: 200, headers: { "Content-Type": "application/json" } });
    const staleRequestId = randomUUID();
    const staleRequest = `Update task ${staleTitle} to priority S`;
    const staleWorkflow = await beginAssistantWorkflow({ userId: user.id, requestId: staleRequestId,
      message: staleRequest, history: [], scene: { screen: "overview", timeZone: "UTC", contextDomains: ["tasks"] } });
    await transitionAssistantWorkflow(user.id, staleWorkflow.workflow.id, "EXECUTING", "integration_provider_started");
    const staleResponse = await runAssistantTurn(user.id, staleRequest,
      { screen: "overview", timeZone: "UTC", contextDomains: ["tasks"] }, [],
      { apiKey: "synthetic-only", model: "synthetic-tool-model" }, undefined, staleRequestId, [], staleWorkflow.workflow.id);
    const staleAction = staleResponse.toolResults.find(item => item.tool === "update_task");
    assert.ok(staleAction?.ok && staleAction.result?.requiresConfirmation, JSON.stringify(staleResponse));
    const staleProposal = staleAction.result;
    assert.equal(await invalidatePendingApproval(user.id, staleProposal.approvalId).then(result => result.invalidated), true);
    await assert.rejects(() => approveChanges(user.id, staleProposal.approvalId), /unavailable or expired/i);
    assert.equal((await db.task.findUniqueOrThrow({ where: { id: staleTask.id } })).tier, "C",
      "Invalidated approval cannot apply the corrected/superseded proposal.");

    const ambiguousTitle = `skar-provider-ambiguous-${randomUUID().slice(0, 8)}`;
    const ambiguousTasks = await Promise.all([0, 1].map(() => createTaskForUser(user.id,
      { title: ambiguousTitle, type: "BACKLOG", tier: "C", category: "LIFE" })));
    globalThis.fetch = async () => new Response(JSON.stringify({ choices: [{ message: { content: null, tool_calls: [
      { id: "ambiguous-plan", type: "function", function: { name: "execute_workflow_plan", arguments: JSON.stringify({
        version: 1, objective: "Raise the named task", userConstraints: ["Resolve exact task before update"], constraints,
        steps: [
          { id: "resolve", capabilityId: "tasks.search", input: { query: ambiguousTitle, list: "all", status: "open" }, dependsOn: [] },
          { id: "update", capabilityId: "tasks.update", input: { taskId: { $result: { stepId: "resolve", path: "tasks.0.id" } }, tier: "S" }, dependsOn: ["resolve"] },
        ],
      }) } },
    ] } }] }), { status: 200, headers: { "Content-Type": "application/json" } });
    const ambiguous = await runAssistantTurn(user.id, `Raise ${ambiguousTitle} to priority S`,
      { screen: "overview", timeZone: "UTC" }, [], { apiKey: "synthetic-only", model: "synthetic-tool-model" });
    assert.match(ambiguous.reply, /more than one matching task/i);
    assert.deepEqual(ambiguous.toolResults.filter(item => item.tool !== "get_scene").map(item => item.tool), ["search_tasks"]);
    assert.deepEqual(await db.task.findMany({ where: { id: { in: ambiguousTasks.map(task => task.id) } }, select: { tier: true } }),
      [{ tier: "C" }, { tier: "C" }], "Ambiguous search results are clarified before mutation.");

    const negatedTitle = `skar-provider-negated-${randomUUID().slice(0, 8)}`;
    const negatedTask = await createTaskForUser(user.id, { title: negatedTitle, type: "BACKLOG", tier: "C", category: "LIFE" });
    globalThis.fetch = async () => new Response(JSON.stringify({ choices: [{ message: { content: "Understood. I will leave that task unchanged." } }] }),
      { status: 200, headers: { "Content-Type": "application/json" } });
    const negated = await runAssistantTurn(user.id, `Do not change the priority of ${negatedTitle}; leave it as it is.`,
      { screen: "overview", timeZone: "UTC" }, [], { apiKey: "synthetic-only", model: "synthetic-tool-model" });
    assert.deepEqual(negated.toolResults.filter(item => item.tool !== "get_scene"), []);
    assert.equal((await db.task.findUniqueOrThrow({ where: { id: negatedTask.id } })).tier, "C",
      "A negated request with no proposed action leaves persisted state unchanged.");
  } finally { globalThis.fetch = realFetch; }

  const readingTitle = `skar-reading-${randomUUID().slice(0, 6)}`;
  const backlogTitle = `skar-paper-${randomUUID().slice(0, 6)}`;
  let compoundProviderRound = 0;
  globalThis.fetch = async (_url, init) => {
    compoundProviderRound++;
    if (compoundProviderRound > 1) return new Response(JSON.stringify({ choices: [{ message: { content: "Both items are in your lists." } }] }),
      { status: 200, headers: { "Content-Type": "application/json" } });
    const body = JSON.parse(init.body);
    assert.ok(body.tools.some(tool => tool.function.name === "execute_workflow_plan"));
    const plan = { version: 1, objective: "Create both requested items", userConstraints: ["A weekday recurring reading habit", "A separate backlog item"],
      constraints, steps: [
        { id: "habit", capabilityId: "tasks.create", input: { title: readingTitle, type: "WEEKLY", allocatedDuration: 25, repeatDays: "1,2,3,4,5", tier: "S", category: "HEALTH" }, dependsOn: [] },
        { id: "backlog", capabilityId: "tasks.create", input: { title: backlogTitle, type: "BACKLOG", tier: "A", category: "DEV" }, dependsOn: [] },
      ] };
    return new Response(JSON.stringify({ choices: [{ message: { content: null, tool_calls: [
      { id: "compound-plan-1", type: "function", function: { name: "execute_workflow_plan", arguments: JSON.stringify(plan) } },
    ] } }] }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  try {
    const response = await runAssistantTurn(user.id, `Create a 25-minute weekday reading habit called ${readingTitle}, and save ${backlogTitle} in my backlog`,
      { screen: "overview", timeZone: "UTC", contextDomains: ["tasks"] }, [],
      { apiKey: "synthetic-only", model: "synthetic-tool-model" }, undefined, randomUUID());
    assert.equal(response.issue, undefined);
    assert.equal(await db.task.count({ where: { userId: user.id, title: readingTitle, type: "WEEKLY", repeatDays: "1,2,3,4,5", allocatedDuration: 25 } }), 1);
    assert.equal(await db.task.count({ where: { userId: user.id, title: backlogTitle, type: "BACKLOG" } }), 1);
    const habit = await db.task.findFirstOrThrow({ where: { userId: user.id, title: readingTitle } });
    const backlog = await db.task.findFirstOrThrow({ where: { userId: user.id, title: backlogTitle } });
    assert.equal(habit.tier, "C"); assert.equal(habit.category, "LIFE");
    assert.equal(backlog.tier, "C"); assert.equal(backlog.category, "LIFE");
    assert.equal(response.toolResults.filter(item => ["create_task"].includes(item.tool)).length, 2);
  } finally { globalThis.fetch = realFetch; }

  const habitTrackerTitle = `Habit Tracker ${randomUUID().slice(0, 6)}`;
  let habitTrackerRound = 0;
  globalThis.fetch = async () => {
    habitTrackerRound++;
    const message = habitTrackerRound === 1
      ? { content: null, tool_calls: [{ id: "habit-tracker-create", type: "function", function: {
          name: "create_task", arguments: JSON.stringify({ title: habitTrackerTitle, type: "BACKLOG", tier: "C" }) } }] }
      : { content: "Added the backlog task." };
    return Response.json({ choices: [{ message }] });
  };
  try {
    const response = await runAssistantTurn(user.id, `Create a task called ${habitTrackerTitle} in my backlog`,
      { screen: "assistant", timeZone: "UTC", activeDate: new Date().toISOString(), contextDomains: ["tasks"] }, [],
      { apiKey: "synthetic-only", model: "synthetic-tool-model" }, undefined, randomUUID());
    assert.equal(response.issue, undefined);
    assert.ok(response.toolResults.some(item => item.tool === "create_task"),
      "A task whose title contains ‘Habit’ must not be rejected as an untitled habit request.");
    assert.equal(await db.task.count({ where: { userId: user.id, title: habitTrackerTitle, type: "BACKLOG" } }), 1,
      "The allowed task-title case is persisted through the production task service.");
  } finally { globalThis.fetch = realFetch; }

  const contextualTeaTitle = `Tea Time ${randomUUID().slice(0, 6)}`;
  const contextualTeaC = await createTaskForUser(user.id, { title: contextualTeaTitle, type: "WEEKLY", repeatDays: "0,1,2,3,4,5,6", tier: "C" });
  const contextualTeaA = await createTaskForUser(user.id, { title: contextualTeaTitle, type: "WEEKLY", repeatDays: "0,1,2,3,4,5,6", tier: "A" });
  let contextualBody;
  globalThis.fetch = async (_url, init) => {
    contextualBody = JSON.parse(init.body);
    return Response.json({ choices: [{ message: { content: `Which ${contextualTeaTitle} entry should I change?` } }] });
  };
  try {
    const response = await runAssistantTurn(user.id, "Delete C tier and add the A tier",
      { screen: "assistant", timeZone: "UTC", activeDate: new Date().toISOString() }, [
        { role: "assistant", content: `I found two ${contextualTeaTitle} tasks: one is tier A and one is tier C.` },
        { role: "user", content: "Delete C tier and add the A tier" },
      ], { apiKey: "synthetic-only", model: "synthetic-tool-model" }, undefined, randomUUID());
    assert.match(response.reply, new RegExp(`Which ${contextualTeaTitle} entry`, "i"));
    const exposed = new Set(contextualBody.tools.find(tool => tool.function.name === "execute_workflow_plan")
      .function.parameters.properties.steps.items.properties.capabilityId.enum);
    assert.ok(exposed.has("tasks.delete") && exposed.has("tasks.update"));
    assert.equal(exposed.has("tasks.create"), false);
    const [unchangedC, unchangedA] = await Promise.all([
      db.task.findUniqueOrThrow({ where: { id: contextualTeaC.id } }),
      db.task.findUniqueOrThrow({ where: { id: contextualTeaA.id } }),
    ]);
    assert.equal(unchangedC.tier, "C");
    assert.equal(unchangedA.tier, "A");
  } finally { globalThis.fetch = realFetch; }

  const rejectedTitle = `skar-provider-invalid-${randomUUID().slice(0, 8)}`;
  globalThis.fetch = async () => new Response(JSON.stringify({ choices: [{ message: { content: null, tool_calls: [
    { id: "create-before-invalid", type: "function", function: { name: "create_task", arguments: JSON.stringify({ title: rejectedTitle }) } },
    { id: "invalid-update", type: "function", function: { name: "update_task", arguments: JSON.stringify({ title: "Missing task identifier" }) } },
  ] } }] }), { status: 200, headers: { "Content-Type": "application/json" } });
  try {
    const response = await runAssistantTurn(user.id, "Create then update a task", { screen: "overview", timeZone: "UTC" }, [],
      { apiKey: "synthetic-only", model: "synthetic-tool-model" }, undefined, randomUUID());
    assert.equal(response.issue, "invalid-action-plan");
    assert.equal(await db.task.count({ where: { userId: user.id, title: rejectedTitle } }), 0,
      "The provider validates every returned action before the first database write.");
  } finally { globalThis.fetch = realFetch; }

  console.log("Verified two three-step plans through one executor with PostgreSQL state assertions and simulated device receipts; live provider batches also use whole-batch prevalidation before dispatch.");
} finally {
  await db.user.delete({ where: { id: user.id } });
  await db.$disconnect();
  await pool.end();
}
