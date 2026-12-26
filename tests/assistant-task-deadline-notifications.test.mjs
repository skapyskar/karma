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

const { buildDeadlineAlerts, reconcileTaskDeadlineAlerts, DEFAULT_DEADLINE_ALERT_SETTINGS } = await import("../src/lib/assistant/taskDeadlineNotifications.ts");

test("reconciliation removes delivered alerts for tasks no longer eligible without touching unrelated notifications", async () => {
  const removed = [];
  const cancelled = [];
  const delivered = [
    { id: 2100000010, extra: { skarDeadlineAlert: true, skarAccountId: "acct-a", skarTaskId: "completed-task" } },
    { id: 2100000011, extra: { skarDeadlineAlert: true, skarAccountId: "acct-b", skarTaskId: "other-account-task" } },
    { id: 44, extra: { reminderId: "unrelated-reminder" } },
  ];
  const notifications = {
    getPending: async () => ({ notifications: [] }),
    cancel: async options => { cancelled.push(...options.notifications.map(item => item.id)); },
    checkPermissions: async () => ({ display: "granted" }),
    getDeliveredNotifications: async () => ({ notifications: delivered }),
    removeDeliveredNotificationsById: async options => { removed.push(...options.ids); },
    schedule: async () => {},
  };
  const storage = { getItem: () => "[]", setItem: () => {}, removeItem: () => {} };
  const result = await reconcileTaskDeadlineAlerts("acct-a", [], { ...DEFAULT_DEADLINE_ALERT_SETTINGS, enabled: true },
    { isNative: true, notifications, storage });

  assert.equal(result.ok, true);
  assert.equal(result.cancelled, 2);
  assert.deepEqual(removed, [2100000010, 2100000011]);
  assert.deepEqual(cancelled, []);
  assert.equal(delivered.some(item => item.id === 44), true);
});

test("stale delivered deadline alerts are still cleaned when pending notification lookup fails", async () => {
  const removed = [];
  const notifications = {
    getPending: async () => { throw new Error("pending notification query failed"); },
    cancel: async () => { throw new Error("unreachable"); },
    checkPermissions: async () => ({ display: "granted" }),
    getDeliveredNotifications: async () => ({ notifications: [
      { id: 2100000091, extra: { skarDeadlineAlert: true, skarAccountId: "acct-a", skarTaskId: "completed-task" } },
      { id: 2100000092, extra: { skarDeadlineAlert: true, skarAccountId: "acct-b", skarTaskId: "other-account-task" } },
      { id: 44, extra: { reminderId: "unrelated-reminder" } },
    ] }),
    removeDeliveredNotificationsById: async options => { removed.push(...options.ids); },
    schedule: async () => assert.fail("reconciliation must not schedule when pending state is unavailable"),
  };
  const storage = { getItem: () => "[]", setItem: () => {}, removeItem: () => {} };
  const result = await reconcileTaskDeadlineAlerts("acct-a", [], { ...DEFAULT_DEADLINE_ALERT_SETTINGS, enabled: true },
    { isNative: true, notifications, storage });

  assert.equal(result.ok, false);
  assert.equal(result.cancelled, 2);
  assert.deepEqual(removed, [2100000091, 2100000092]);
});

test("delivered deadline cleanup continues when cancelling a stale pending alert fails", async () => {
  const removed = [];
  const notifications = {
    getPending: async () => ({ notifications: [
      { id: 21, extra: { skarDeadlineAlert: true, skarAccountId: "acct-b", skarTaskId: "old-task" } },
    ] }),
    cancel: async () => { throw new Error("pending cancellation failed"); },
    checkPermissions: async () => ({ display: "granted" }),
    getDeliveredNotifications: async () => ({ notifications: [
      { id: 22, extra: { skarDeadlineAlert: true, skarAccountId: "acct-b", skarTaskId: "old-task" } },
    ] }),
    removeDeliveredNotificationsById: async options => { removed.push(...options.ids); },
    schedule: async () => assert.fail("reconciliation must not schedule while stale pending state remains"),
  };
  const storage = { getItem: () => "[]", setItem: () => {}, removeItem: () => {} };
  const result = await reconcileTaskDeadlineAlerts("acct-a", [], { ...DEFAULT_DEADLINE_ALERT_SETTINGS, enabled: true },
    { isNative: true, notifications, storage });

  assert.equal(result.ok, false);
  assert.equal(result.cancelled, 1);
  assert.deepEqual(removed, [22]);
});

test("revoked notification permission cancels Skar alerts once and dismisses its delivered alerts", async () => {
  const cancelled = [];
  const removed = [];
  const notifications = {
    getPending: async () => ({ notifications: [
      { id: 21, extra: { skarDeadlineAlert: true, skarAccountId: "acct-a" } },
      { id: 22, extra: { skarDeadlineAlert: true, skarAccountId: "acct-b" } },
      { id: 23, extra: { reminderId: "unrelated-reminder" } },
    ] }),
    cancel: async options => { cancelled.push(...options.notifications.map(item => item.id)); },
    checkPermissions: async () => ({ display: "denied" }),
    getDeliveredNotifications: async () => ({ notifications: [
      { id: 24, extra: { skarDeadlineAlert: true, skarAccountId: "acct-a" } },
      { id: 25, extra: { skarDeadlineAlert: true, skarAccountId: "acct-b" } },
      { id: 26, extra: { reminderId: "unrelated-reminder" } },
    ] }),
    removeDeliveredNotificationsById: async options => { removed.push(...options.ids); },
    schedule: async () => assert.fail("notifications must not be scheduled without permission"),
  };
  const storage = { getItem: () => "[]", setItem: () => {}, removeItem: () => {} };
  const result = await reconcileTaskDeadlineAlerts("acct-a", [], { ...DEFAULT_DEADLINE_ALERT_SETTINGS, enabled: true },
    { isNative: true, notifications, storage });

  assert.equal(result.ok, false);
  assert.equal(result.cancelled, 4);
  assert.deepEqual(cancelled, [21, 22]);
  assert.deepEqual(removed, [24, 25]);
});

