import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createJiti } from "./prisma-jiti.mjs";

test("confirmed proactive rule creation is account scoped, name checked, and idempotently reconciled", async () => {
  const rules = [];
  const actionLogs = new Map();
  globalThis.routineTestUser = { id: "owner" };
  globalThis.ruleCreateRoutePrisma = {
    assistantRule: {
      count: async () => rules.length,
      findMany: async () => rules.map(({ name }) => ({ name })),
      create: async ({ data }) => {
        const row = { id: `rule-${rules.length + 1}`, ...data, enabled: true, version: 1, weekdays: data.weekdays };
        rules.push(row);
        return row;
      },
    },
    assistantActionLog: {
      findUnique: async ({ where }) => actionLogs.get(where.userId_operationId.operationId) ?? null,
      create: async ({ data }) => {
        actionLogs.set(data.operationId, { id: `op-${actionLogs.size + 1}`, ...data });
        return { id: `op-${actionLogs.size}` };
      },
    },
  };
  const fixture = name => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
  const jiti = createJiti(import.meta.url, { alias: {
    "@/lib/api": fixture("routine-auth.ts"),
    "@/lib/db": fixture("rule-create-route-db.ts"),
    "@/lib/activeDeviceRequest": fixture("routine-active-device.ts"),
    "@": fileURLToPath(new URL("../src", import.meta.url)),
  } });
  const { POST } = await jiti.import("../src/app/api/assistant/rules/route.ts");
  const definition = { name: "Morning plan", triggerType: "DAY_START", notificationTitle: "Start", notificationBody: "Review today", timeZone: "Asia/Kolkata", triggerTime: "08:00", weekdays: [1, 2, 3, 4, 5], quietHoursStart: null, quietHoursEnd: null, maxPerDay: 1, expiresAt: null };
  const operationId = "a7a8d2d5-64c6-48a4-9453-2d28f2543301";
  const save = (payload, account = "owner") => POST(new Request("http://localhost/api/assistant/rules", {
    method: "POST", headers: { "Content-Type": "application/json", "X-Karma-Account": account }, body: JSON.stringify(payload),
  }));

  assert.equal((await save({ confirmed: true, definition }, "other")).status, 403);
  assert.equal((await save({ confirmed: false, definition })).status, 409);
  assert.equal((await save({ confirmed: true, definition, operationId, requestId: "req-rule-create-1" })).status, 201);
  assert.equal(rules.length, 1);
  const replay = await save({ confirmed: true, definition, operationId, requestId: "req-rule-create-1" });
  assert.equal(replay.status, 200);
  assert.deepEqual((await replay.json()).rule, (await (async () => {
    const log = actionLogs.get(operationId);
    return log.resultJson;
  })()));
  assert.equal(rules.length, 1);
  assert.equal((await save({ confirmed: true, definition: { ...definition, notificationBody: "Different" }, operationId, requestId: "req-rule-create-1" })).status, 409);
  assert.equal((await save({ confirmed: true, definition: { ...definition, name: " morning PLAN " } })).status, 409);
  assert.equal(rules.length, 1);
});
