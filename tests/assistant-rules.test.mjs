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

const { evaluateAssistantRule, validateAssistantRule } = await import("../src/lib/assistant/rulePolicy.ts");
const { assistantRuleDefinitionForCommand, explicitProactiveRuleCreateIntent, parseAssistantRuleCommand } = await import("../src/lib/assistant/ruleCommands.ts");
const { createTodayBriefing, renderAssistantRuleBody, TODAY_BRIEFING_TOKEN } = await import("../src/lib/assistant/dailyBriefing.ts");
const base = { name: "Morning briefing", triggerType: "DAY_START", notificationTitle: "Good morning", notificationBody: "Review your tasks",
  timeZone: "Asia/Kolkata", triggerTime: "08:00", weekdays: [1, 2, 3, 4, 5], quietHoursStart: "22:00", quietHoursEnd: "07:00", maxPerDay: 1, expiresAt: null };

test("rule validation accepts a bounded weekday briefing and focus event notifications", () => {
  assert.equal(validateAssistantRule(base).valid, true);
  const focus = validateAssistantRule({ ...base, name: "Focus wrap-up", triggerType: "FOCUS_ENDED", triggerTime: null, weekdays: [] });
  assert.equal(focus.valid, true);
  assert.equal(focus.definition.triggerTime, null);
  const focusStart = validateAssistantRule({ ...base, name: "Focus start", triggerType: "FOCUS_STARTED", triggerTime: null, weekdays: [] });
  assert.equal(focusStart.valid, true);
  assert.equal(validateAssistantRule({ ...base, name: "Evening review", triggerType: "DAY_END", triggerTime: "20:00", weekdays: [0, 1, 2, 3, 4, 5, 6] }).valid, true);
  assert.equal(validateAssistantRule({ ...base, name: "Weekly review", triggerType: "WEEK_REVIEW", triggerTime: "18:00", weekdays: [0] }).valid, true);
});

test("rule validation rejects unknown fields, malformed schedules, timezone, weekdays and expiry", () => {
  assert.match(validateAssistantRule({ ...base, execute: "delete all" }).error, /unsupported/);
  assert.match(validateAssistantRule({ ...base, triggerTime: "25:91" }).error, /valid local time/);
  assert.match(validateAssistantRule({ ...base, timeZone: "Mars/Olympus" }).error, /IANA/);
  assert.match(validateAssistantRule({ ...base, weekdays: [1, 1] }).error, /unique weekdays/);
  assert.match(validateAssistantRule({ ...base, quietHoursStart: "22:00", quietHoursEnd: "22:00" }).error, /Quiet hours/);
  assert.match(validateAssistantRule({ ...base, maxPerDay: 6 }).error, /frequency cap/);
  assert.match(validateAssistantRule({ ...base, expiresAt: "2026-01-01T00:00:00Z" }, Date.parse("2026-12-01T00:00:00Z")).error, /Expiry/);
});

const rule = { enabled: true, triggerType: "DAY_START", triggerTime: "08:00", weekdays: "0,1,2,3,4,5,6",
  quietHoursStart: "22:00", quietHoursEnd: "07:00", timeZone: "Asia/Kolkata", maxPerDay: 1, expiresAt: null };

test("opt-in daily briefing uses the account-local date and cached open tasks only", () => {
  const now = new Date("2026-12-10T01:00:00Z"); // 06:30 on Dec 10 in Asia/Kolkata.
  const summary = createTodayBriefing([
    { id: "today", type: "DAILY", title: "Study systems", tier: "S", scheduledDate: "2026-12-10T00:00:00.000Z" },
    { id: "done", type: "DAILY", title: "Finished", isCompleted: true, scheduledDate: "2026-12-10T00:00:00.000Z" },
    { id: "habit", type: "WEEKLY", title: "Stretch", tier: "A", repeatDays: "4" },
    { id: "habit-template", type: "WEEKLY", title: "Read", tier: "S", repeatDays: "4" },
    { id: "habit-instance", type: "DAILY", title: "Read", templateId: "habit-template", isCompleted: true, scheduledDate: "2026-12-10T00:00:00.000Z" },
    { id: "past", type: "DAILY", title: "Old task", scheduledDate: "2026-12-09T00:00:00.000Z" },
    { id: "backlog", type: "BACKLOG", title: "Later" },
  ], now, "Asia/Kolkata");
  assert.equal(summary, "1 task and 1 habit planned today. 1 overdue: Old task. First up: Study systems.");
  assert.equal(renderAssistantRuleBody(`Good morning. ${TODAY_BRIEFING_TOKEN}`, "DAY_START", [
    { id: "today", type: "DAILY", title: "Study systems", tier: "S", scheduledDate: "2026-12-10T00:00:00.000Z" },
  ], now, "Asia/Kolkata"), "Good morning. 1 task planned today. First up: Study systems.");
});

