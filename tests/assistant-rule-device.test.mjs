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

const { cancelStaleRuleNotifications } = await import("../src/lib/assistant/ruleDevice.ts");

test("account switch removes stale pending and delivered rule notifications only", async () => {
  const cancelled = [];
  const removed = [];
  const notifications = {
    getPending: async () => ({ notifications: [
      { id: 11, extra: { skarRuleId: "old-account-rule", skarAccountId: "acct-b" } },
      { id: 12, extra: { skarRuleId: "disabled-rule", skarAccountId: "acct-a" } },
      { id: 13, extra: { skarRuleId: "active-rule", skarAccountId: "acct-a" } },
      { id: 14, extra: { reminderId: "unrelated" } },
    ] }),
    cancel: async options => { cancelled.push(...options.notifications.map(item => item.id)); },
    getDeliveredNotifications: async () => ({ notifications: [
      { id: 21, extra: { skarRuleId: "old-account-rule", skarAccountId: "acct-b" } },
      { id: 22, extra: { skarRuleId: "disabled-rule", skarAccountId: "acct-a" } },
      { id: 23, extra: { skarRuleId: "active-rule", skarAccountId: "acct-a" } },
      { id: 24, extra: { reminderId: "unrelated" } },
    ] }),
    removeDeliveredNotificationsById: async options => { removed.push(...options.ids); },
  };

  await cancelStaleRuleNotifications("acct-a", new Set(["active-rule"]), { isNative: true, notifications });

  assert.deepEqual(cancelled, [11, 12]);
  assert.deepEqual(removed, [21, 22]);
});

test("delivered rule cleanup runs when pending lookup fails", async () => {
  const removed = [];
  const notifications = {
    getPending: async () => { throw new Error("pending query failed"); },
    cancel: async () => assert.fail("pending cancellation must not run after query failure"),
    getDeliveredNotifications: async () => ({ notifications: [
      { id: 31, extra: { skarRuleId: "stale-rule", skarAccountId: "acct-b" } },
    ] }),
    removeDeliveredNotificationsById: async options => { removed.push(...options.ids); },
  };

  await cancelStaleRuleNotifications("acct-a", new Set(), { isNative: true, notifications });

  assert.deepEqual(removed, [31]);
});

test("delivered rule cleanup runs when pending cancellation fails", async () => {
  const removed = [];
  const notifications = {
    getPending: async () => ({ notifications: [
      { id: 41, extra: { skarRuleId: "stale-rule", skarAccountId: "acct-b" } },
    ] }),
    cancel: async () => { throw new Error("pending cancel failed"); },
    getDeliveredNotifications: async () => ({ notifications: [
      { id: 42, extra: { skarRuleId: "stale-rule", skarAccountId: "acct-b" } },
    ] }),
    removeDeliveredNotificationsById: async options => { removed.push(...options.ids); },
  };

  await cancelStaleRuleNotifications("acct-a", new Set(), { isNative: true, notifications });

  assert.deepEqual(removed, [42]);
});

test("rule notification cleanup is disabled on non-native platforms", async () => {
  let called = false;
  const notifications = {
    getPending: async () => { called = true; return { notifications: [] }; },
    cancel: async () => {},
    getDeliveredNotifications: async () => ({ notifications: [] }),
    removeDeliveredNotificationsById: async () => {},
  };

  await cancelStaleRuleNotifications("acct-a", new Set(), { isNative: false, notifications });

  assert.equal(called, false);
});
