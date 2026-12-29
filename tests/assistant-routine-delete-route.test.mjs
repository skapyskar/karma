import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createJiti } from "./prisma-jiti.mjs";

test("routine delete preview lookup and confirmed soft delete are account and version bound", async () => {
  const row = { id: "routine-1", userId: "owner", name: "Study prep", version: 3, deletedAt: null };
  const updates = [];
  globalThis.routineTestUser = { id: "owner" };
  globalThis.routineRoutePrisma = { assistantRoutine: {
    findFirst: async query => {
      assert.deepEqual(query.where, { id: "routine-1", userId: "owner", deletedAt: null });
      return row.deletedAt ? null : { id: row.id, name: row.name, version: row.version };
    },
    findMany: async () => [],
    updateMany: async query => {
      updates.push(query);
      const where = query.where;
      if (where.userId !== row.userId || where.id !== row.id || where.version !== row.version || row.deletedAt) return { count: 0 };
      row.deletedAt = new Date();
      return { count: 1 };
    },
  } };
  const jiti = createJiti(import.meta.url, { alias: {
    "@/lib/api": fileURLToPath(new URL("./fixtures/routine-auth.ts", import.meta.url)),
    "@/lib/db": fileURLToPath(new URL("./fixtures/routine-route-db.ts", import.meta.url)),
    "@/lib/activeDeviceRequest": fileURLToPath(new URL("./fixtures/routine-active-device.ts", import.meta.url)),
    "@": fileURLToPath(new URL("../src", import.meta.url)),
  } });
  const { GET, DELETE } = await jiti.import("../src/app/api/assistant/routines/route.ts");
  const get = (account = "owner") => GET(new Request("http://localhost/api/assistant/routines?id=routine-1", { headers: { "X-Karma-Account": account } }));
  const remove = (data, account = "owner") => DELETE(new Request("http://localhost/api/assistant/routines", {
    method: "DELETE", headers: { "Content-Type": "application/json", "X-Karma-Account": account }, body: JSON.stringify(data),
  }));

  assert.equal((await get("other-account")).status, 403);
  assert.deepEqual((await (await get()).json()).routine, { id: row.id, name: row.name, version: row.version, steps: [] });
  assert.equal((await remove({ id: row.id, expectedVersion: row.version, confirmed: false })).status, 409);
  assert.equal(updates.length, 0);
  assert.equal((await remove({ id: row.id, expectedVersion: row.version - 1, confirmed: true })).status, 409);
  assert.equal(row.deletedAt, null);
  assert.deepEqual(updates[0].where, { id: row.id, userId: "owner", version: 2, deletedAt: null });
  assert.deepEqual((await (await remove({ id: row.id, expectedVersion: row.version, confirmed: true })).json()), { deleted: true });
  assert.ok(row.deletedAt instanceof Date);
  assert.equal((await (await get()).json()).routine, null);
  assert.equal(updates[1].where.userId, "owner");
});
