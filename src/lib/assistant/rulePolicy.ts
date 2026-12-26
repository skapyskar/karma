export const ASSISTANT_RULE_TRIGGERS = ["FOCUS_STARTED", "FOCUS_ENDED", "DAY_START", "DAY_END", "WEEK_REVIEW"] as const;
export type AssistantRuleTrigger = (typeof ASSISTANT_RULE_TRIGGERS)[number];
export const SCHEDULED_RULE_TRIGGERS = ["DAY_START", "DAY_END", "WEEK_REVIEW"] as const;

export type AssistantRuleDefinition = {
  name: string;
  triggerType: AssistantRuleTrigger;
  notificationTitle: string;
  notificationBody: string;
  timeZone: string;
  triggerTime: string | null;
  weekdays: number[];
  quietHoursStart: string | null;
  quietHoursEnd: string | null;
  maxPerDay: number;
  expiresAt: string | null;
};

export type RuleEvaluation = { state: "READY" | "SUPPRESSED" | "EXPIRED"; outcome: string };

function text(value: unknown, max: number) {
  return typeof value === "string" && value.trim().length > 0 && value.trim().length <= max ? value.trim() : null;
}

function validClock(value: unknown): value is string {
  return typeof value === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
}

function validTimeZone(value: string) {
  try { new Intl.DateTimeFormat("en", { timeZone: value }).format(new Date()); return true; }
  catch { return false; }
}

export function validateAssistantRule(input: unknown, now = Date.now()): { valid: true; definition: AssistantRuleDefinition } | { valid: false; error: string } {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { valid: false, error: "Enter a rule definition." };
  const row = input as Record<string, unknown>;
  const allowed = new Set(["name", "triggerType", "notificationTitle", "notificationBody", "timeZone", "triggerTime", "weekdays", "quietHoursStart", "quietHoursEnd", "maxPerDay", "expiresAt"]);
  if (Object.keys(row).some(key => !allowed.has(key))) return { valid: false, error: "This rule contains unsupported fields." };
  const name = text(row.name, 80);
  if (!name || name.length < 3 || /[\u0000-\u001f]/.test(name)) return { valid: false, error: "Rule name must be 3–80 characters." };
  if (!ASSISTANT_RULE_TRIGGERS.includes(row.triggerType as AssistantRuleTrigger)) return { valid: false, error: "Choose a supported rule trigger." };
  const notificationTitle = text(row.notificationTitle, 80);
  const notificationBody = text(row.notificationBody, 240);
  if (!notificationTitle || !notificationBody || /[\u0000-\u001f]/.test(notificationTitle + notificationBody)) {
    return { valid: false, error: "Notification title and message must be plain text within their length limits." };
  }
  const timeZone = text(row.timeZone, 80);
  if (!timeZone || !validTimeZone(timeZone)) return { valid: false, error: "Enter a valid IANA time zone, such as Asia/Kolkata." };
  let triggerTime: string | null = null;
  let weekdays: number[] = [];
  if (SCHEDULED_RULE_TRIGGERS.includes(row.triggerType as (typeof SCHEDULED_RULE_TRIGGERS)[number])) {
    if (!validClock(row.triggerTime)) return { valid: false, error: "Choose a valid local time for this scheduled rule." };
    triggerTime = row.triggerTime;
    if (!Array.isArray(row.weekdays) || row.weekdays.length < 1 || row.weekdays.length > 7 || row.weekdays.some(day => !Number.isInteger(day) || day < 0 || day > 6) || new Set(row.weekdays).size !== row.weekdays.length) {
      return { valid: false, error: "Choose one or more unique weekdays for this scheduled rule." };
    }
    weekdays = [...row.weekdays] as number[];
  } else if (row.triggerTime !== null && row.triggerTime !== undefined || row.weekdays !== null && row.weekdays !== undefined && (!Array.isArray(row.weekdays) || row.weekdays.length > 0)) {
    return { valid: false, error: "Focus event rules do not accept a clock schedule or weekday filter." };
  }
  const quietHoursStart = row.quietHoursStart === null || row.quietHoursStart === undefined || row.quietHoursStart === "" ? null : row.quietHoursStart;
  const quietHoursEnd = row.quietHoursEnd === null || row.quietHoursEnd === undefined || row.quietHoursEnd === "" ? null : row.quietHoursEnd;
  if ((quietHoursStart === null) !== (quietHoursEnd === null) || quietHoursStart !== null && !validClock(quietHoursStart) || quietHoursEnd !== null && !validClock(quietHoursEnd) || quietHoursStart !== null && quietHoursStart === quietHoursEnd) {
    return { valid: false, error: "Quiet hours need a valid, non-empty start and end time." };
  }
  const maxPerDay = row.maxPerDay ?? 1;
  if (!Number.isSafeInteger(maxPerDay) || Number(maxPerDay) < 1 || Number(maxPerDay) > 5) return { valid: false, error: "Daily frequency cap must be from 1 to 5." };
  let expiresAt: string | null = null;
  if (row.expiresAt !== null && row.expiresAt !== undefined && row.expiresAt !== "") {
    const expiry = new Date(String(row.expiresAt));
    if (!Number.isFinite(expiry.getTime()) || expiry.getTime() <= now || expiry.getTime() > now + 366 * 86_400_000) return { valid: false, error: "Expiry must be in the future and within one year." };
    expiresAt = expiry.toISOString();
  }
  return { valid: true, definition: { name, triggerType: row.triggerType as AssistantRuleTrigger,
    notificationTitle, notificationBody, timeZone, triggerTime, weekdays, quietHoursStart, quietHoursEnd,
    maxPerDay: Number(maxPerDay), expiresAt } };
}

