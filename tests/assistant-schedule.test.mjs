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

const { expandWeeklyOccupancy, planAcrossWindows, planWithinWindow } = await import("../src/lib/assistant/schedule.ts");
const { expandWeeklyAvailability } = await import("../src/lib/assistant/weeklyAvailability.ts");
const { findTimetableConflict } = await import("../src/lib/assistant/timetableConflicts.ts");
const { expandVelloreImport, velloreTimetableContext } = await import("../src/lib/assistant/velloreTimetable.ts");

const instant = value => new Date(value);

test("VTOP import resolves registered Vellore theory, tutorial, and lab slots to exact local times", () => {
  const source = [
    "BCSE301L - Software Engineering\nVL2026270500832 F2+TF2 - SJT423\nRegistered and Approved",
    "BCSE311P - Sensors and Actuator Devices Lab\nVL2026270501812 L29+L30 - SJT516\nRegistered and Approved",
  ].join("\n\n");
  const courses = velloreTimetableContext(source);
  assert.deepEqual(courses[0].periods, [
    { slot: "F2", day: "Monday", start: "15:00", end: "15:50" },
    { slot: "F2", day: "Wednesday", start: "16:00", end: "16:50" },
    { slot: "TF2", day: "Friday", start: "17:00", end: "17:50" },
  ]);
  assert.deepEqual(courses[1].periods, [
    { slot: "L29", day: "Friday", start: "11:40", end: "12:30" },
    { slot: "L30", day: "Friday", start: "12:31", end: "13:20" },
  ]);

  const weekly = expandVelloreImport(courses.slice(0, 1), "WEEKLY", "B", new Map(), undefined,
    new Date("2026-12-14T02:30:00.000Z"));
  assert.deepEqual(weekly.map(item => [item.start, item.end]).sort(), [
    ["2026-12-14T15:00+05:30", "2026-12-14T15:50+05:30"],
    ["2026-12-16T16:00+05:30", "2026-12-16T16:50+05:30"],
    ["2026-12-18T17:00+05:30", "2026-12-18T17:50+05:30"],
  ].sort());
});

test("VTOP import leaves unknown registered slots unresolved instead of inventing a time", () => {
  const courses = velloreTimetableContext("BCSE999L - Unknown Course\nVL2026270509999 Z99 - SJT999\nRegistered and Approved");
  assert.deepEqual(courses[0].periods, [{ slot: "Z99", unresolved: true }]);
  assert.throws(() => expandVelloreImport(courses, "WEEKLY", "B", new Map(), undefined,
    new Date("2026-12-14T02:30:00.000Z")), /Need the Vellore time for BCSE999L slot Z99/);
});

test("planner schedules tasks across daily windows and preserves the single-window API", () => {
  const tasks = [
    { id: "a", title: "Algorithms", tier: "A", deadline: null, allocatedDuration: 60 },
    { id: "b", title: "Networks", tier: "S", deadline: null, allocatedDuration: 45 },
  ];
  const windows = [
    { start: "2026-12-07T09:00:00Z", end: "2026-12-07T10:00:00Z" },
    { start: "2026-12-08T09:00:00Z", end: "2026-12-08T11:00:00Z" },
  ];
  const result = planAcrossWindows(tasks, [], windows, Date.parse("2026-12-07T08:00:00Z"));
  assert.deepEqual(result.proposedSchedule.map(item => item.taskId), ["b", "a"]);
  assert.equal(result.proposedSchedule[0].start, "2026-12-07T09:00:00.000Z");
  assert.equal(result.proposedSchedule[1].start, "2026-12-08T09:00:00.000Z");
  assert.equal(result.unscheduled.length, 0);
  assert.equal(planWithinWindow(tasks, [], windows[0], Date.parse("2026-12-07T08:00:00Z")).window, windows[0]);
});

test("planner respects busy blocks, deadlines, and unscheduled tasks", () => {
  const result = planAcrossWindows([
    { id: "late", title: "Late", tier: "S", deadline: instant("2026-12-07T09:30:00Z"), allocatedDuration: 60 },
    { id: "ok", title: "Available", tier: "A", deadline: null, allocatedDuration: 30 },
  ], [{ start: "2026-12-07T09:00:00Z", end: "2026-12-07T10:00:00Z" }],
  [{ start: "2026-12-07T09:00:00Z", end: "2026-12-07T11:00:00Z" }], Date.parse("2026-12-07T08:00:00Z"));
  assert.deepEqual(result.proposedSchedule.map(item => item.taskId), ["ok"]);
  assert.deepEqual(result.unscheduled.map(item => item.taskId), ["late"]);
});

