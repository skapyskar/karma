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

const { bulkMoveSelection, nextLocalDateStart, shiftTimedTaskToDate } = await import("../src/lib/assistant/bulkTaskMove.ts");

test("bulk selection preserves explicit title and due-today exclusions and reports overdue work", () => {
  const tasks = [
    { id: "move", title: "Networks", type: "DAILY", isCompleted: false, isSkipped: false, deadline: null },
    { id: "dbms", title: "DBMS revision", type: "DAILY", isCompleted: false, isSkipped: false, deadline: null },
    { id: "tonight", title: "Submit lab", type: "DAILY", isCompleted: false, isSkipped: false, deadline: new Date("2026-12-06T00:00:00.000Z") },
    { id: "late", title: "Late report", type: "DAILY", isCompleted: false, isSkipped: false, deadline: new Date("2026-12-05T00:00:00.000Z") },
    { id: "done", title: "Completed", type: "DAILY", isCompleted: true, isSkipped: false, deadline: null },
    { id: "habit", title: "Weekly habit", type: "WEEKLY", isCompleted: false, isSkipped: false, deadline: null },
    { id: "skipped", title: "Skipped occurrence", type: "DAILY", isCompleted: false, isSkipped: true, deadline: null },
  ];
  const result = bulkMoveSelection({ tasks, excludeTitleTerms: ["DBMS"], excludeDueToday: true,
    now: new Date("2026-12-06T12:00:00.000Z"), timeZone: "UTC" });
  assert.deepEqual(result.included.map(task => task.id), ["move"]);
  assert.deepEqual(result.excluded.map(task => [task.id, task.reason]), [
    ["dbms", "excluded-title"], ["tonight", "due-today"], ["late", "past-deadline"],
  ]);
});

test("bulk selection rejects missing exclusions and invalid time zones", () => {
  assert.throws(() => bulkMoveSelection({ tasks: [], excludeTitleTerms: [], excludeDueToday: true,
    now: new Date(), timeZone: "UTC" }), /1 to 10/);
  assert.throws(() => nextLocalDateStart(new Date(), "Not/A-Timezone"));
});

test("tomorrow is computed in the account timezone rather than UTC", () => {
  const tomorrow = nextLocalDateStart(new Date("2026-12-06T00:30:00.000Z"), "Asia/Kolkata");
  assert.equal(tomorrow.toISOString(), "2026-12-06T18:30:00.000Z");
});

test("calendar-day move keeps local wall-clock times across daylight-saving changes", () => {
  const target = nextLocalDateStart(new Date("2027-03-13T17:00:00.000Z"), "America/New_York");
  const shifted = shiftTimedTaskToDate({
    plannedStartTime: new Date("2027-03-13T14:00:00.000Z"),
    plannedEndTime: new Date("2027-03-13T15:30:00.000Z"),
  }, target, "America/New_York");
  assert.deepEqual(shifted, {
    plannedStartTime: "2027-03-14T13:00:00.000Z",
    plannedEndTime: "2027-03-14T14:30:00.000Z",
  });
});
