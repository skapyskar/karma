import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createJiti } from "./prisma-jiti.mjs";
import { Pool } from "pg";
import { PrismaPg } from "@prisma/adapter-pg";

const url = new URL(process.env.KARMA_TEST_DATABASE_URL ?? "");
assert.ok(["127.0.0.1", "localhost"].includes(url.hostname) && url.pathname === "/karma_test",
  "Integration test requires the disposable local karma_test database.");

const jiti = createJiti(import.meta.url, { alias: {
  "@": fileURLToPath(new URL("../src", import.meta.url)),
  "@/lib/api": fileURLToPath(new URL("./fixtures/routine-auth.ts", import.meta.url)),
} });
const { PrismaClient } = await jiti.import("../prisma/generated/client.ts");
const pool = new Pool({ connectionString: url.href });
const db = new PrismaClient({ adapter: new PrismaPg(pool) });
globalThis.prisma = db;

const originalFetch = globalThis.fetch;
const originalProvider = process.env.AI_PROVIDER;
const originalApiKey = process.env.AI_API_KEY;
const originalModel = process.env.AI_MODEL;
const user = await db.user.create({ data: { email: `${randomUUID()}@example.invalid` } });
const otherUser = await db.user.create({ data: { email: `${randomUUID()}@example.invalid` } });
globalThis.routineTestUser = user;

