import test from "node:test";
import assert from "node:assert/strict";
import { parseHabitReminderWorkflow } from "../src/lib/assistant/habitReminderWorkflow.ts";
import { validateNotificationIds, validReviewedScheduleIds, REVIEWED_REMINDER_ID_MIN, REVIEWED_REMINDER_ID_MAX } from "../src/lib/assistant/reminderNotificationIds.ts";

// Pin test instants instead of relying on the runner's local timezone. The
// workflow inputs below explicitly use Asia/Kolkata.
const now = new Date("2026-12-05T06:30:00.000Z");

test("compound habit, recurring reminder, and Sunday exception are parsed into a preview plan", () => {
  const plan = parseHabitReminderWorkflow(
    "create a daily reading habit for 20 minutes, remind me at 8 PM, and skip it this Sunday", now, "Asia/Kolkata",
  );
  assert.deepEqual(plan, {
    title: "reading", durationMinutes: 20, repeatDays: "0,1,2,3,4,5,6",
    reminderAt: "2026-12-05T14:30:00.000Z", reminderTimeZone: "Asia/Kolkata", skipDate: "2026-12-06",
  });
});

test("compound workflow resolves next Sunday and explicit called names", () => {
  const plan = parseHabitReminderWorkflow(
    "Create a daily habit called Reading for 30 minutes and remind me at 7:30 AM and skip it next Sunday", now, "Asia/Kolkata",
  );
  assert.equal(plan?.title, "Reading");
  assert.equal(plan?.durationMinutes, 30);
  assert.equal(plan?.skipDate, "2026-12-06");
  assert.equal(plan?.reminderAt, "2026-12-06T02:00:00.000Z");
});

test("next Sunday said on Sunday means the following week, and reminders use the named timezone", () => {
  const sunday = new Date("2026-12-06T06:30:00.000Z");
  const plan = parseHabitReminderWorkflow(
    "create a daily reading habit, remind me at 8 PM, and skip it next Sunday", sunday, "Asia/Kolkata",
  );
  assert.equal(plan?.skipDate, "2026-12-13");
  assert.equal(plan?.reminderAt, "2026-12-06T14:30:00.000Z");
});

test("ambiguous or incomplete compound requests produce no executable plan", () => {
  for (const text of [
    "create a daily reading habit, remind me at 8, and skip it this Sunday",
    "create a daily reading habit for 0 minutes, remind me at 8 PM, and skip it this Sunday",
    "create a daily reading habit for 20 minutes, remind me at 8 PM, and skip it next month",
    "create a daily reading habit for 20 minutes, remind me at 8 PM, and skip it this Sunday and delete notes",
  ]) assert.equal(parseHabitReminderWorkflow(text, now, "Asia/Kolkata"), null);
});

test("stable notification ID sets are validated without silently replacing malformed IDs", () => {
  assert.equal(validateNotificationIds(Array.from({ length: 8 }, (_, index) => index + 11), 8), true);
  assert.equal(validateNotificationIds([1, 2, 3, 4, 5, 6, 7, 7], 8), false);
  assert.equal(validateNotificationIds([1, 2, 3], 8), false);
  assert.equal(validateNotificationIds([0, 2, 3, 4, 5, 6, 7, 8], 8), false);
  assert.equal(validateNotificationIds([1, 2, 3, 4, 5, 6, 7, 2_147_483_648], 8), false);
});

test("reviewed notification identifiers use their reserved range and reject malformed evidence", () => {
  const min = REVIEWED_REMINDER_ID_MIN, max = REVIEWED_REMINDER_ID_MAX;
  assert.equal(validReviewedScheduleIds([min, min + 1]), true);
  assert.equal(validReviewedScheduleIds([max - 1, max]), true);
  for (const invalid of [null, [min], [min, min], [min - 1, min], [max, max + 1], [min, String(min + 1)], [min, min + 0.5], [min, min + 1, min + 2]]) {
    assert.equal(validReviewedScheduleIds(invalid), false);
  }
});
