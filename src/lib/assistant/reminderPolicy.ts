export type ParsedReminder = { title: string; scheduledAt: string; timeZone: string; repeatDays?: string };

const WEEKDAY_NAMES = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const WEEKDAY_TOKEN = "sun(?:day)?|mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?";
const WEEKDAY_LIST = `(?:${WEEKDAY_TOKEN})(?:(?:\\s*,\\s*|\\s+and\\s+)(?:${WEEKDAY_TOKEN}))*`;

function parseWeekdays(value: string): number[] {
  const days = value.toLowerCase().match(/sun(?:day)?|mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?/g) ?? [];
  return [...new Set(days.map(day => WEEKDAY_NAMES.findIndex(name => name.startsWith(day))))].sort((a, b) => a - b);
}

const MAX_FUTURE_MS = 366 * 24 * 60 * 60 * 1000;

export function validOffsetDateTime(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/);
  if (!match || !Number.isFinite(Date.parse(value))) return false;
  const [year, month, day] = match.slice(1).map(Number);
  const calendarDate = new Date(Date.UTC(year, month - 1, day));
  return calendarDate.getUTCFullYear() === year && calendarDate.getUTCMonth() === month - 1 && calendarDate.getUTCDate() === day;
}

function parseClock(value: string): { hour: number; minute: number } | null {
  const match = value.trim().match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i);
  if (!match) return null;
  let hour = Number(match[1]);
  const minute = Number(match[2] ?? 0);
  const meridiem = match[3]?.toLowerCase();
  if (minute > 59 || hour > 23 || (meridiem && (hour < 1 || hour > 12))) return null;
  if (!meridiem && hour <= 12 && !match[1].startsWith("0")) return null;
  if (meridiem === "pm" && hour !== 12) hour += 12;
  if (meridiem === "am" && hour === 12) hour = 0;
  return { hour, minute };
}

/** Parse only unambiguous, explicitly timed reminder phrases; all dates use device local time. */
export function parseReminderRequest(input: string, now = new Date(), timeZone = "UTC"): ParsedReminder | null {
  const text = input.trim().replace(/[.!?]+$/, "");
  if (!/^remind me\b/i.test(text)) return null;
  let title = "";
  let due: Date | null = null;
  let repeatDays: string | undefined;

  const relative = text.match(/^remind me(?: to)?\s+(.+?)\s+in\s+(\d{1,4})\s+(minute|minutes|min|hour|hours|hr|hrs)\s*$/i);
  if (relative) {
    title = relative[1].trim();
    const amount = Number(relative[2]);
    const minutes = /^(?:hour|hours|hr|hrs)$/i.test(relative[3]) ? amount * 60 : amount;
    if (minutes < 1 || minutes > 525_600) return null;
    due = new Date(now.getTime() + minutes * 60_000);
  } else {
    const weeklySuffix = text.match(new RegExp(`^remind me(?: to)?\\s+(.+?)\\s+every\\s+(${WEEKDAY_LIST})\\s+at\\s+(\\d{1,2}(?::\\d{2})?\\s*(?:am|pm)?)$`, "i"));
    const weeklyPrefix = text.match(new RegExp(`^remind me\\s+every\\s+(${WEEKDAY_LIST})\\s+at\\s+(\\d{1,2}(?::\\d{2})?\\s*(?:am|pm)?)\\s+to\\s+(.+)$`, "i"));
    const weeklyMiddle = text.match(new RegExp(`^remind me\\s+every\\s+(${WEEKDAY_LIST})\\s+to\\s+(.+?)\\s+at\\s+(\\d{1,2}(?::\\d{2})?\\s*(?:am|pm)?)$`, "i"));
    const weekly = weeklySuffix ?? weeklyPrefix ?? weeklyMiddle;
    if (weekly) {
      const dayText = (weeklySuffix ? weekly[2] : weekly[1]).toLowerCase();
      const targetDays = parseWeekdays(dayText);
      const clockText = weeklySuffix ? weekly[3] : weeklyPrefix ? weekly[2] : weekly[3];
      title = weeklySuffix ? weekly[1].trim() : weeklyPrefix ? weekly[3].trim() : weekly[2].trim();
      const clock = parseClock(clockText);
      if (!targetDays.length || !clock) return null;
      due = new Date(now);
      const todayAtTime = new Date(due);
      todayAtTime.setHours(clock.hour, clock.minute, 0, 0);
      const delta = targetDays.map(day => (day - due!.getDay() + 7) % 7)
        .filter(offset => offset > 0 || todayAtTime.getTime() > now.getTime()).sort((a, b) => a - b)[0];
      due.setHours(clock.hour, clock.minute, 0, 0);
      due.setDate(due.getDate() + (delta ?? 7));
      repeatDays = targetDays.join(",");
    }
    const suffixTime = text.match(/\s+(today|tomorrow|on\s+(?:mon|tue|wed|thu|fri|sat|sun)(?:day)?)\s+at\s+(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)\s*$/i);
    const prefixTime = text.match(/^remind me\s+at\s+(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)\s+to\s+(.+)$/i);
    if (repeatDays) {
      // Weekly recurrence has already resolved its first local occurrence.
    } else if (suffixTime) {
      title = text.slice("remind me".length, suffixTime.index).replace(/^\s*to\s+/i, "").trim();
      const clock = parseClock(suffixTime[2]);
      if (!clock) return null;
      due = new Date(now);
      const day = suffixTime[1].toLowerCase();
      if (day === "tomorrow") due.setDate(due.getDate() + 1);
      else if (day.startsWith("on ")) {
        const weekdays = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
        const target = weekdays.findIndex(value => day.slice(3).startsWith(value));
        if (target < 0) return null;
        let delta = (target - due.getDay() + 7) % 7;
        if (delta === 0) delta = 7;
        due.setDate(due.getDate() + delta);
      }
      due.setHours(clock.hour, clock.minute, 0, 0);
    } else if (prefixTime) {
      title = prefixTime[2].trim();
      const clock = parseClock(prefixTime[1]);
      if (!clock) return null;
      due = new Date(now);
      due.setHours(clock.hour, clock.minute, 0, 0);
      if (due.getTime() <= now.getTime()) due.setDate(due.getDate() + 1);
    }
  }

  if (!due || !title || title.length > 200 || due.getTime() <= now.getTime() || due.getTime() - now.getTime() > MAX_FUTURE_MS) return null;
  try { new Intl.DateTimeFormat("en", { timeZone }).format(due); }
  catch { return null; }
  return { title, scheduledAt: due.toISOString(), timeZone, ...(repeatDays ? { repeatDays } : {}) };
}

