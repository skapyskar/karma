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

const { calendarDateInput, calendarDateKeyInTimeZone, calendarAnchorsInTimeZone, calendarDaysBetween, dayLogKey } = await import("../src/lib/dates.ts");
const { localCalendarDateStart } = await import("../src/lib/assistant/taskSearch.ts");

test("client calendar dates stay on the intended local day when queued for sync", () => {
  const originalTimeZone = process.env.TZ;
  process.env.TZ = "Asia/Kolkata";
  try {
    const localMidnight = new Date("2026-12-06T18:30:00.000Z");
    assert.equal(localMidnight.toISOString(), "2026-12-06T18:30:00.000Z");
    assert.equal(calendarDateInput(localMidnight), "2026-12-07");
    const queuedServerDate = new Date(`${calendarDateInput(localMidnight)}T12:00:00`);
    const start = localCalendarDateStart(new Date("2026-12-07T04:00:00.000Z"), "Asia/Kolkata");
    const end = localCalendarDateStart(new Date("2026-12-07T04:00:00.000Z"), "Asia/Kolkata", 1);
    assert.ok(queuedServerDate >= start && queuedServerDate < end,
      "An offline-created Dec 7 item remains inside the assistant's Dec 7 date-only query range.");
    assert.equal(calendarDateInput("2026-12-08"), "2026-12-08");
    assert.equal(calendarDateInput(null), null);
    assert.equal(calendarDateInput(new Date("invalid")), null);
  } finally {
    if (originalTimeZone === undefined) delete process.env.TZ;
    else process.env.TZ = originalTimeZone;
  }
});

test("account-local date boundaries and date arithmetic do not depend on the server timezone", () => {
  const instant = new Date("2026-12-13T19:00:00.000Z");
  assert.equal(calendarDateKeyInTimeZone(instant, "Asia/Kolkata"), "2026-12-14");
  assert.equal(calendarDateKeyInTimeZone(instant, "UTC"), "2026-12-13");
  assert.equal(calendarDaysBetween("2026-12-13", "2026-12-14"), 1);
  assert.equal(calendarDaysBetween("2026-12-14", "2026-12-13"), -1);
  assert.throws(() => calendarDaysBetween("2026-02-30", "2026-03-02"), /calendar date/i);
  assert.throws(() => calendarDateKeyInTimeZone(instant, "Not/A_Time_Zone"), /time zone/i);
});

test("DayLog calendar keys preserve PostgreSQL DATE and local-midnight representations", () => {
  const originalTimeZone = process.env.TZ;
  process.env.TZ = "Asia/Kolkata";
  try {
    assert.equal(dayLogKey(new Date("2026-12-14T00:00:00.000Z")), "2026-12-14",
      "Prisma's UTC-midnight representation of PostgreSQL DATE must not advance a day");
    assert.equal(dayLogKey(new Date("2026-12-13T18:30:00.000Z")), "2026-12-14",
      "server-local midnight must retain its calendar date");
  } finally {
    if (originalTimeZone === undefined) delete process.env.TZ;
    else process.env.TZ = originalTimeZone;
  }
});

test("relative calendar anchors use the request timezone across midnight and year boundaries", () => {
  const instant = new Date("2026-12-31T19:00:00.000Z");
  const kolkata = calendarAnchorsInTimeZone(instant, "Asia/Kolkata");
  assert.deepEqual(kolkata.yesterday, { date: "2026-12-31", weekday: "Thursday" });
  assert.deepEqual(kolkata.today, { date: "2027-01-01", weekday: "Friday" });
  assert.deepEqual(kolkata.tomorrow, { date: "2027-01-02", weekday: "Saturday" });
  assert.deepEqual(kolkata.nextSevenDays.at(-1), { date: "2027-01-08", weekday: "Friday" });
  assert.deepEqual(calendarAnchorsInTimeZone(instant, "UTC").today, { date: "2026-12-31", weekday: "Thursday" });
  assert.throws(() => calendarAnchorsInTimeZone(instant, "Not/A_Time_Zone"), /time zone/i);
});

test("relative anchors advance calendar days over a DST spring transition independently of server time zone", () => {
  const instant = new Date("2026-03-08T04:30:00.000Z");
  const anchors = calendarAnchorsInTimeZone(instant, "America/New_York");
  assert.deepEqual(anchors.today, { date: "2026-03-07", weekday: "Saturday" });
  assert.deepEqual(anchors.tomorrow, { date: "2026-03-08", weekday: "Sunday" });
  assert.deepEqual(anchors.nextSevenDays.map(entry => entry.date), [
    "2026-03-08", "2026-03-09", "2026-03-10", "2026-03-11", "2026-03-12", "2026-03-13", "2026-03-14",
  ]);
  assert.deepEqual(anchors.nextSevenDays[1], { date: "2026-03-09", weekday: "Monday" });
});