function localClock(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(date);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(values.weekday);
  return { weekday, minutes: Number(values.hour) * 60 + Number(values.minute) };
}

function insideQuietHours(minutes: number, start: string | null, end: string | null) {
  if (!start || !end) return false;
  const minuteOf = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
  const from = minuteOf(start), to = minuteOf(end);
  return from < to ? minutes >= from && minutes < to : minutes >= from || minutes < to;
}

export function evaluateAssistantRule(input: {
  enabled: boolean; triggerType: string; triggerTime: string | null; weekdays: string | null;
  quietHoursStart: string | null; quietHoursEnd: string | null; timeZone: string; maxPerDay: number;
  expiresAt: Date | string | null;
}, event: { triggerType: AssistantRuleTrigger; occurredAt: Date | string }, options: { priorCountToday: number; now?: number }): RuleEvaluation {
  const now = options.now ?? Date.now();
  const occurredAt = new Date(event.occurredAt);
  if (!Number.isFinite(occurredAt.getTime())) return { state: "SUPPRESSED", outcome: "Invalid event time." };
  if (!input.enabled || input.triggerType !== event.triggerType) return { state: "SUPPRESSED", outcome: "Rule does not match this event." };
  if (input.expiresAt && new Date(input.expiresAt).getTime() <= now) return { state: "EXPIRED", outcome: "Rule expired." };
  const local = localClock(occurredAt, input.timeZone);
  if (SCHEDULED_RULE_TRIGGERS.includes(input.triggerType as (typeof SCHEDULED_RULE_TRIGGERS)[number])) {
    const days = (input.weekdays ?? "").split(",").filter(Boolean).map(Number);
    if (!input.triggerTime || !days.includes(local.weekday)) return { state: "SUPPRESSED", outcome: "Not scheduled for this local weekday." };
    const [hour, minute] = input.triggerTime.split(":").map(Number);
    const sinceTrigger = local.minutes - (hour * 60 + minute);
    if (sinceTrigger < 0 || sinceTrigger > 120) return { state: "SUPPRESSED", outcome: "Outside the two-hour scheduled delivery window." };
  }
  if (insideQuietHours(local.minutes, input.quietHoursStart, input.quietHoursEnd)) return { state: "SUPPRESSED", outcome: "Quiet hours are active." };
  if (options.priorCountToday >= input.maxPerDay) return { state: "SUPPRESSED", outcome: "Daily frequency cap reached." };
  return { state: "READY", outcome: "Notification rule accepted." };
}
