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

const { buildContextualSuggestion } = await import("../src/lib/assistant/contextualAssistance.ts");
const { cancelOtherAccountContextSuggestions } = await import("../src/lib/assistant/contextualAssistanceDevice.ts");

test("account switch removes pending and delivered Skar suggestions from other accounts only", async () => {
  const cancelled = [];
  const removed = [];
  const notifications = {
    getPending: async () => ({ notifications: [
      { id: 31, extra: { skarContextSuggestion: true, skarAccountId: "acct-b" } },
      { id: 32, extra: { skarContextSuggestion: true, skarAccountId: "acct-a" } },
      { id: 33, extra: { skarDeadlineAlert: true, skarAccountId: "acct-b" } },
    ] }),
    cancel: async options => { cancelled.push(...options.notifications.map(item => item.id)); },
    getDeliveredNotifications: async () => ({ notifications: [
      { id: 41, extra: { skarContextSuggestion: true, skarAccountId: "acct-b" } },
      { id: 42, extra: { skarContextSuggestion: true, skarAccountId: "acct-a" } },
      { id: 43, extra: { skarDeadlineAlert: true, skarAccountId: "acct-b" } },
    ] }),
    removeDeliveredNotificationsById: async options => { removed.push(...options.ids); },
  };

  await cancelOtherAccountContextSuggestions("acct-a", { isNative: true, notifications });

  assert.deepEqual(cancelled, [31]);
  assert.deepEqual(removed, [41]);
});

test("delivered account cleanup still runs when pending notification cleanup fails", async () => {
  const removed = [];
  const notifications = {
    getPending: async () => { throw new Error("pending notification query failed"); },
    cancel: async () => { throw new Error("unreachable"); },
    getDeliveredNotifications: async () => ({ notifications: [
      { id: 51, extra: { skarContextSuggestion: true, skarAccountId: "acct-b" } },
    ] }),
    removeDeliveredNotificationsById: async options => { removed.push(...options.ids); },
  };

  await cancelOtherAccountContextSuggestions("acct-a", { isNative: true, notifications });

  assert.deepEqual(removed, [51]);
});

test("Focus completion suggests a short next step without applying it", () => {
  const suggestion = buildContextualSuggestion({ event: "focus-completed", now: Date.parse("2026-12-10T10:00:00Z"), timeZone: "UTC", focusTaskId: "a", tasks: [
    { id: "a", title: "Current", tier: "S", deadline: null, allocatedDuration: 30 },
    { id: "b", title: "Next task", tier: "A", deadline: null, allocatedDuration: 45 },
  ] });
  assert.match(suggestion.body, /take a short break/i);
  assert.match(suggestion.body, /Next task for about 45 minutes/);
  assert.match(suggestion.key, /focus-completed/);
});

test("suggestion dedupe key uses the account-local calendar day across UTC midnight", () => {
  const tasks = [
    { id: "current", title: "Current", tier: "S", deadline: null },
    { id: "next", title: "Next task", tier: "A", deadline: null },
  ];
  const first = buildContextualSuggestion({ event: "focus-completed", now: Date.parse("2026-12-10T20:00:00Z"),
    timeZone: "Asia/Kolkata", focusTaskId: "current", tasks });
  const second = buildContextualSuggestion({ event: "focus-completed", now: Date.parse("2026-12-11T17:00:00Z"),
    timeZone: "Asia/Kolkata", focusTaskId: "current", tasks });
  assert.equal(first.key, second.key, "Both instants fall on December 11 in Asia/Kolkata.");
});

test("sync suggests an upcoming commitment and its suggestion is read-only", () => {
  const suggestion = buildContextualSuggestion({ event: "sync", now: Date.parse("2026-12-10T10:00:00Z"), timeZone: "UTC", tasks: [
    { id: "class", title: "Lab class", tier: "B", deadline: null, plannedStartTime: "2026-12-10T10:20:00Z" },
  ] });
  assert.equal(suggestion.title, "Coming up soon");
  assert.match(suggestion.body, /get ready/i);
});

test("sync prefers overdue work, then proposes only a feasible gap before a commitment", () => {
  const overdue = buildContextualSuggestion({ event: "sync", now: Date.parse("2026-12-10T10:00:00Z"), timeZone: "UTC", tasks: [
    { id: "late", title: "Late report", tier: "A", deadlineTime: "2026-12-10T09:00:00Z" },
    { id: "class", title: "Lab class", tier: "B", deadline: null, plannedStartTime: "2026-12-10T10:20:00Z" },
  ] });
  assert.equal(overdue.title, "A task may need attention");
  assert.match(overdue.body, /review or reschedule/i);
  const gap = buildContextualSuggestion({ event: "sync", now: Date.parse("2026-12-10T10:00:00Z"), timeZone: "UTC", tasks: [
    { id: "prep", title: "Prepare notes", tier: "S", deadline: null, allocatedDuration: 30 },
    { id: "class", title: "Lab class", tier: "B", deadline: null, plannedStartTime: "2026-12-10T11:00:00Z" },
  ] });
  assert.equal(gap.title, "A useful opening");
  assert.match(gap.body, /Prepare notes/);
});

test("completed tasks and incompatible windows never produce a suggestion", () => {
  assert.equal(buildContextualSuggestion({ event: "focus-completed", timeZone: "UTC", focusTaskId: "done", tasks: [
    { id: "done", title: "Done", tier: "S", deadline: null, isCompleted: true },
  ] }), null);
  assert.equal(buildContextualSuggestion({ event: "sync", now: Date.parse("2026-12-10T10:00:00Z"), timeZone: "UTC", tasks: [
    { id: "prep", title: "Prepare notes", tier: "A", deadline: null, allocatedDuration: 30 },
    { id: "class", title: "Lab class", tier: "B", deadline: null, plannedStartTime: "2026-12-10T10:35:00Z" },
  ] }), null);
});
