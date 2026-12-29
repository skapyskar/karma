import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const routePrisma = { reminder: { findFirst: async () => null, update: async () => null }, reminderDelivery: { updateMany: async () => ({ count: 0 }) } };
globalThis.reminderCancelRoutePrisma = routePrisma;
const jiti = createJiti(import.meta.url, { alias: {
  "@/lib/api": fileURLToPath(new URL("./fixtures/reminder-cancel-auth.ts", import.meta.url)),
  "@/lib/db": fileURLToPath(new URL("./fixtures/reminder-cancel-route-db.ts", import.meta.url)),
  "@/lib/activeDeviceRequest": fileURLToPath(new URL("./fixtures/reminder-cancel-active-device.ts", import.meta.url)),
  "@": fileURLToPath(new URL("../src", import.meta.url)),
} });
const { DELETE } = await jiti.import("../src/app/api/assistant/reminders/[reminderId]/route.ts");
const deviceId = "d4a77a9f-11b0-4d6a-9ec4-fc2d67fc6aba";
const scheduledAt = "2026-12-30T10:00:00.000Z";

function fixture({ otherDelivery = false, casSucceeds = true, status = "scheduled" } = {}) {
  const row = { id: "reminder-a", userId: "account-a", scheduledAt: new Date(scheduledAt), repeatDays: "1,3",
    status: "SCHEDULED", deliveries: [
      { id: "delivery-a", deviceId, notificationId: 101, notificationIds: [101, 102, 103], status, updatedAt: new Date("2026-12-28T09:00:00.000Z") },
      ...(otherDelivery ? [{ id: "delivery-b", deviceId: "e4a77a9f-11b0-4d6a-9ec4-fc2d67fc6aba", notificationId: 201, notificationIds: [201], status: "scheduled", updatedAt: new Date("2026-12-28T09:00:00.000Z") }] : []),
    ] };
  const updates = [], reminderUpdates = [];
  globalThis.reminderCancelTestUser = { id: "account-a" };
  routePrisma.reminder.findFirst = async query => {
        assert.deepEqual(query.where, { id: "reminder-a", userId: "account-a" });
        return row;
      };
  routePrisma.reminder.update = async query => { reminderUpdates.push(query); row.status = query.data.status; return row; };
  routePrisma.reminderDelivery.updateMany = async query => {
      updates.push(query);
      if (!casSucceeds || query.where.id !== row.deliveries[0].id || query.where.updatedAt.getTime() !== row.deliveries[0].updatedAt.getTime() || query.where.status !== row.deliveries[0].status) return { count: 0 };
      row.deliveries[0].status = query.data.status;
      return { count: 1 };
    };
  return { row, updates, reminderUpdates };
}

function remove(body, account = "account-a") {
  return DELETE(new Request("http://localhost/api/assistant/reminders/reminder-a", {
    method: "DELETE", headers: { "Content-Type": "application/json", "X-Karma-Account": account }, body: JSON.stringify(body),
  }), { params: Promise.resolve({ reminderId: "reminder-a" }) });
}

const input = (changes = {}) => ({ deviceId, notificationIds: [101, 102, 103], scheduledAt, repeatDays: "1,3", ...changes });

test("reminder cancellation rejects stale schedule or notification snapshots before writes", async () => {
  const f = fixture();
  assert.equal((await remove(input({ notificationIds: [101, 102, 104] }))).status, 409);
  assert.equal((await remove(input({ scheduledAt: "2026-12-30T11:00:00.000Z" }))).status, 409);
  assert.equal((await remove(input({ repeatDays: "2,4" }))).status, 409);
  assert.equal(f.updates.length, 0);assert.equal(f.reminderUpdates.length, 0);assert.equal(f.row.deliveries[0].status, "scheduled");
});

test("reminder cancellation compare-and-swap is account/device scoped and preserves other-device schedules", async () => {
  const f = fixture({ otherDelivery: true });
  const response = await remove(input({ notificationIds: [103, 102, 101] }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { cancelled: true, notificationId: 101, notificationIds: [101, 102, 103], localOnly: true });
  assert.equal(f.row.deliveries[0].status, "cancelled");assert.equal(f.row.status, "SCHEDULED");assert.equal(f.reminderUpdates.length, 0);
  assert.deepEqual(f.updates[0].where, { id: "delivery-a", status: "scheduled", updatedAt: new Date("2026-12-28T09:00:00.000Z") });
  assert.equal((await remove(input(), "other-account")).status, 403);
});

test("reminder cancellation is replay safe and reports a concurrent delivery change", async () => {
  const alreadyCancelled = fixture({ status: "cancelled" });
  const replay = await remove(input());assert.equal(replay.status, 200);assert.equal(alreadyCancelled.updates.length, 0);
  const raced = fixture({ casSucceeds: false });
  assert.equal((await remove(input())).status, 409);assert.equal(raced.reminderUpdates.length, 0);assert.equal(raced.row.status, "SCHEDULED");
});

test("reminder cancellation request rejects malformed expected notification IDs", async () => {
  const f = fixture();
  assert.equal((await remove(input({ notificationIds: [101, 101] }))).status, 400);
  assert.equal((await remove(input({ notificationIds: [0] }))).status, 400);
  assert.equal(f.updates.length, 0);
});