test("daily briefing placeholders are only expanded for an opted-in morning rule and stay bounded", () => {
  const template = `Check your schedule: ${TODAY_BRIEFING_TOKEN}`;
  assert.equal(renderAssistantRuleBody(template, "DAY_END", [], new Date("2026-12-10T12:00:00Z"), "UTC"), template);
  assert.equal(renderAssistantRuleBody("Hello there", "DAY_START", [], new Date("2026-12-10T12:00:00Z"), "UTC"), "Hello there");
  const longTitle = "Study ".repeat(30);
  const rendered = renderAssistantRuleBody(TODAY_BRIEFING_TOKEN, "DAY_START", [
    { type: "DAILY", title: longTitle, scheduledDate: "2026-12-10T00:00:00Z" },
  ], new Date("2026-12-10T12:00:00Z"), "UTC");
  assert.ok(rendered.length <= 240);
});

test("scheduled weekly briefings are computed for each occurrence date, not the schedule refresh day", () => {
  const rendered = renderAssistantRuleBody(TODAY_BRIEFING_TOKEN, "DAY_START", [
    { type: "DAILY", title: "Thursday task", scheduledDate: "2026-12-10T00:00:00Z" },
    { type: "DAILY", title: "Monday task", tier: "A", scheduledDate: "2026-12-14T00:00:00Z" },
    { type: "WEEKLY", title: "Monday habit", tier: "S", repeatDays: "1" },
  ], new Date("2026-12-14T02:30:00Z"), "Asia/Kolkata");
  assert.equal(rendered, "1 task and 1 habit planned today. 1 overdue: Thursday task. First up: Monday habit.");
});

test("morning briefing counts deadline calendar dates in the rule timezone without duplicates", () => {
  const now = new Date("2026-12-09T18:45:00Z"); // 00:15 on Dec 10 in Asia/Kolkata.
  const summary = createTodayBriefing([
    { id: "scheduled-and-due", type: "DAILY", title: "Submit form", scheduledDate: "2026-12-10T00:00:00Z", deadlineTime: "2026-12-09T20:00:00Z" },
    { id: "due-only", type: "BACKLOG", title: "Pay bill", deadlineTime: "2026-12-09T21:00:00Z" },
    { id: "yesterday-local", type: "DAILY", title: "Past item", deadlineTime: "2026-12-09T17:30:00Z" },
  ], now, "Asia/Kolkata");
  assert.equal(summary, "2 tasks planned today. 1 overdue: Past item. Due today: Submit form at 01:30, Pay bill at 02:30. First up: Submit form.");
});

test("morning briefing treats date-only deadlines as local calendar days and includes overdue backlog", () => {
  const now = new Date("2026-12-10T02:00:00Z"); // 07:30 in Asia/Kolkata.
  const summary = createTodayBriefing([
    { id: "old-backlog", type: "BACKLOG", title: "Pay bill", deadline: "2026-12-09T00:00:00.000Z" },
    { id: "due-today", type: "BACKLOG", title: "Submit form", deadline: "2026-12-10T00:00:00.000Z", allocatedDuration: 35 },
  ], now, "Asia/Kolkata");
  assert.equal(summary, "1 task planned today. 1 overdue: Pay bill. Due today: Submit form. First up: Submit form. Optional Focus: 35 min for Submit form.");
});

test("opt-in morning briefing names due items and the next local scheduled commitment", () => {
  const now = new Date("2026-12-10T02:00:00Z"); // 07:30 in Asia/Kolkata.
  const summary = createTodayBriefing([
    { id: "late", type: "BACKLOG", title: "Pay bill", deadline: "2026-12-09T00:00:00.000Z" },
    { id: "due", type: "DAILY", title: "Submit form", scheduledDate: "2026-12-10T00:00:00.000Z", deadline: "2026-12-10T00:00:00.000Z", allocatedDuration: 35 },
    { id: "class", type: "DAILY", title: "Lab", scheduledDate: "2026-12-10T00:00:00.000Z", plannedStartTime: "2026-12-10T04:00:00.000Z" },
  ], now, "Asia/Kolkata");
  assert.equal(summary, "2 tasks planned today. 1 overdue: Pay bill. Due today: Submit form. Next: Lab at 09:30. Optional Focus: 35 min for Submit form.");
});

