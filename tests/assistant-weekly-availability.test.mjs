import test from "node:test";
import assert from "node:assert/strict";
import { expandWeeklyAvailability, validateWeeklyAvailabilityProfile } from "../src/lib/assistant/weeklyAvailability.ts";

const profile = overrides => ({ version: 1, timeZone: "Asia/Kolkata", weeklyWindows: [], dateOverrides: [], ...overrides });

test("weekly availability expands each local weekday window into stable UTC intervals", () => {
  const saved = profile({ weeklyWindows: [{ days: [1, 3, 5], start: "09:00", end: "11:30" }] });
  const result = expandWeeklyAvailability(saved, new Date("2026-12-06T18:30:00.000Z"), 3);
  assert.deepEqual(result, [
    { start: "2026-12-07T03:30:00.000Z", end: "2026-12-07T06:00:00.000Z" },
    { start: "2026-12-09T03:30:00.000Z", end: "2026-12-09T06:00:00.000Z" },
  ]);
});

test("date overrides can block a holiday or replace its normal weekly windows", () => {
  const saved = profile({
    weeklyWindows: [{ days: [1], start: "09:00", end: "11:00" }],
    dateOverrides: [
      { date: "2026-12-07", windows: [] },
      { date: "2026-12-08", windows: [{ start: "14:00", end: "16:00" }] },
    ],
  });
  const result = expandWeeklyAvailability(saved, new Date("2026-12-06T18:30:00.000Z"), 3);
  assert.deepEqual(result, [{ start: "2026-12-08T08:30:00.000Z", end: "2026-12-08T10:30:00.000Z" }]);
});

test("overnight windows cross midnight safely and stop before an exception day", () => {
  const regular = profile({ weeklyWindows: [{ days: [1], start: "22:00", end: "02:00" }] });
  assert.deepEqual(expandWeeklyAvailability(regular, new Date("2026-12-07T12:00:00.000Z"), 2), [
    { start: "2026-12-07T16:30:00.000Z", end: "2026-12-07T20:30:00.000Z" },
  ]);
  const blocked = profile({ ...regular, dateOverrides: [{ date: "2026-12-08", windows: [] }] });
  assert.deepEqual(expandWeeklyAvailability(blocked, new Date("2026-12-07T12:00:00.000Z"), 2), []);
});

test("weekly windows preserve their local clock across a daylight-saving change", () => {
  const saved = profile({ timeZone: "America/New_York", weeklyWindows: [{ days: [1], start: "10:00", end: "11:00" }] });
  const result = expandWeeklyAvailability(saved, new Date("2026-03-02T00:00:00.000Z"), 9);
  assert.deepEqual(result.map(window => window.start), ["2026-03-02T15:00:00.000Z", "2026-03-09T14:00:00.000Z"]);
});

test("invalid profiles, horizons and overlapping expansions fail closed", () => {
  assert.equal(validateWeeklyAvailabilityProfile(profile({ weeklyWindows: [{ days: [1], start: "9:00", end: "10:00" }] })), null);
  assert.equal(validateWeeklyAvailabilityProfile(profile({ dateOverrides: [{ date: "2026-02-30", windows: [] }] })), null);
  assert.throws(() => expandWeeklyAvailability(profile(), new Date(), 32), /1–31 days/);
  const overlap = profile({ weeklyWindows: [
    { days: [1], start: "09:00", end: "11:00" },
    { days: [1], start: "10:00", end: "12:00" },
  ] });
  assert.throws(() => expandWeeklyAvailability(overlap, new Date("2026-12-06T18:30:00.000Z"), 1), /overlap/);
});