test("schedule plan combines saved local availability, class commitments, priority, deadlines and task estimates", () => {
  const timeZone = "Asia/Kolkata";
  const windows = expandWeeklyAvailability({ version: 1, timeZone,
    weeklyWindows: [{ days: [1], start: "09:00", end: "13:00" }], dateOverrides: [] },
  new Date("2026-12-06T18:30:00Z"), 1);
  const commitments = expandWeeklyOccupancy([{ plannedStartTime: instant("2026-12-07T04:30:00Z"),
    plannedEndTime: instant("2026-12-07T05:20:00Z"), repeatDays: "1" }], windows, timeZone);
  const result = planAcrossWindows([
    { id: "deadline", title: "Due soon", tier: "B", deadline: instant("2026-12-07T00:00:00Z"), allocatedDuration: 60 },
    { id: "priority", title: "Urgent", tier: "S", deadline: instant("2026-12-07T00:00:00Z"), allocatedDuration: 30 },
  ], commitments, windows, Date.parse("2026-12-07T03:30:00Z"), timeZone);
  assert.deepEqual(result.proposedSchedule.map(slot => [slot.taskId, slot.durationMinutes, slot.start]), [
    ["priority", 30, "2026-12-07T03:30:00.000Z"],
    ["deadline", 60, "2026-12-07T05:20:00.000Z"],
  ]);
  assert.deepEqual(result.focusRecommendations, [
    { taskId: "priority", title: "Urgent", minutes: 30, scheduledStart: "2026-12-07T03:30:00.000Z" },
    { taskId: "deadline", title: "Due soon", minutes: 60, scheduledStart: "2026-12-07T05:20:00.000Z" },
  ]);
  assert.equal(result.unscheduled.length, 0);
});

test("date-only deadlines remain schedulable through the local due day, while exact deadline times stay hard", () => {
  const result = planAcrossWindows([
    { id: "date", title: "Due today", tier: "A", deadline: instant("2026-12-07T00:00:00Z"), allocatedDuration: 60 },
    { id: "time", title: "Due soon", tier: "S", deadline: instant("2026-12-07T00:00:00Z"),
      deadlineTime: instant("2026-12-07T05:00:00Z"), allocatedDuration: 90 },
  ], [], [{ start: "2026-12-07T04:00:00Z", end: "2026-12-07T12:00:00Z" }],
  Date.parse("2026-12-07T04:00:00Z"), "Asia/Kolkata");
  assert.deepEqual(result.proposedSchedule.map(item => item.taskId), ["date"]);
  assert.deepEqual(result.unscheduled.map(item => item.taskId), ["time"]);
});

test("planner rejects invalid or overlapping windows", () => {
  assert.throws(() => planAcrossWindows([], [], [
    { start: "2026-12-07T09:00:00Z", end: "2026-12-07T11:00:00Z" },
    { start: "2026-12-07T10:00:00Z", end: "2026-12-07T12:00:00Z" },
  ]), /cannot overlap/);
  assert.throws(() => planAcrossWindows([], [], [{ start: "bad", end: "2026-12-07T10:00:00Z" }]), /valid/);
});

test("soft time-of-day preference is honored when possible and falls back within hard availability", () => {
  const tasks = [{ id: "a", title: "Read", tier: "A", deadline: null, allocatedDuration: 60 }];
  const windows = [{ start: "2026-12-07T09:00:00Z", end: "2026-12-07T17:00:00Z" }];
  const afternoon = planAcrossWindows(tasks, [], windows, Date.parse("2026-12-07T08:00:00Z"), "UTC", "afternoon");
  assert.equal(afternoon.proposedSchedule[0].start, "2026-12-07T12:00:00.000Z");
  assert.equal(afternoon.proposedSchedule[0].preferenceMatched, true);
  const evening = planAcrossWindows(tasks, [], windows, Date.parse("2026-12-07T08:00:00Z"), "UTC", "evening");
  assert.equal(evening.proposedSchedule[0].start, "2026-12-07T09:00:00.000Z");
  assert.equal(evening.proposedSchedule[0].preferenceMatched, false);
});

