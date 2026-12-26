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

const { approvalChangesForDisplay, approvalPreviewsForDisplay } = await import("../src/lib/assistant/approvalPresentation.ts");

test("approval card and exported preview retain useful changes but omit IDs and versions", () => {
  const changes = [{ kind: "update", taskId: "private-task-id", version: 7, title: "Tea Time",
    input: { taskId: "private-task-id", expectedVersion: 7, userId: "private-user-id", operationId: "private-operation-id",
      tier: "A", plannedStartTime: "2026-12-20T19:00:00+05:30", timeZone: "Asia/Kolkata" } }];

  const card = approvalChangesForDisplay(changes);
  assert.deepEqual(card, [{ kind: "update", title: "Tea Time", count: null, fields: [
    { field: "tier", value: "A" },
    { field: "plannedStartTime", value: "2026-12-20T19:00:00+05:30" },
    { field: "timeZone", value: "Asia/Kolkata" },
  ] }]);

  const exported = approvalPreviewsForDisplay(changes, "awaiting approval");
  assert.deepEqual(exported, [{ kind: "update", title: "Tea Time", input: {
    tier: "A", plannedStartTime: "2026-12-20T19:00:00+05:30", timeZone: "Asia/Kolkata",
  }, status: "awaiting approval" }]);
  assert.doesNotMatch(JSON.stringify([card, exported]), /private-(?:task|user|operation)-id|expectedVersion|"version"/);
});

test("approval presentation supports delete, timetable, and bounded undo-count previews", () => {
  assert.deepEqual(approvalChangesForDisplay([
    { kind: "delete", taskId: "private-delete-id", title: "Old item", input: { taskId: "private-delete-id" } },
    { kind: "timetable", title: "Class", input: { type: "WEEKLY", start: "2026-12-21T09:00+05:30",
      end: "2026-12-21T10:00+05:30", tier: "A", venue: "SJT423", taskId: "private-class-id" } },
    { kind: "undo_progress", title: "Reading", count: 2, input: { taskId: "private-undo-id" } },
  ]), [
    { kind: "delete", title: "Old item", count: null, fields: [] },
    { kind: "timetable", title: "Class", count: null, fields: [
      { field: "venue", value: "SJT423" }, { field: "type", value: "WEEKLY" }, { field: "tier", value: "A" },
      { field: "start", value: "2026-12-21T09:00+05:30" }, { field: "end", value: "2026-12-21T10:00+05:30" },
    ] },
    { kind: "undo_progress", title: "Reading", count: 2, fields: [] },
  ]);
});
