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

const { cancelOtherAccountReminderNotifications } = await import("../src/lib/assistant/reminderDevice.ts");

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
