import { calendarAnchorsInTimeZone, calendarDateKeyInTimeZone, calendarDaysBetween } from "../dates";

/**
 * Extract independent calendar evidence, not action intent. This compositional
 * parser operates on calendar vocabulary, explicit clock ranges and structured
 * arguments; a classifier/registered capability must still authorize creation.
 * Unknown language or ambiguous forms are not guessed.
 */
const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const normalize = (value: string) => value.normalize("NFKC").replace(/[०-९]/gu, char =>
  String(char.charCodeAt(0) - 0x0966)).toLocaleLowerCase("en-US");
const token = (body: string) => new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])(?:${body})(?![\\p{L}\\p{M}\\p{N}])`, "giu");
const matches = (text: string, body: string) => [...text.matchAll(token(body))];
const weekdayLabels = Array.from({ length: 7 }, (_, day) =>
  ["en-US", "hi-IN"].flatMap(locale => ["long", "short"].map(width =>
    normalize(new Intl.DateTimeFormat(locale, { weekday: width as "long" | "short", timeZone: "UTC" })
      .format(new Date(Date.UTC(2024, 0, 7 + day)))))));
// Common transliterations of English weekday names in Hindi speech transcripts.
// These are calendar vocabulary, not task titles or request templates.
const spokenWeekdays = [
  ["संडे", "सन्डे"], ["मंडे", "मन्डे"], ["ट्यूसडे", "ट्यूजडे"],
  ["वेडनेसडे", "वेंसडे", "वेड्नेसडे"], ["थर्सडे", "थर्जडे"],
  ["फ्राइडे", "फ़्राइडे"], ["सैटरडे", "सैटर्डे"],
];
for (const [day, labels] of spokenWeekdays.entries()) weekdayLabels[day].push(...labels);

const monthLabels = Array.from({ length: 12 }, (_, month) =>
  ["en-US", "hi-IN"].flatMap(locale => ["long", "short"].map(width =>
    normalize(new Intl.DateTimeFormat(locale, { month: width as "long" | "short", timeZone: "UTC" })
      .format(new Date(Date.UTC(2024, month, 1)))))));
monthLabels[11].push("दिसम्बर");
monthLabels[8].push("सितम्बर");
monthLabels[10].push("नवम्बर");
const namedMonths = [...new Set(monthLabels.flat())].sort((a,b)=>b.length-a.length).map(escapeRegex).join("|");

/** A relative day explicitly equated to a named calendar date must agree with
 * the trusted local calendar. Bare dates, time ranges and unrelated weekday
 * mentions are not co-reference assertions. Never infer a year or action. */
export function hasConflictingRelativeDateAssertion(message: string, requestTime: Date, timeZone: string,
  titles: readonly string[] = []): boolean {
  const text = scheduleText(message, titles);
  const assertion = token("(today|tomorrow|aaj|kal|आज|कल)\\s+(?:is|है|hai)\\s+(?:(\\d{1,2})\\s+(" + namedMonths + ")|(" + namedMonths + ")\\s+(\\d{1,2}))(?:,?\\s+(\\d{4}))?");
  const anchors = calendarAnchorsInTimeZone(requestTime, timeZone);
  return [...text.matchAll(assertion)].some(match => {
    const date = /^(?:today|aaj|आज)$/u.test(match[1]) ? anchors.today.date : anchors.tomorrow.date;
    const [year, month, day] = date.split("-").map(Number);
    const namedMonth = monthLabels.findIndex(labels => labels.includes(match[3] ?? match[4])) + 1;
    const namedDay = Number(match[2] ?? match[5]);
    const namedYear = match[6] ? Number(match[6]) : year;
    return namedMonth !== month || namedDay !== day || namedYear !== year;
  });
}

function explicitWeekdays(text: string) {
  return weekdayLabels.flatMap((labels, day) => labels.some(label =>
    matches(text, escapeRegex(label) + (/[a-z]$/i.test(label) ? "s?" : "")).length) ? [day] : []);
}

/** A recurrence phrase is not the same as a weekday start date. For
 * example, "daily starting Wednesday" means every day, not Wednesdays only. */
function recurrenceEvidence(text: string) {
  const recurrence = matches(text, "every|weekly|daily|each week|weekdays|weekends|habit|habits|repeat|repeats|repeating|recurrence|recurring|har|hafte|roz|roj|हर|साप्ताहिक|हफ्ते|हफ़्ते|रोज़|रोज|प्रतिदिन|रिपीट|दोहराना|आदत").length > 0;
  const daily = matches(text, "daily|every day|roz|roj|रोज़|रोज|हर दिन|प्रतिदिन").length > 0;
  const negativeDaily = matches(text, "not daily|not every day|roz nahi|roz nahin|रोज़ नहीं|रोज नहीं|हर दिन नहीं").length > 0;
  const weekdayTokens = weekdayLabels.flat().map(label => escapeRegex(label) + (/[a-z]$/i.test(label) ? "s?" : "")).join("|");
  // Exclude only explicit start-date phrases. A bare weekday next to "daily"
  // is still ambiguous; never infer that the user meant every day.
  const weekdayText = text
    .replace(token("(?:starting(?:\\s+on)?|from|beginning(?:\\s+on)?|commencing(?:\\s+on)?)\\s+(?:" + weekdayTokens + ")"), " ")
    .replace(token("(?:" + weekdayTokens + ")\\s+(?:से\\s+शुरू|से\\s+चालू)"), " ");
  const days = explicitWeekdays(weekdayText);
  if (matches(text, "weekdays").length) for (const day of [1,2,3,4,5]) if (!days.includes(day)) days.push(day);
  if (matches(text, "weekends").length) for (const day of [0,6]) if (!days.includes(day)) days.push(day);
  days.sort((a,b) => a-b);
  return { recurrence, days, daily, negativeDaily, conflict: recurrence && daily && !negativeDaily && days.length > 0 && days.length < 7 };
}

function scheduleText(message: string, titles: readonly string[]) {
  let text = normalize(message);
  for (const raw of titles) {
    const title = normalize(raw).trim();
    if (title) text = text.replace(token(escapeRegex(title)), " ");
  }
  // Quoted task names or examples are not schedule constraints.
  return titles.length ? text : text.replace(/["“][^"”\r\n]+["”]/gu, " ");
}

/** Non-authorizing ambiguity evidence: no title/operation is inferred. */
export function hasConflictingTaskRecurrence(message: string, titles: readonly string[] = []): boolean {
  return recurrenceEvidence(scheduleText(message, titles)).conflict;
}

/** Literal task reference only for a safe clarification if semantic discovery
 * itself failed. This never adds a domain or enables a tool. */
export function hasTaskScheduleReference(message: string): boolean {
  return matches(scheduleText(message, []), "tasks?|quests?|habits?|टास्क|हैबिट|आदत").length > 0;
}

type Clock = { hour: number; minute: number; period?: string };
const dayParts = "subah|savera|dopahar|shaam|sham|raat|सुबह|सवेरे|दोपहर|शाम|रात|morning|afternoon|evening|night";
const part = (word: string) => /^(?:सुबह|सवेरे|subah|savera|morning|a\.?m\.?)$/iu.test(word) ? "am" :
  /^(?:दोपहर|शाम|रात|dopahar|shaam|sham|raat|afternoon|evening|night|p\.?m\.?)$/iu.test(word) ? "pm" : undefined;
const parseClock = (clock: Clock, shared?: string) => {
  if (clock.hour < 0 || clock.hour > 23 || clock.minute < 0 || clock.minute > 59) return null;
  const p = clock.period ?? shared;
  if (p && (clock.hour < 1 || clock.hour > 12)) return null;
  // A 24-hour value is unambiguous. For ordinary 12-hour digits without
  // a marker, do not choose between AM and PM.
  if (!p && clock.hour > 0 && clock.hour < 13) return null;
  return (p === "pm" ? clock.hour % 12 + 12 : p === "am" ? clock.hour % 12 : clock.hour) * 60 + clock.minute;
};
function clockEvidence(text: string): { start: number; end: number } | "ambiguous" | null {
  const clock = "(\\d{1,2})(?::(\\d{2}))?\\s*(a\\.?m\\.?|p\\.?m\\.?)?";
  const range = new RegExp(`(?<![\\p{L}\\p{N}:])(?:from\\s+|between\\s+)?${clock}\\s*(?:बजे|baje)?\\s*(?:से|se|to|until|and|[-–—])\\s*${clock}\\s*(बजे|baje|hours?)?(?![\\p{L}\\p{N}:])`, "giu");
  const withoutDates = text.replace(/(?<!\d)\d{4}-\d{2}-\d{2}(?!\d)/g, " ");
  const found = [...withoutDates.matchAll(range)].filter(m => !!(m[2] || m[3] || m[5] || m[6] || m[7]) ||
    matches(text, dayParts).length > 0);
  if (!found.length) return null;
  if (found.length !== 1) return "ambiguous";
  const m = found[0];
  // Resolve a day part from surrounding language, but never use a conflicting
  // marker to infer a range. Explicit AM/PM at each endpoint takes precedence.
  const markers = new Set(matches(text, dayParts).map(x => part(x[0])).filter(Boolean));
  if (markers.size > 1) return "ambiguous";
  const shared = [...markers][0] ?? (m[3] ? part(m[3]) : m[6] ? part(m[6]) : undefined);
  // Explicit 24-hour clock range: at least one endpoint uses 13–23 or
  // the hour is zero (midnight). Without a period, 01–12 are ambiguous.
  const twentyFour = !shared && !m[3] && !m[6] && (Number(m[1]) > 12 || Number(m[4]) > 12 ||
    Number(m[1]) === 0 || Number(m[4]) === 0 || (m[2] && m[5] && m[1].length === 2 && m[4].length === 2));
  // "Night" and similar day parts near midnight cannot be safely resolved
  // just by adding 12. Ask rather than silently crossing a calendar day.
  if (!m[3] && !m[6] && matches(text, "raat|रात|night").length && [m[1],m[4]].some(hour => Number(hour) < 6 || Number(hour) === 12)) return "ambiguous";
  const start = parseClock({ hour: Number(m[1]), minute: Number(m[2] ?? 0), period: m[3] ? part(m[3]) : undefined }, shared);
  const end = parseClock({ hour: Number(m[4]), minute: Number(m[5] ?? 0), period: m[6] ? part(m[6]) : undefined }, shared);
  const a = twentyFour ? Number(m[1]) * 60 + Number(m[2] ?? 0) : start;
  const b = twentyFour ? Number(m[4]) * 60 + Number(m[5] ?? 0) : end;
  if (a === null || b === null || Number(m[1]) > 23 || Number(m[4]) > 23 ||
      Number(m[2] ?? 0) > 59 || Number(m[5] ?? 0) > 59 || b <= a) return "ambiguous";
  return { start: a, end: b };
}
function localMinute(value: unknown, timeZone: string, date?: string) {
  if (typeof value !== "string" || !/(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) return null;
  const instant = new Date(value);
  if (!Number.isFinite(instant.getTime()) || instant.getUTCSeconds() !== 0 || instant.getUTCMilliseconds() !== 0 ||
      (date && calendarDateKeyInTimeZone(instant, timeZone) !== date)) return null;
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(instant);
  return Number(parts.find(item => item.type === "hour")?.value) * 60 + Number(parts.find(item => item.type === "minute")?.value);
}

/** Returns a validation error only for concrete contradiction or ambiguity in
 * recognizable constraints. Unrecognized language remains a semantic-planning
 * concern, not permission to infer a date or execute an extra action. */
export function validateLiteralTaskSchedule(input: Record<string, unknown>, message: string,
  timeZone: string, requestTime: Date): string | null {
  const title = typeof input.title === "string" ? normalize(input.title).trim() : "";
  // Words in a title are data, not schedule instructions (e.g. a task named
  // "Tomorrow"). Remove literal complete title occurrences before extraction.
  const text = scheduleText(message, title ? [title] : []);
  const anchors = calendarAnchorsInTimeZone(requestTime, timeZone);
  if (hasConflictingRelativeDateAssertion(message, requestTime, timeZone, title ? [title] : [])) {
    return "The requested dates conflict; clarify the exact first date.";
  }
  const explicitDates = [...text.matchAll(/(?<!\d)\d{4}-\d{2}-\d{2}(?!\d)/g)].map(m => m[0]);
  const dates = new Set(explicitDates);
  if (matches(text, "today|aaj|आज").length) dates.add(anchors.today.date);
  // This function is used only after explicit positive task creation intent
  // is established; standalone Hindi kal is otherwise past/future ambiguous.
  if (matches(text, "tomorrow|kal|कल").length) dates.add(anchors.tomorrow.date);
  if (dates.size > 1) return "The requested dates conflict; clarify the exact first date.";
  const date = [...dates][0];
  if (date) {
    try { calendarDaysBetween(date, date); } catch { return "The requested date is invalid; clarify the calendar date."; }
    const supplied = input.type === "BACKLOG" || input.type === "WEEKLY"
      ? input.plannedDate ?? input.scheduledDate ?? input.plannedStartTime : input.scheduledDate;
    const suppliedDate = typeof supplied === "string" && supplied.length > 10 && Number.isFinite(Date.parse(supplied)) ?
      calendarDateKeyInTimeZone(new Date(supplied), timeZone) : supplied;
    if (suppliedDate !== date) return "The task date does not match the explicit local calendar date.";
  }
  const { recurrence, days, daily, conflict } = recurrenceEvidence(text);
  if (input.type === "WEEKLY" && (matches(text, "one-off|one time|once|एक बार|sirf ek baar").length || date && !recurrence)) {
    return "A recurring habit is not supported by the explicit one-off date; clarify the recurrence.";
  }
  if (recurrence && (days.length || daily)) {
    if (conflict) return "The daily and weekday recurrence constraints conflict; clarify the intended repeat days.";
    const expected = days.length ? days.join(",") : "0,1,2,3,4,5,6";
    if (input.type !== "WEEKLY" || input.repeatDays !== expected) return "The repeat days do not match the explicit recurrence (Sunday=0 through Saturday=6).";
    if (date && days.length && !days.includes(new Date(date + "T00:00:00Z").getUTCDay())) return "The first date does not fall on a requested repeat weekday.";
  }
  const range = clockEvidence(text);
  if (range === "ambiguous") return "The time range is ambiguous; clarify the local start and end times.";
  const slotDate = date ?? (typeof input.scheduledDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(input.scheduledDate) ?
    input.scheduledDate : undefined);
  if (range && (localMinute(input.plannedStartTime, timeZone, slotDate) !== range.start ||
      localMinute(input.plannedEndTime, timeZone, slotDate) !== range.end)) {
    return "The proposed start/end times do not match the explicit local clock range.";
  }
  return null;
}

/** Positive evidence for a standalone date + same-day clock interval. Unlike
 * validateLiteralTaskSchedule, unknown text does not count as success. Caller
 * must have already consumed the explicit operation, name and other options. */
export function extractLiteralStandaloneDateAndClock(text: string, now: Date, timeZone: string):
  { scheduledDate: string; startMinutes: number; endMinutes: number } | null {
  const source = normalize(text);
  const dateToken = /(?<![\p{L}\p{M}\p{N}])(?:(?:on)\s+)?(\d{4}-\d{2}-\d{2}|today|tomorrow|aaj|kal|आज|कल)(?:\s+को)?(?![\p{L}\p{M}\p{N}])/giu;
  const dateMatches = [...source.matchAll(dateToken)];
  if (dateMatches.length !== 1) return null;
  const dateText = dateMatches[0][1];
  const remaining = source.replace(dateToken, " ").trim();
  // Require a complete clock-range clause, not a partial regex match with
  // unexamined suffix. Day part and explicit AM/PM can be before/after it.
  const clock = "\\d{1,2}(?::\\d{2})?\\s*(?:a\\.?m\\.?|p\\.?m\\.?)?";
  const clockUnit = "(?:बजे|baje)";
  const rangePattern = new RegExp(
    `^[\\s,]*(?:(?:${dayParts})(?:\\s+को)?\\s+)?(?:from\\s+|between\\s+)?${clock}\\s*${clockUnit}?\\s*(?:से|se|to|until|and|[-–—])\\s*${clock}\\s*${clockUnit}?(?:\\s+(?:तक(?:\\s+का)?|tak(?:\\s+ka)?|का|ke liye))?(?:\\s+(?:${dayParts}))?[\\s,]*$`, "iu");
  // Bare "and" is not a range unless introduced by "between".
  if (!rangePattern.test(remaining) || /\band\b/i.test(remaining) && !/\bbetween\b/i.test(remaining)) return null;
  const range = clockEvidence(remaining);
  if (!range || range === "ambiguous") return null;
  // Reject contradictory explicit day part and clock suffix.
  const periods = [...new Set([
    ...matches(remaining, dayParts).map(item => part(item[0])),
    ...remaining.matchAll(/(?:\d)\s*(a\.?m\.?|p\.?m\.?)(?![\p{L}\p{M}])/giu),
  ].map(value => typeof value === "string" || value === undefined ? value : part(value[1])).filter(Boolean))];
  if (periods.length > 1) return null;
  // Hindi day parts near boundary hours are not sufficient on their own.
  if (!/\d\s*(?:a\.?m\.?|p\.?m\.?)(?![\p{L}\p{M}])/iu.test(remaining)) {
    if (matches(remaining, "सुबह|सवेरे|subah|savera|morning").length && (range.start < 4 * 60 || range.end > 12 * 60) ||
        matches(remaining, "दोपहर|dopahar|afternoon").length && (range.start < 12 * 60 || range.end > 18 * 60) ||
        matches(remaining, "शाम|shaam|sham|evening").length && (range.start < 16 * 60 || range.end > 23 * 60 + 59)) return null;
  }
  try {
    const anchors = calendarAnchorsInTimeZone(now, timeZone);
    const scheduledDate = /^(?:today|aaj|आज)$/u.test(dateText) ? anchors.today.date
      : /^(?:tomorrow|kal|कल)$/u.test(dateText) ? anchors.tomorrow.date : dateText;
    if (calendarDaysBetween(anchors.today.date, scheduledDate) < 0) return null;
    return { scheduledDate, startMinutes: range.start, endMinutes: range.end };
  } catch { return null; }
}
