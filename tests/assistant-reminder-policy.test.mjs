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

const { parseReminderRequest, validReminderCreate, validOffsetDateTime, reminderTimeAllowed, reminderRequestMatches, validReminderInteraction } = await import("../src/lib/assistant/reminderPolicy.ts");

const now = new Date(2026, 11, 5, 10, 0, 0);
const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;

test("explicit relative reminder times resolve deterministically", () => {
  assert.deepEqual(parseReminderRequest("Remind me to call the dentist in 15 minutes", now, zone), {
    title: "call the dentist", scheduledAt: new Date(now.getTime() + 15 * 60_000).toISOString(), timeZone: zone,
  });
});

test("calendar reminder phrases use local calendar time and next weekday", () => {
  const tomorrow = parseReminderRequest("remind me to submit report tomorrow at 8:30 PM", now, zone);
  assert.equal(tomorrow?.title, "submit report");
  assert.equal(tomorrow?.scheduledAt, new Date(2026, 11, 6, 20, 30).toISOString());
  const friday = parseReminderRequest("remind me to review notes on Friday at 09:00", now, zone);
  assert.equal(friday?.scheduledAt, new Date(2026, 11, 11, 9, 0).toISOString());
});

test("weekly reminder phrases resolve next local occurrence and retain weekday", () => {
  const afterToday = parseReminderRequest("remind me to take medicine every Saturday at 10 AM", now, zone);
  assert.deepEqual(afterToday, {
    title: "take medicine", scheduledAt: new Date(2026, 11, 12, 10, 0).toISOString(), timeZone: zone, repeatDays: "6",
  });
  const beforeToday = parseReminderRequest("remind me every Saturday at 9 PM to review notes", now, zone);
  assert.equal(beforeToday?.title, "review notes");
  assert.equal(beforeToday?.scheduledAt, new Date(2026, 11, 5, 21, 0).toISOString());
  assert.equal(beforeToday?.repeatDays, "6");
  const middleForm = parseReminderRequest("remind me every Monday to take medicine at 8 PM", now, zone);
  assert.equal(middleForm?.title, "take medicine");
  assert.equal(middleForm?.repeatDays, "1");
  assert.equal(parseReminderRequest("remind me to take medicine every Monday at 8", now, zone), null);
});

test("multi-weekday reminder phrases retain sorted weekdays and select the next occurrence", () => {
  const result = parseReminderRequest("remind me to review notes every Monday, Wednesday and Friday at 8 PM", now, zone);
  assert.equal(result?.title, "review notes");
  assert.equal(result?.repeatDays, "1,3,5");
  assert.equal(result?.scheduledAt, new Date(2026, 11, 7, 20, 0).toISOString());
  const prefix = parseReminderRequest("remind me every Monday and Thursday at 7:30 AM to take medicine", now, zone);
  assert.equal(prefix?.title, "take medicine");
  assert.equal(prefix?.repeatDays, "1,4");
  assert.equal(prefix?.scheduledAt, new Date(2026, 11, 7, 7, 30).toISOString());
});

test("ambiguous, past, malformed and non-reminder phrases are not scheduled", () => {
  assert.equal(parseReminderRequest("remind me to take medicine at 8", now, zone), null);
  assert.equal(parseReminderRequest("remind me to do something later", now, zone), null);
  assert.equal(parseReminderRequest("remind me at 7 AM to stretch", now, zone)?.scheduledAt, new Date(2026, 11, 6, 7, 0).toISOString());
  assert.equal(parseReminderRequest("add a reminder in 15 minutes", now, zone), null);
  assert.equal(parseReminderRequest("remind me to do laundry in 600000 minutes", now, zone), null);
});

