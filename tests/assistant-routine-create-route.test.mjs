import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createJiti } from "./prisma-jiti.mjs";

test("confirmed routine creation reuses an account-scoped idempotency receipt after an unknown response", async () => {
  const routines = [];
  const versions = [];
  const actionLogs = new Map();
  globalThis.routineTestUser = { id: "owner" };
  globalThis.routineCreateRoutePrisma = {
    assistantRoutine: {
      findFirst: async ({ where }) => routines.find(row => row.userId === where.userId && row.normalizedName === where.normalizedName && !row.deletedAt) ?? null,
      create: async ({ data }) => {
        const row = { id: `routine-${routines.length + 1}`, ...data, enabled: true, createdAt: new Date("2026-12-28T12:00:00.000Z") };
        routines.push(row);
        return row;
      },
    },
    assistantRoutineVersion: { create: async ({ data }) => { versions.push(data); return data; } },
    assistantActionLog: {
      findUnique: async ({ where }) => actionLogs.get(where.userId_operationId.operationId) ?? null,
      create: async ({ data }) => {
        actionLogs.set(data.operationId, { id: `action-${actionLogs.size + 1}`, ...data });
        return { id: `action-${actionLogs.size}` };
      },
    },
  };
  const fixture = name => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
  const jiti = createJiti(import.meta.url, { alias: {
    "@/lib/api": fixture("routine-auth.ts"),
    "@/lib/db": fixture("routine-create-route-db.ts"),
    "@/lib/activeDeviceRequest": fixture("routine-create-active-device.ts"),
    "@": fileURLToPath(new URL("../src", import.meta.url)),
  } });
  const { POST } = await jiti.import("../src/app/api/assistant/routines/route.ts");
  const definition = { name: "Weekday study", steps: [{ capabilityId: "productivity.history.read", input: { days: 7 } }] };
  const operationId = "90fd3eac-32e1-4319-b125-17691a5f42db";
  const save = (payload, account = "owner") => POST(new Request("http://localhost/api/assistant/routines", {
    method: "POST", headers: { "Content-Type": "application/json", "X-Karma-Account": account }, body: JSON.stringify(payload),
  }));

  assert.equal((await save({ ...definition, confirmed: true, operationId, requestId: "routine-create-req-1" }, "other")).status, 403);
  assert.equal((await save({ ...definition, confirmed: false, operationId, requestId: "routine-create-req-1" })).status, 409);
  assert.equal((await save({ ...definition, confirmed: true, operationId, requestId: "routine-create-req-1" })).status, 201);
  assert.equal(routines.length, 1);
  assert.equal(versions.length, 1);
  const replay = await save({ ...definition, confirmed: true, operationId, requestId: "routine-create-req-1" });
  assert.equal(replay.status, 200);
  assert.deepEqual(await replay.json(), actionLogs.get(operationId).resultJson);
  assert.equal(routines.length, 1);
  assert.equal(versions.length, 1);
  assert.equal((await save({ ...definition, name: "Weekday study different", confirmed: true, operationId, requestId: "routine-create-req-1" })).status, 409);
  assert.equal((await save({ ...definition, name: " weekday   study ", confirmed: true })).status, 409);
  assert.equal(routines.length, 1);
});