try {
  // Match the real chat route's selected-provider and account-key contract.
  const fixtureKey = "synthetic-reminder-account-key";
  const fixtureModel = "openrouter/free";
  const { sealOpenRouterKey } = await jiti.import("../src/lib/assistant/openRouterConnection.ts");
  await db.assistantSettings.create({ data: { userId: user.id, onlineEnabled: true, memoryEnabled: false, aiChatProvider: "openrouter" } });
  await db.assistantConnection.create({ data: { userId: user.id, model: fixtureModel,
    encryptedKey: sealOpenRouterKey(user.id, fixtureKey) } });

  const ownTitle = `Skar synthetic reminder ${randomUUID().slice(0, 8)}`;
  const privateTitle = `Other account secret reminder ${randomUUID().slice(0, 8)}`;
  const createdTitle = `Skar provider reminder ${randomUUID().slice(0, 8)}`;
  const createdAt = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
  const scheduledAt = new Date(Date.now() + 60 * 60 * 1000);
  const ownRequestId = randomUUID(), otherRequestId = randomUUID();
  await db.reminder.create({ data: { userId: user.id, clientRequestId: ownRequestId, title: ownTitle,
    scheduledAt, timeZone: "Asia/Kolkata", status: "SCHEDULED", repeatDays: "1,2,3,4,5",
    deliveries: { create: { deviceId: `synthetic-${randomUUID().slice(0, 12)}`, notificationId: 170001,
      notificationIds: [170001, 170002], status: "scheduled", scheduledAt, lastAction: "snoozed", lastActionAt: new Date(),
      snoozedUntil: new Date(Date.now() + 10 * 60 * 1000) } } } });
  await db.reminder.create({ data: { userId: otherUser.id, clientRequestId: otherRequestId, title: privateTitle,
    scheduledAt, timeZone: "Asia/Kolkata", status: "SCHEDULED" } });

  // Exact recovery GET is independent of the bounded active inventory and never creates records.
  const { GET: lookupReminder } = await jiti.import("../src/app/api/assistant/reminders/route.ts");
  const lookup = (query, account = user.id) => lookupReminder(new Request(`http://localhost/api/assistant/reminders?${query}`, { headers: { "X-Karma-Account": account } }));
  const ownLookup = await lookup(`clientRequestId=${ownRequestId}`);
  assert.equal(ownLookup.status, 200);
  const exact = (await ownLookup.json()).reminder;
  assert.equal(exact.clientRequestId, ownRequestId);
  assert.equal(exact.deliveries[0].status, "scheduled");
  assert.deepEqual(exact.deliveries[0].notificationIds, [170001,170002]);
  assert.equal((await lookup(`clientRequestId=${otherRequestId}`)).status, 404);
  assert.equal((await lookup(`clientRequestId=${ownRequestId}`, otherUser.id)).status, 403);
  assert.equal((await lookup(`clientRequestId=${ownRequestId}&clientRequestId=${otherRequestId}`)).status, 400);
  assert.equal((await lookup("clientRequestId=invalid")).status, 400);
  assert.equal(await db.reminder.count({ where: { userId: user.id } }), 1);

  // Reviewed scheduling receipts never replace an existing schedule and can only
  // acknowledge the exact original request. No Android calls in this DB test.
  const { POST: recordSchedule } = await jiti.import("../src/app/api/assistant/reminders/[reminderId]/delivery/route.ts");
  const reviewedRequestId = randomUUID(), deviceId = randomUUID();
  const reviewed = await db.reminder.create({ data: {userId:user.id,clientRequestId:reviewedRequestId,title:"Reviewed schedule test",scheduledAt,timeZone:"UTC"} });
  try {
    const body = {deviceId,notificationId:2001000000,notificationIds:[2001000000,2001000001],status:"scheduled",clientRequestId:reviewedRequestId};
    const record = (input, reminderId = reviewed.id) => recordSchedule(new Request(`http://localhost/api/assistant/reminders/${reminderId}/delivery`,{method:"POST",headers:{"Content-Type":"application/json","X-Karma-Account":user.id},body:JSON.stringify(input)}),{params:Promise.resolve({reminderId})});
    assert.equal((await record({...body,clientRequestId:randomUUID()})).status,409);
    assert.equal((await record(body,exact.id)).status,409);
    assert.equal((await record(body)).status,200);
    assert.equal((await record(body)).status,200);
    assert.equal((await record({...body,notificationId:2001000002,notificationIds:[2001000002,2001000003]})).status,409);
    assert.equal((await record({...body,deviceId:randomUUID()})).status,409);
    const evidence=(await (await lookup(`clientRequestId=${reviewedRequestId}`)).json()).reminder;
    assert.equal(evidence.status,"SCHEDULED");
    assert.equal(evidence.deliveries.length,1);
    assert.deepEqual(evidence.deliveries[0].notificationIds,body.notificationIds);
  } finally { await db.reminder.delete({where:{id:reviewed.id}}); }

  const { POST } = await jiti.import("../src/app/api/assistant/chat/route.ts");
  const { executeAssistantTool } = await jiti.import("../src/lib/assistant/tools.ts");
  let providerCalls = 0, discoveryCalls = 0;
  globalThis.fetch = async (input, init) => {
    const body = JSON.parse(init.body);
    assert.equal(String(input), "https://openrouter.ai/api/v1/chat/completions");
    assert.equal(init.headers.Authorization, `Bearer ${fixtureKey}`);
    assert.equal(body.model, fixtureModel);
    assert.equal(body.stream, false);
    if (body.tools === undefined) {
      // Semantic discovery is a distinct, tool-free call for each chat turn.
      discoveryCalls++;
      assert.equal(body.messages.length, 2);
      assert.doesNotMatch(JSON.stringify(body.messages), /<scene>|pendingTasks|scheduledCommitments/);
      return Response.json({ choices: [{ finish_reason: "stop", message: {
        content: JSON.stringify({ domains: ["reminders"], actions: [] }) } }] });
    }
    providerCalls++;
    const sceneMessage = body.messages.find(message => typeof message.content === "string" && message.content.includes("<scene>"));
    assert.ok(sceneMessage);
    assert.doesNotMatch(sceneMessage.content, /pendingTasks|scheduledCommitments/,
      "Reminder inspection does not attach unrelated task or timetable data.");
    if (providerCalls === 1) {
      const reminderTool = body.tools.find(item => item.function.name === "list_reminders");
      assert.ok(reminderTool, "The actual provider contract exposes reminder inspection for reminder requests.");
      assert.equal(body.tools.some(item => item.function.name === "search_tasks"), false,
        "A reminder-only request does not expose task search.");
      assert.deepEqual(reminderTool.function.parameters.properties, {});
      assert.match(reminderTool.function.description, /does not prove.*displayed or delivered/i);
      return new Response(JSON.stringify({ choices: [{ message: { content: null, tool_calls: [
        { id: "synthetic-reminders", type: "function", function: { name: "list_reminders", arguments: "{}" } },
      ] } }] }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (providerCalls === 2) {
      const toolResult = body.messages.findLast(message => message.role === "tool");
      assert.ok(toolResult);
      assert.match(toolResult.content, new RegExp(ownTitle));
      assert.doesNotMatch(toolResult.content, new RegExp(privateTitle));
      assert.match(toolResult.content, /operating system.*displayed or delivered/i);
      return new Response(JSON.stringify({ choices: [{ message: { content:
        `You have one saved reminder, “${ownTitle}”. Its saved schedule is not proof of OS delivery.` } }] }),
      { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (providerCalls === 3) {
      const createTool = body.tools.find(item => item.function.name === "create_reminder");
      assert.ok(createTool, "Reminder creation appears only in the reminder-scoped provider contract.");
      assert.equal(body.tools.some(item => item.function.name === "search_tasks"), false);
      return new Response(JSON.stringify({ choices: [{ message: { content: null, tool_calls: [
        { id: "synthetic-reminder-create", type: "function", function: { name: "create_reminder", arguments: JSON.stringify({
          title: createdTitle, scheduledAt: createdAt, timeZone: "Asia/Kolkata",
        }) } },
      ] } }] }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    assert.fail("A committed reminder must be summarized directly from its receipt, without another model call.");
  };

  const requestId = randomUUID().replaceAll("-", "");
  const response = await POST(new Request("http://localhost/api/assistant/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Karma-Account": user.id },
    body: JSON.stringify({ requestId, message: "What reminders do I have saved?", history: [],
      scene: { screen: "assistant", timeZone: "Asia/Kolkata" } }),
  }));
  const payload = await response.json();
  assert.equal(response.status, 200, JSON.stringify(payload));
  assert.equal(payload.workflowStatus, "COMPLETED", JSON.stringify(payload));
  assert.equal(providerCalls, 2);
  assert.equal(discoveryCalls, 1);
  assert.match(payload.reply, new RegExp(ownTitle));
  assert.doesNotMatch(payload.reply, new RegExp(privateTitle));
  const called = payload.toolResults.find(item => item.tool === "list_reminders");
  assert.ok(called?.ok);
  assert.equal(called.result.reminders.length, 1);
  assert.equal(called.result.reminders[0].title, ownTitle);
  assert.equal(called.result.reminders[0].status, "SCHEDULED");
  assert.equal(called.result.reminders[0].timeZone, "Asia/Kolkata");
  assert.equal("id" in called.result.reminders[0], false);
  assert.equal("taskId" in called.result.reminders[0], false);
  assert.equal(called.result.reminders[0].deviceSchedules.length, 1);
  assert.equal(called.result.reminders[0].deviceSchedules[0].status, "scheduled");
  assert.equal(called.result.reminders[0].deviceSchedules[0].lastAction, "snoozed");
  assert.doesNotMatch(JSON.stringify(called.result), /deviceId|notificationId|170001|170002/);
  assert.match(called.result.deliveryDisclaimer, /do not verify/i);

  const saved = await db.assistantWorkflow.findFirstOrThrow({ where: { userId: user.id, requestId }, select: { id: true, status: true } });
  const step = await db.assistantWorkflowStep.findFirstOrThrow({ where: { workflowId: saved.id }, select: { capabilityId: true, state: true } });
  assert.equal(saved.status, "COMPLETED");
  assert.deepEqual(step, { capabilityId: "assistant.reminders.read", state: "COMPLETED" });
  assert.equal(await db.reminder.count({ where: { userId: user.id, title: ownTitle } }), 1,
    "The read path leaves the reminder state unchanged.");
  assert.equal(await db.reminder.count({ where: { userId: otherUser.id, title: privateTitle } }), 1,
    "The read path neither exposes nor mutates another account's reminder.");

  const createRequestId = randomUUID().replaceAll("-", "");
  const createResponse = await POST(new Request("http://localhost/api/assistant/chat", {
    method: "POST", headers: { "Content-Type": "application/json", "X-Karma-Account": user.id },
    body: JSON.stringify({ requestId: createRequestId, message: `Save a reminder named ${createdTitle} for ${createdAt}`, history: [],
      scene: { screen: "assistant", timeZone: "Asia/Kolkata" } }),
  }));
  const createdPayload = await createResponse.json();
  assert.equal(createResponse.status, 200, JSON.stringify(createdPayload));
  assert.equal(createdPayload.workflowStatus, "COMMITTED", JSON.stringify(createdPayload));
  assert.equal(discoveryCalls, 2);
  assert.equal(providerCalls, 3, "Creation is summarized from the committed receipt without another model call.");
  assert.equal(createdPayload.reply.includes(createdTitle), true);
  const createResult = createdPayload.toolResults.find(item => item.tool === "create_reminder");
  assert.equal(createResult?.ok, true);
  assert.ok(createResult.logId, "A saved reminder has a durable assistant action receipt.");
  assert.equal(createResult.result.saved, true);
  assert.equal(createResult.result.scheduleState, "saved-pending-device-reconciliation");
  assert.match(createResult.result.deliveryDisclaimer, /does not confirm/i);
  const persisted = await db.reminder.findFirstOrThrow({ where: { userId: user.id, title: createdTitle },
    select: { scheduledAt: true, timeZone: true, status: true, deliveries: { select: { id: true } } } });
  assert.equal(persisted.scheduledAt.toISOString(), createdAt);
  assert.equal(persisted.timeZone, "Asia/Kolkata");
  assert.equal(persisted.status, "PENDING_DELIVERY");
  assert.equal(persisted.deliveries.length, 0, "Persistence does not imply a device schedule exists.");
  const reminderReceipt = await db.assistantActionLog.findFirstOrThrow({ where: { id: createResult.logId,
    userId: user.id, requestId: createRequestId, toolName: "create_reminder" },
    select: { resultJson: true, operationId: true, workflowId: true } });
  assert.ok(reminderReceipt.operationId);
  assert.ok(reminderReceipt.workflowId);
  assert.equal(reminderReceipt.resultJson.title, createdTitle);
  const replay = await executeAssistantTool(user.id, "create_reminder", {
    title: createdTitle, scheduledAt: createdAt, timeZone: "Asia/Kolkata",
  }, { screen: "assistant", timeZone: "Asia/Kolkata", contextDomains: ["reminders"] }, undefined,
  reminderReceipt.operationId, createRequestId, reminderReceipt.workflowId);
  assert.equal(replay.ok, true);
  assert.equal(replay.logId, createResult.logId);
  assert.equal(await db.reminder.count({ where: { userId: user.id, title: createdTitle } }), 1,
    "Retrying the committed reminder operation returns its receipt without creating a duplicate.");
  assert.equal(await db.assistantActionLog.count({ where: { userId: user.id, requestId: createRequestId, toolName: "create_reminder" } }), 1);
  console.log("Verified synthetic-provider reminder read and create through authenticated chat, shared service and disposable PostgreSQL; device scheduling remains pending.");
} finally {
  globalThis.fetch = originalFetch;
  if (originalProvider === undefined) delete process.env.AI_PROVIDER; else process.env.AI_PROVIDER = originalProvider;
  if (originalApiKey === undefined) delete process.env.AI_API_KEY; else process.env.AI_API_KEY = originalApiKey;
  if (originalModel === undefined) delete process.env.AI_MODEL; else process.env.AI_MODEL = originalModel;
  await db.user.deleteMany({ where: { id: { in: [user.id, otherUser.id] } } });
  await db.$disconnect();
  await pool.end();
}