test("server reminder input and delivery horizon are bounded", () => {
  assert.equal(validReminderCreate({ clientRequestId: "123456789012", title: "Read", scheduledAt: now.toISOString(), timeZone: zone }), true);
  assert.equal(validReminderCreate({ clientRequestId: "short", title: "Read", scheduledAt: now.toISOString(), timeZone: zone }), false);
  assert.equal(validReminderCreate({ clientRequestId: "123456789012", title: "x".repeat(201), scheduledAt: now.toISOString(), timeZone: zone }), false);
  assert.equal(validReminderCreate({ clientRequestId: "123456789012", title: "Read", scheduledAt: now.toISOString(), timeZone: zone, repeatDays: "1" }), true);
  assert.equal(validReminderCreate({ clientRequestId: "123456789012", title: "Read", scheduledAt: now.toISOString(), timeZone: zone, repeatDays: "7" }), false);
  assert.equal(validReminderCreate({ clientRequestId: "123456789012", title: "Read", scheduledAt: now.toISOString(), timeZone: zone, repeatDays: "1,3,5" }), true);
  assert.equal(validReminderCreate({ clientRequestId: "123456789012", title: "Read", scheduledAt: now.toISOString(), timeZone: zone, repeatDays: "1,1" }), false);
  assert.equal(validReminderCreate({ clientRequestId: "123456789012", title: "Read", scheduledAt: now.toISOString(), timeZone: zone, repeatDays: "3,1" }), false);
  assert.equal(reminderTimeAllowed(new Date(now.getTime() + 60_000).toISOString(), now.getTime()), true);
  assert.equal(reminderTimeAllowed(new Date(now.getTime() - 60_000).toISOString(), now.getTime()), false);
});

test("reminder provider timestamps must carry an explicit offset before persistence", () => {
  const withOffset = "2026-12-06T14:30:00+05:30";
  const withoutOffset = "2026-12-06T14:30:00";
  assert.equal(/^(?:\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2}))$/.test(withOffset), true);
  assert.equal(/^(?:\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2}))$/.test(withoutOffset), false);
  assert.equal(validOffsetDateTime(withOffset), true);
  assert.equal(validOffsetDateTime(withoutOffset), false);
  assert.equal(validOffsetDateTime("2026-13-40T14:30:00Z"), false);
  assert.equal(validOffsetDateTime("2026-02-30T14:30:00Z"), false);
  assert.equal(validReminderCreate({ clientRequestId: "123456789012", title: "Read", scheduledAt: withOffset, timeZone: zone }), true);
  assert.equal(validReminderCreate({ clientRequestId: "123456789012", title: "Read", scheduledAt: withoutOffset, timeZone: zone }), false);
});

test("reminder request IDs replay only identical payloads", () => {
  const saved = { title: "Call home", scheduledAt: new Date("2026-12-06T14:30:00.000Z"), timeZone: "Asia/Kolkata", taskId: null, repeatDays: "1" };
  const retry = { title: "Call home", scheduledAt: "2026-12-06T14:30:00+00:00", timeZone: "Asia/Kolkata", repeatDays: "1" };
  assert.equal(reminderRequestMatches(saved, retry), true);
  assert.equal(reminderRequestMatches(saved, { ...retry, title: "Call college" }), false);
  assert.equal(reminderRequestMatches(saved, { ...retry, timeZone: "UTC" }), false);
  assert.equal(reminderRequestMatches(saved, { ...retry, repeatDays: "2" }), false);
  const multiDay = { ...saved, repeatDays: "1,3,5" };
  assert.equal(reminderRequestMatches(multiDay, { ...retry, repeatDays: "1,3,5" }), true);
  assert.equal(reminderRequestMatches(saved, { ...retry, repeatDays: undefined }), false);
});

test("reminder action receipts validate bounded snoozes and permit delayed offline sync", () => {
  const base = { deviceId: "123e4567-e89b-12d3-a456-426614174000", notificationId: 10,
    action: "snoozed", actionAt: new Date(now.getTime()).toISOString(),
    snoozedUntil: new Date(now.getTime() + 10 * 60_000).toISOString() };
  assert.equal(validReminderInteraction(base, now.getTime()), true);
  assert.equal(validReminderInteraction(base, now.getTime() + 20 * 60_000), true);
  assert.equal(validReminderInteraction({ ...base, snoozedUntil: new Date(now.getTime() + 62 * 60_000).toISOString() }, now.getTime()), false);
  assert.equal(validReminderInteraction({ ...base, action: "dismissed", snoozedUntil: undefined }, now.getTime()), true);
  assert.equal(validReminderInteraction({ ...base, notificationId: -1 }, now.getTime()), false);
});
