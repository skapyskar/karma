import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(".") && !specifier.endsWith(".ts") && context.parentURL) {
      const candidate = fileURLToPath(new URL(`${specifier}.ts`, context.parentURL));
      if (existsSync(candidate)) return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
});

const { approvedChangeReceipt, approvedTimetableReceipt, assistantOperationFingerprint, assistantOperationId, CONFIRMED_ASSISTANT_ACTION_TOOLS } = await import("../src/lib/assistant/operationReceipt.ts");

test("assistant operation IDs are fixed-size and stable for one request/tool position", () => {
  const id = assistantOperationId("request-12345678", "openai", 1, 0);
  assert.equal(id, assistantOperationId("request-12345678", "openai", 1, 0));
  assert.match(id, /^[a-f0-9]{64}$/);
  assert.notEqual(id, assistantOperationId("request-12345678", "openai", 1, 1));
  assert.notEqual(id, assistantOperationId("request-12345678", "openai", 2, 0));
});

test("operation fingerprints ignore object key order but detect changed arguments", () => {
  assert.equal(assistantOperationFingerprint("create_task", { title: "Read", tier: "A" }),
    assistantOperationFingerprint("create_task", { tier: "A", title: "Read" }));
  assert.notEqual(assistantOperationFingerprint("create_task", { title: "Read", tier: "A" }),
    assistantOperationFingerprint("create_task", { title: "Read", tier: "S" }));
});

test("receipt allow-list excludes proposals until their changes commit", () => {
  assert.deepEqual(CONFIRMED_ASSISTANT_ACTION_TOOLS,
    ["create_task", "duplicate_task", "create_proactive_rule", "set_routine_enabled", "set_proactive_rule_enabled", "set_ai_chat_provider", "set_reply_autoplay",
      "complete_task", "set_habit_occurrence", "create_reminder", "approved", "approved_timetable"]);
  assert.equal(CONFIRMED_ASSISTANT_ACTION_TOOLS.includes("pending_approval"), false);
  assert.equal(CONFIRMED_ASSISTANT_ACTION_TOOLS.includes("pending_timetable"), false);
  for (const proposal of ["preview_reminder_cancel", "preview_routine_delete", "preview_routine_update", "propose_availability_days"]) {
    assert.equal(CONFIRMED_ASSISTANT_ACTION_TOOLS.includes(proposal), false, proposal);
  }
});

test("approved receipts summarize only confirmed user-facing fields and never expose task IDs", () => {
  assert.deepEqual(approvedChangeReceipt({ changes: [{ kind: "update", taskId: "private-id", title: "Read notes",
    input: { tier: "S", taskId: "private-id", userId: "private-user", version: 3 } }] }),
  [{ title: "Read notes", kind: "update", fields: [{ field: "tier", value: "S" }] }]);
  assert.deepEqual(approvedChangeReceipt({ changes: [{ kind: "update", input: { taskId: "private-id" } }] }),
    [{ title: null, kind: "update", fields: [] }]);
  assert.deepEqual(approvedChangeReceipt(null), []);
});

test("approved timetable receipts summarize created schedule entries without exposing identifiers", () => {
  assert.deepEqual(approvedTimetableReceipt([
    { title: "Algorithms", type: "WEEKLY", tier: "A", category: "ACADEMICS", venue: "Room 12",
      plannedStartTime: "2026-12-14T09:00:00+05:30", plannedEndTime: "2026-12-14T10:00:00+05:30",
      repeatDays: "1", id: "private-id", userId: "private-user" },
  ]), [{ title: "Algorithms", kind: "create", fields: [
    { field: "venue", value: "Room 12" }, { field: "type", value: "WEEKLY" }, { field: "tier", value: "A" },
    { field: "category", value: "ACADEMICS" }, { field: "plannedStartTime", value: "2026-12-14T09:00:00+05:30" },
    { field: "plannedEndTime", value: "2026-12-14T10:00:00+05:30" }, { field: "repeatDays", value: "1" },
  ] }]);
  assert.deepEqual(approvedTimetableReceipt({ tasks: [] }), []);
  assert.equal(approvedTimetableReceipt(Array.from({ length: 61 }, (_, index) => ({ title: `Task ${index}` }))).length, 60);
});
