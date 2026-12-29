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

const { cancelDeviceReminder, cancelOtherAccountReminderNotifications } = await import("../src/lib/assistant/reminderDevice.ts");

function ownedReminderNotification(id, accountId, reminderId) {
  return { id, extra: { skarReminder: true, skarAccountId: accountId, reminderId } };
}

test("device cancellation acts only on exact account/reminder notifications and clears delivered alerts", async () => {
  const previousStorage = globalThis.localStorage;
  const values = new Map([["karma-reminder-device-id", "device-a"]]);
  globalThis.localStorage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
  const cancelled = [], removed = [];
  const notifications = {
    getPending: async () => ({ notifications: [ownedReminderNotification(101, "acct-a", "reminder-a"), ownedReminderNotification(102, "acct-b", "reminder-b")] }),
    cancel: async options => { cancelled.push(...options.notifications.map(item => item.id)); },
    getDeliveredNotifications: async () => ({ notifications: [ownedReminderNotification(103, "acct-a", "reminder-a")] }),
    removeDeliveredNotificationsById: async options => { removed.push(...options.ids); },
  };
  try {
    const result = await cancelDeviceReminder({ accountId: "acct-a", reminderId: "reminder-a", deviceId: "device-a", notificationIds: [101, 103, 104] }, { isNative: true, notifications });
    assert.equal(result, true, "an already-absent ID is a safe idempotent no-op");
    assert.deepEqual(cancelled, [101]);assert.deepEqual(removed, [103]);
    assert.equal(await cancelDeviceReminder({ accountId: "acct-a", reminderId: "reminder-a", deviceId: "device-b", notificationIds: [101] }, { isNative: true, notifications }), false);
  } finally { globalThis.localStorage = previousStorage; }
});

test("device cancellation refuses a notification ID owned by another reminder or account", async () => {
  const previousStorage = globalThis.localStorage;
  const values = new Map([["karma-reminder-device-id", "device-a"]]);
  globalThis.localStorage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
  let cancelCalls = 0;
  const notifications = {
    getPending: async () => ({ notifications: [ownedReminderNotification(201, "acct-b", "reminder-b")] }),
    cancel: async () => { cancelCalls++; },
    getDeliveredNotifications: async () => ({ notifications: [] }),
    removeDeliveredNotificationsById: async () => {},
  };
  try {
    assert.equal(await cancelDeviceReminder({ accountId: "acct-a", reminderId: "reminder-a", deviceId: "device-a", notificationIds: [201] }, { isNative: true, notifications }), false);
    assert.equal(cancelCalls, 0);
  } finally { globalThis.localStorage = previousStorage; }
});

test("account switch removes stale Karma reminders and retains current and unowned notifications", async () => {
  const cancelled = [];
  const removed = [];
  const notifications = {
    getPending: async () => ({ notifications: [
      { id: 11, extra: { skarReminder: true, skarAccountId: "acct-b" } },
      { id: 12, extra: { skarReminder: true, skarAccountId: "acct-a" } },
      { id: 13, extra: { reminderId: "legacy-reminder" } },
      { id: 14, extra: { skarDeadlineAlert: true, skarAccountId: "acct-b" } },
    ] }),
    cancel: async options => { cancelled.push(...options.notifications.map(item => item.id)); },
    getDeliveredNotifications: async () => ({ notifications: [
      { id: 21, extra: { skarReminder: true, skarAccountId: "acct-b" } },
      { id: 22, extra: { skarReminder: true, skarAccountId: "acct-a" } },
      { id: 23, extra: { reminderId: "legacy-reminder" } },
    ] }),
    removeDeliveredNotificationsById: async options => { removed.push(...options.ids); },
  };

  await cancelOtherAccountReminderNotifications("acct-a", { isNative: true, notifications });

  assert.deepEqual(cancelled, [11]);
  assert.deepEqual(removed, [21]);
});

test("delivered reminder cleanup still runs if pending notification lookup fails", async () => {
  const removed = [];
  const notifications = {
    getPending: async () => { throw new Error("pending lookup failed"); },
    cancel: async () => assert.fail("must not cancel without a pending list"),
    getDeliveredNotifications: async () => ({ notifications: [
      { id: 31, extra: { skarReminder: true, skarAccountId: "acct-b" } },
    ] }),
    removeDeliveredNotificationsById: async options => { removed.push(...options.ids); },
  };

  await cancelOtherAccountReminderNotifications("acct-a", { isNative: true, notifications });

  assert.deepEqual(removed, [31]);
});

test("delivered reminder cleanup still runs if pending cancellation fails", async () => {
  const removed = [];
  const notifications = {
    getPending: async () => ({ notifications: [
      { id: 41, extra: { skarReminder: true, skarAccountId: "acct-b" } },
    ] }),
    cancel: async () => { throw new Error("pending cancel failed"); },
    getDeliveredNotifications: async () => ({ notifications: [
      { id: 42, extra: { skarReminder: true, skarAccountId: "acct-b" } },
    ] }),
    removeDeliveredNotificationsById: async options => { removed.push(...options.ids); },
  };

  await cancelOtherAccountReminderNotifications("acct-a", { isNative: true, notifications });

  assert.deepEqual(removed, [42]);
});

test("reminder account cleanup is skipped without an account or on web", async () => {
  let called = false;
  const notifications = {
    getPending: async () => { called = true; return { notifications: [] }; },
    cancel: async () => {},
    getDeliveredNotifications: async () => ({ notifications: [] }),
    removeDeliveredNotificationsById: async () => {},
  };

  await cancelOtherAccountReminderNotifications("", { isNative: true, notifications });
  await cancelOtherAccountReminderNotifications("acct-a", { isNative: false, notifications });

  assert.equal(called, false);
});

test("durable cancellation rechecks account or lease authority across native async boundaries", async () => {
  const previousStorage = globalThis.localStorage;
  globalThis.localStorage = { getItem: () => "device-a", setItem: () => {} };
  const input = { accountId: "acct-a", reminderId: "reminder-a", deviceId: "device-a", notificationIds: [101, 103] };
  try {
    for (const loseAt of ["before", "pending", "delivered", "cancel", "remove"]) {
      let valid = loseAt !== "before";
      const calls = [];
      const lose = stage => { if (loseAt === stage) valid = false; };
      const notifications = {
        getPending: async () => { calls.push("pending"); lose("pending"); return { notifications: [ownedReminderNotification(101, "acct-a", "reminder-a")] }; },
        getDeliveredNotifications: async () => { calls.push("delivered"); lose("delivered"); return { notifications: [ownedReminderNotification(103, "acct-a", "reminder-a")] }; },
        cancel: async () => { calls.push("cancel"); lose("cancel"); },
        removeDeliveredNotificationsById: async () => { calls.push("remove"); lose("remove"); },
      };
      assert.equal(await cancelDeviceReminder(input, { isNative: true, notifications, current: () => valid }), false, loseAt);
      const expected = ["pending", "delivered", "cancel", "remove"];
      assert.deepEqual(calls, loseAt === "before" ? [] : expected.slice(0, expected.indexOf(loseAt) + 1), loseAt);
    }
  } finally { globalThis.localStorage = previousStorage; }
});
