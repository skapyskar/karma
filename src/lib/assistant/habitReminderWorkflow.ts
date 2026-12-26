export type HabitReminderWorkflowDraft = {
  title: string;
  durationMinutes: number;
  repeatDays: string;
  reminderAt: string;
  reminderTimeZone: string;
  skipDate: string;
};

function parseClock(value: string) {
  const match = value.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)$/i);
  if (!match) return null;
  let hour = Number(match[1]);
  const minute = Number(match[2] ?? 0);
  if (hour < 1 || hour > 12 || minute > 59) return null;
  if (match[3].toLowerCase() === "pm" && hour !== 12) hour += 12;
  if (match[3].toLowerCase() === "am" && hour === 12) hour = 0;
  return { hour, minute };
}

function dateKey(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function nextWeekdayDate(now: Date, weekday: number, nextWeek: boolean) {
  const date = new Date(now);
  const delta = (weekday - date.getDay() + 7) % 7;
  date.setDate(date.getDate() + delta + (nextWeek && delta === 0 ? 7 : 0));
  return date;
}

function zonedParts(date: Date, timeZone: string) {
  const values = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(date).map(part => [part.type, part.value]));
  return { year: Number(values.year), month: Number(values.month), day: Number(values.day), hour: Number(values.hour), minute: Number(values.minute) };
}

function zonedDateToUtc(year: number, month: number, day: number, hour: number, minute: number, timeZone: string) {
  const target = Date.UTC(year, month - 1, day, hour, minute);
  let utc = target;
  for (let attempt = 0; attempt < 3; attempt++) {
    const actual = zonedParts(new Date(utc), timeZone);
    const represented = Date.UTC(actual.year, actual.month - 1, actual.day, actual.hour, actual.minute);
    const correction = target - represented;
    utc += correction;
    if (correction === 0) break;
  }
  return new Date(utc);
}

/** Parse the explicit habit + daily reminder + single Sunday exception workflow without performing writes. */
export function parseHabitReminderWorkflow(input: string, now = new Date(), timeZone = "UTC"): HabitReminderWorkflowDraft | null {
  const normalized = input.trim().replace(/[.!?]+$/, "")
    .replace(/\bdaily\s+habit\s+called\s+(.+?)(?=\s+for\s+\d+\s+minutes?\b|\s*,|\s+and\s+remind\b)/i, "daily $1 habit");
  const match = normalized.match(
    /^create\s+(?:a\s+)?daily\s+(.+?)\s+habit(?:\s+for\s+(\d{1,3})\s+minutes?)?\s*,?\s*(?:and\s+)?remind\s+me\s+at\s+(\d{1,2}(?::\d{2})?\s*(?:am|pm))\s*,?\s+and\s+skip\s+(?:it|the\s+habit|the\s+reading\s+habit)\s+(this|next)\s+(sunday|monday|tuesday|wednesday|thursday|friday|saturday)$/i,
  );
  if (!match) return null;
  const title = match[1].trim().replace(/^called\s+/i, "");
  const durationMinutes = Number(match[2] ?? 20);
  const clock = parseClock(match[3].replace(/\s+/g, ""));
  if (!title || title.length > 160 || durationMinutes < 1 || durationMinutes > 600 || !clock) return null;
  const requestedSkip = match[5].toLowerCase();
  let localNow: ReturnType<typeof zonedParts>;
  try { localNow = zonedParts(now, timeZone); } catch { return null; }
  const todayInTimeZone = new Date(localNow.year, localNow.month - 1, localNow.day);
  const dueLocal = new Date(localNow.year, localNow.month - 1, localNow.day, clock.hour, clock.minute);
  if (clock.hour < localNow.hour || (clock.hour === localNow.hour && clock.minute <= localNow.minute)) dueLocal.setDate(dueLocal.getDate() + 1);
  const reminderAtUtc = zonedDateToUtc(dueLocal.getFullYear(), dueLocal.getMonth() + 1, dueLocal.getDate(), clock.hour, clock.minute, timeZone);
  const weekday = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"].indexOf(requestedSkip);
  const thisWeekday = new Date(Date.UTC(localNow.year, localNow.month - 1, localNow.day)).getUTCDay();
  const skipDate = nextWeekdayDate(todayInTimeZone, weekday, match[4].toLowerCase() === "next" && thisWeekday === weekday);
  return {
    title,
    durationMinutes,
    repeatDays: "0,1,2,3,4,5,6",
    reminderAt: reminderAtUtc.toISOString(),
    reminderTimeZone: timeZone,
    skipDate: dateKey(skipDate),
  };
}