test("event policy honors matching triggers, day/time window, quiet hours, daily cap, and expiry", () => {
  assert.equal(evaluateAssistantRule(rule, { triggerType: "DAY_START", occurredAt: "2026-12-06T03:30:00Z" }, { priorCountToday: 0 }).state, "READY");
  assert.equal(evaluateAssistantRule({ ...rule, triggerType: "DAY_END", triggerTime: "20:00", weekdays: "0,1,2,3,4,5,6" }, { triggerType: "DAY_END", occurredAt: "2026-12-06T14:30:00Z" }, { priorCountToday: 0 }).state, "READY");
  assert.equal(evaluateAssistantRule({ ...rule, triggerType: "WEEK_REVIEW", triggerTime: "18:00", weekdays: "0" }, { triggerType: "WEEK_REVIEW", occurredAt: "2026-12-06T12:30:00Z" }, { priorCountToday: 0 }).state, "READY");
  assert.match(evaluateAssistantRule(rule, { triggerType: "FOCUS_ENDED", occurredAt: "2026-12-06T03:30:00Z" }, { priorCountToday: 0 }).outcome, /does not match/);
  assert.match(evaluateAssistantRule({ ...rule, triggerTime: "06:30", quietHoursStart: "06:00", quietHoursEnd: "07:00" }, { triggerType: "DAY_START", occurredAt: "2026-12-06T01:00:00Z" }, { priorCountToday: 0 }).outcome, /quiet hours/i);
  assert.match(evaluateAssistantRule(rule, { triggerType: "DAY_START", occurredAt: "2026-12-06T06:30:00Z" }, { priorCountToday: 0 }).outcome, /two-hour/);
  assert.match(evaluateAssistantRule(rule, { triggerType: "DAY_START", occurredAt: "2026-12-06T03:30:00Z" }, { priorCountToday: 1 }).outcome, /frequency cap/);
  assert.equal(evaluateAssistantRule({ ...rule, expiresAt: "2026-12-01T00:00:00Z" }, { triggerType: "DAY_START", occurredAt: "2026-12-06T03:30:00Z" }, { priorCountToday: 0 }).state, "EXPIRED");
});

test("quiet hours correctly wrap across midnight", () => {
  const overnight = { ...rule, triggerTime: "06:30", quietHoursStart: "23:00", quietHoursEnd: "07:00" };
  assert.match(evaluateAssistantRule(overnight, { triggerType: "DAY_START", occurredAt: "2026-12-06T01:00:00Z" }, { priorCountToday: 0 }).outcome, /quiet hours/i);
});

test("voice/chat rule commands parse bounded list, exact disable and creation intents", () => {
  assert.deepEqual(parseAssistantRuleCommand("What automations are enabled?"), { kind: "list" });
  assert.deepEqual(parseAssistantRuleCommand('Stop reminding me about “Weekday morning briefing”.'), { kind: "disable", name: "Weekday morning briefing" });
  assert.deepEqual(parseAssistantRuleCommand("set up a morning briefing at 8:30 am every weekday"), {
    kind: "create", triggerType: "DAY_START", triggerTime: "08:30", weekdays: [1, 2, 3, 4, 5], name: "Weekday morning briefing",
  });
  assert.deepEqual(parseAssistantRuleCommand("create a focus-end reminder"), {
    kind: "create", triggerType: "FOCUS_ENDED", triggerTime: null, weekdays: [], name: "Focus-end reminder",
  });
  assert.deepEqual(parseAssistantRuleCommand("create a focus-start reminder"), {
    kind: "create", triggerType: "FOCUS_STARTED", triggerTime: null, weekdays: [], name: "Focus-start reminder",
  });
  assert.deepEqual(parseAssistantRuleCommand("focus khatam hone par reminder bana do"), {
    kind: "create", triggerType: "FOCUS_ENDED", triggerTime: null, weekdays: [], name: "Focus-end reminder",
  });
  assert.deepEqual(parseAssistantRuleCommand("फोकस शुरू होने पर रिमाइंडर बना दो"), {
    kind: "create", triggerType: "FOCUS_STARTED", triggerTime: null, weekdays: [], name: "Focus-start reminder",
  });
  assert.deepEqual(parseAssistantRuleCommand("set up an evening review at 8 pm"), {
    kind: "create", triggerType: "DAY_END", triggerTime: "20:00", weekdays: [0, 1, 2, 3, 4, 5, 6], name: "Evening review",
  });
  assert.deepEqual(parseAssistantRuleCommand("create a weekly review"), {
    kind: "create", triggerType: "WEEK_REVIEW", triggerTime: "18:00", weekdays: [0], name: "Weekly progress review",
  });
  const morning = parseAssistantRuleCommand("Create a morning briefing at 8 on weekdays");
  assert.equal(morning?.kind, "create");
  if (morning?.kind === "create") {
    const definition = assistantRuleDefinitionForCommand(morning, "Asia/Kolkata");
    assert.equal(definition.name, "Weekday morning briefing");
    assert.equal(definition.triggerTime, "08:00");
    assert.equal(definition.timeZone, "Asia/Kolkata");
    assert.equal(definition.notificationTitle, "Your day is ready");
  }
  assert.equal(parseAssistantRuleCommand("create a morning briefing at 25:00"), null);
  assert.equal(parseAssistantRuleCommand("tell me a story about morning briefings"), null);
});

test("custom rule preview intent accepts explicit English Hindi and Hinglish creation, not advice or negation", () => {
  for (const text of ["Create a notification rule for weekdays at 5 PM", "Notification rule bana do weekdays ke liye 5 baje",
    "नोटिफिकेशन नियम शाम 5 बजे weekdays के लिए बनाओ"]) assert.equal(explicitProactiveRuleCreateIntent(text), true, text);
  for (const text of ["Should I create a notification rule?", "How do I make an automation rule?", "Don't create a notification rule",
    "Create a task and show me notification rules", "Tell me about notification rules"]) assert.equal(explicitProactiveRuleCreateIntent(text), false, text);
});