export function validReminderCreate(value: unknown): value is { clientRequestId: string; title: string; scheduledAt: string; timeZone: string; taskId?: string; repeatDays?: string } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const input = value as Record<string, unknown>;
  if (typeof input.clientRequestId !== "string" || !/^[A-Za-z0-9_-]{12,80}$/.test(input.clientRequestId)) return false;
  if (typeof input.title !== "string" || input.title.trim().length < 1 || input.title.trim().length > 200) return false;
  if (!validOffsetDateTime(input.scheduledAt)) return false;
  if (typeof input.timeZone !== "string" || input.timeZone.length > 100) return false;
  if (input.taskId !== undefined && (typeof input.taskId !== "string" || input.taskId.length > 100)) return false;
  if (input.repeatDays !== undefined && (typeof input.repeatDays !== "string" || !/^[0-6](?:,[0-6]){0,6}$/.test(input.repeatDays) ||
      new Set(input.repeatDays.split(",")).size !== input.repeatDays.split(",").length ||
      input.repeatDays.split(",").map(Number).some((day, index, days) => index > 0 && day <= days[index - 1]))) return false;
  return true;
}

export function reminderTimeAllowed(value: string, now = Date.now()): boolean {
  const time = Date.parse(value);
  return Number.isFinite(time) && time > now && time - now <= MAX_FUTURE_MS;
}

export type ReminderInteraction = {
  deviceId: string;
  notificationId: number;
  action: "opened" | "dismissed" | "snoozed";
  actionAt: string;
  snoozedUntil?: string;
};

export function validReminderInteraction(value: unknown, now = Date.now()): value is ReminderInteraction {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const input = value as Record<string, unknown>;
  const actionAt = typeof input.actionAt === "string" ? Date.parse(input.actionAt) : NaN;
  if (typeof input.deviceId !== "string" || !/^[0-9a-f-]{36}$/i.test(input.deviceId) ||
      !Number.isSafeInteger(input.notificationId) || Number(input.notificationId) < 1 || Number(input.notificationId) > 2_147_483_647 ||
      !["opened", "dismissed", "snoozed"].includes(String(input.action)) || !Number.isFinite(actionAt) ||
      actionAt > now + 5 * 60_000 || actionAt < now - 30 * 24 * 60 * 60_000) return false;
  if (input.action !== "snoozed") return input.snoozedUntil === undefined;
  if (typeof input.snoozedUntil !== "string") return false;
  const until = Date.parse(input.snoozedUntil);
  return Number.isFinite(until) && until >= actionAt + 60_000 && until <= actionAt + 61 * 60_000;
}

export function reminderRequestMatches(existing: { title: string; scheduledAt: Date; timeZone: string; taskId: string | null; repeatDays?: string | null },
  input: { title: string; scheduledAt: string; timeZone: string; taskId?: string; repeatDays?: string }) {
  return existing.title === input.title.trim() && existing.scheduledAt.getTime() === new Date(input.scheduledAt).getTime() &&
    existing.timeZone === input.timeZone && existing.taskId === (input.taskId ?? null) &&
    (existing.repeatDays ?? undefined) === input.repeatDays;
}