test("unscheduled explanations distinguish passed deadlines from commitment and duration conflicts", () => {
  const now = Date.parse("2026-12-07T08:00:00Z");
  const window = [{ start: "2026-12-07T09:00:00Z", end: "2026-12-07T13:00:00Z" }];
  const passed = planAcrossWindows([{ id: "old", title: "Past due", tier: "A", deadline: instant("2026-12-07T07:00:00Z"), allocatedDuration: 30 }], [], window, now);
  assert.match(passed.unscheduled[0].reason, /deadline has passed/i);
  const blocked = planAcrossWindows([{ id: "busy", title: "Blocked", tier: "A", deadline: null, allocatedDuration: 45 }], window, window, now);
  assert.match(blocked.unscheduled[0].reason, /commitments/i);
  const long = planAcrossWindows([{ id: "long", title: "Too long", tier: "A", deadline: null, allocatedDuration: 300 }], [], window, now);
  assert.match(long.unscheduled[0].reason, /shorter than its estimated duration/i);
});

test("weekly recurring timetable blocks expand into matching local weekdays", () => {
  const recurring = [{ plannedStartTime: instant("2026-12-07T10:00:00Z"),
    plannedEndTime: instant("2026-12-07T11:00:00Z"), repeatDays: "1,3" }];
  const windows = [
    { start: "2026-12-07T08:00:00Z", end: "2026-12-07T17:00:00Z" },
    { start: "2026-12-08T08:00:00Z", end: "2026-12-08T17:00:00Z" },
    { start: "2026-12-09T08:00:00Z", end: "2026-12-09T17:00:00Z" },
  ];
  assert.deepEqual(expandWeeklyOccupancy(recurring, windows, "UTC"), [
    { start: "2026-12-07T10:00:00.000Z", end: "2026-12-07T11:00:00.000Z" },
    { start: "2026-12-09T10:00:00.000Z", end: "2026-12-09T11:00:00.000Z" },
  ]);
});

test("weekly expansion keeps wall-clock time across daylight-saving offset changes", () => {
  const recurring = [{ plannedStartTime: instant("2026-03-02T15:00:00Z"),
    plannedEndTime: instant("2026-03-02T16:00:00Z"), repeatDays: "1" }];
  const windows = [
    { start: "2026-03-02T13:00:00Z", end: "2026-03-02T22:00:00Z" },
    { start: "2026-03-09T12:00:00Z", end: "2026-03-09T21:00:00Z" },
  ];
  const slots = expandWeeklyOccupancy(recurring, windows, "America/New_York");
  assert.deepEqual(slots.map(slot => slot.start), ["2026-03-02T15:00:00.000Z", "2026-03-09T14:00:00.000Z"]);
});

test("timetable imports detect same-weekday recurring overlaps and exact duplicates", () => {
  const imported = [{ title: "Networks", type: "WEEKLY", repeatDays: "2",
    plannedStartTime: "2030-01-08T10:00+05:30", plannedEndTime: "2030-01-08T10:50+05:30" }];
  const recurring = { title: "Operating Systems", type: "WEEKLY", repeatDays: "2",
    plannedStartTime: instant("2030-01-07T04:30:00Z"), plannedEndTime: instant("2030-01-07T05:20:00Z") };
  assert.equal(findTimetableConflict(imported, [recurring])?.kind, "overlap");
  assert.equal(findTimetableConflict(imported, [{ ...recurring, repeatDays: "1" }]), null,
    "a recurring class on a different weekday must not conflict");
  assert.equal(findTimetableConflict(imported, [{ ...recurring, title: "Networks" }])?.kind, "duplicate");
});

test("timetable imports detect dated conflicts with existing one-time periods", () => {
  const imported = [{ title: "History", type: "DAILY", repeatDays: null,
    plannedStartTime: "2030-01-07T10:00+05:30", plannedEndTime: "2030-01-07T10:50+05:30" }];
  const existing = { title: "Exam", type: "DAILY", repeatDays: null,
    plannedStartTime: instant("2030-01-07T04:45:00Z"), plannedEndTime: instant("2030-01-07T05:30:00Z") };
  assert.equal(findTimetableConflict(imported, [existing])?.kind, "overlap");
  assert.equal(findTimetableConflict(imported, [{ ...existing, plannedStartTime: instant("2030-01-08T04:45:00Z"),
    plannedEndTime: instant("2030-01-08T05:30:00Z") }]), null,
  "one-time commitments on another calendar date must not conflict");
});