test("rescheduling a task dismisses its old delivered alert and installs alerts for the new deadline", async () => {
  const removed = [];
  const scheduled = [];
  const notifications = {
    getPending: async () => ({ notifications: [] }),
    cancel: async () => {},
    checkPermissions: async () => ({ display: "granted" }),
    getDeliveredNotifications: async () => ({ notifications: [
      { id: 50, extra: { skarDeadlineAlert: true, skarAccountId: "acct-a", skarTaskId: "task-a" } },
    ] }),
    removeDeliveredNotificationsById: async options => { removed.push(...options.ids); },
    schedule: async options => { scheduled.push(...options.notifications); },
  };
  const storage = { getItem: () => "[]", setItem: () => {}, removeItem: () => {} };
  const result = await reconcileTaskDeadlineAlerts("acct-a", [{ id: "task-a", title: "Submit lab", deadlineTime: new Date(Date.now() + 3 * 60 * 60_000) }],
    { ...DEFAULT_DEADLINE_ALERT_SETTINGS, enabled: true, quietHoursStart: "00:00", quietHoursEnd: "00:00" },
    { isNative: true, notifications, storage });

  assert.equal(result.ok, true);
  assert.equal(result.cancelled, 1);
  assert.deepEqual(removed, [50]);
  assert.equal(scheduled.length, 2);
  assert.ok(scheduled.every(item => item.extra.skarTaskId === "task-a"));
});

test("deadline alerts are opt-in and omit completed, skipped, and undated tasks", () => {
  const now = Date.parse("2026-12-10T08:00:00Z");
  const tasks = [
    { id: "open", title: "Submit lab", deadlineTime: "2026-12-10T10:00:00Z" },
    { id: "done", title: "Already done", deadlineTime: "2026-12-10T10:00:00Z", isCompleted: true },
    { id: "skip", title: "Skipped", deadline: "2026-12-10", isSkipped: true },
    { id: "none", title: "No date" },
  ];
  assert.deepEqual(buildDeadlineAlerts({ accountId: "acct", tasks, settings: DEFAULT_DEADLINE_ALERT_SETTINGS, now }), []);
  const alerts = buildDeadlineAlerts({ accountId: "acct", tasks, settings: { ...DEFAULT_DEADLINE_ALERT_SETTINGS, enabled: true }, now });
  assert.deepEqual(alerts.map(item => [item.taskId, item.leadMinutes, item.at.toISOString()]), [
    ["open", 60, "2026-12-10T09:00:00.000Z"], ["open", 15, "2026-12-10T09:45:00.000Z"],
  ]);
});

test("date-only deadlines use the end of the account-local calendar day", () => {
  const alerts = buildDeadlineAlerts({ accountId: "acct", now: Date.parse("2026-12-10T06:00:00Z"),
    tasks: [{ id: "d", title: "Due today", deadline: "2026-12-11" }],
    settings: { ...DEFAULT_DEADLINE_ALERT_SETTINGS, enabled: true, leadMinutes: [60], timeZone: "Asia/Kolkata", quietHoursStart: "00:00", quietHoursEnd: "00:00" } });
  assert.equal(alerts[0].at.toISOString(), "2026-12-11T17:29:00.000Z");
});

test("quiet hours shift a scheduled alert to their end without crossing the deadline", () => {
  const alerts = buildDeadlineAlerts({ accountId: "acct", now: Date.parse("2026-12-09T20:00:00Z"),
    tasks: [{ id: "d", title: "Morning review", deadlineTime: "2026-12-10T02:00:00Z" }],
    settings: { ...DEFAULT_DEADLINE_ALERT_SETTINGS, enabled: true, leadMinutes: [60], timeZone: "Asia/Kolkata" } });
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].at.toISOString(), "2026-12-10T01:30:00.000Z");
});

test("overdue alerts are one per task/deadline identity and account-scoped", () => {
  const input = { now: Date.parse("2026-12-10T12:00:00Z"), tasks: [{ id: "d", title: "Late task", deadlineTime: "2026-12-10T10:00:00Z" }],
    settings: { ...DEFAULT_DEADLINE_ALERT_SETTINGS, enabled: true, leadMinutes: [], overdue: true, overdueAfterMinutes: 60, timeZone: "UTC", quietHoursStart: "00:00", quietHoursEnd: "00:00" } };
  const first = buildDeadlineAlerts({ ...input, accountId: "acct-a" });
  const repeated = buildDeadlineAlerts({ ...input, accountId: "acct-a" });
  const otherAccount = buildDeadlineAlerts({ ...input, accountId: "acct-b" });
  assert.equal(first.length, 1);
  assert.equal(first[0].kind, "overdue");
  assert.equal(first[0].at.toISOString(), "2026-12-10T12:01:00.000Z");
  assert.equal(first[0].id, repeated[0].id);
  assert.notEqual(first[0].id, otherAccount[0].id);
});
