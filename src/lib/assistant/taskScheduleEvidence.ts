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
function clockRangePattern() {
  const clock = "(\\d{1,2})(?::(\\d{2}))?\\s*(a\\.?m\\.?|p\\.?m\\.?)?";
  return new RegExp(`(?<![\\p{L}\\p{N}:])(?:from\\s+|between\\s+)?${clock}\\s*(?:बजे|baje)?\\s*(?:से|se|to|until|and|[-–—])\\s*${clock}\\s*(बजे|baje|hours?)?(?![\\p{L}\\p{N}:])`, "giu");
}
function clockEvidence(text: string): { start: number; end: number } | "ambiguous" | null {
  const withoutDates = text.replace(/(?<!\d)\d{4}-\d{2}-\d{2}(?!\d)/g, " ");
  const found = [...withoutDates.matchAll(clockRangePattern())].filter(m => !!(m[2] || m[3] || m[5] || m[6] || m[7]) ||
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
    const suppliedDateKey = (value: unknown) => typeof value === "string" && value.length > 10 && Number.isFinite(Date.parse(value))
      ? calendarDateKeyInTimeZone(new Date(value), timeZone) : value;
    if (suppliedDateKey(supplied) !== date) return "The task date does not match the explicit local calendar date.";
    // A first-date alias must not hide a conflicting second date on a weekly
    // creation. Existing one-off/backlog interpretation remains unchanged.
    if (input.type === "WEEKLY" && [input.plannedDate, input.scheduledDate]
      .some(value => value !== undefined && suppliedDateKey(value) !== date)) {
      return "The task date fields conflict with the explicit local calendar date.";
    }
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

function explicitWeekdayRepeatPattern() {
  const labels = [...new Set(weekdayLabels.flat())].sort((a,b) => b.length-a.length)
    .map(label => escapeRegex(label) + (/[a-z]$/i.test(label) ? "s?" : "")).join("|");
  const day = `(?:${labels})`;
  const weekdayList = `${day}(?:\\s*(?:,|and|aur|और|एंड|&)\\s*${day})*`;
  return token(`(?:every|each|har|हर|weekly\\s+on|each\\s+week\\s+on|साप्ताहिक)\\s+(${weekdayList})`);
}

export type ExplicitWeeklyTaskSchedule = {
  plannedDate: string;
  startMinutes: number;
  endMinutes: number;
  repeatDays: string;
};

/** Positive weekly schedule evidence only, not intent or permission to write.
 * Caller must independently establish the current operation and literal title.
 * Accept one explicit relative first date, a single local clock interval and
 * an explicitly repeated list of weekdays. Bare weekday mentions, an
 * unrecognizable repeat frequency or a conflicting date do not constitute
 * positive evidence. */
export function extractExplicitWeeklyTaskSchedule(message: string, selectedTitle: string, now: Date,
  timeZone: string): ExplicitWeeklyTaskSchedule | null {
  if (message.length > 800 || typeof selectedTitle !== "string" || !selectedTitle.trim() ||
      selectedTitle.length > 120 || /[\r\n\u0000-\u001f\u007f<>;]/u.test(message)) return null;
  const title = normalize(selectedTitle).trim().replace(/\s+/g, " ");
  const source = normalize(message).replace(/\s+/g, " ");
  const titleToken = token(escapeRegex(title));
  if ([...source.matchAll(titleToken)].length !== 1) return null;
  if (/["“”]/u.test(source)) {
    const quoted = [...source.matchAll(/"([^"“”]+)"|“([^"“”]+)”/gu)];
    if (quoted.length !== 1 || (quoted[0][1] ?? quoted[0][2]).trim() !== title ||
        /["“”]/u.test(source.slice(0,quoted[0].index) + source.slice(quoted[0].index!+quoted[0][0].length))) return null;
  } else {
    // Do not allow a selected unquoted title to erase a date, clock or
    // recurrence expression. Calendar words in a literal name need quotes.
    if (!/^[\p{L}\p{M}]+(?:\s+[\p{L}\p{M}]+){0,5}$/u.test(title) ||
        explicitWeekdays(title).length || matches(title, dayParts + "|today|tomorrow|aaj|kal|आज|कल|every|each|har|हर|weekly|daily|repeat|recurring|रिपीट|साप्ताहिक|रोज़|रोज|बजे|baje").length) return null;
  }
  const text = source.replace(titleToken, " ");
  try { if (hasConflictingRelativeDateAssertion(message, now, timeZone, [selectedTitle])) return null; }
  catch { return null; }
  const relative = matches(text, "today|tomorrow|aaj|kal|आज|कल");
  if (relative.length !== 1 || /(?<!\d)\d{4}-\d{2}-\d{2}(?!\d)/u.test(text)) return null;
  // Conservative rejection of recurrence qualifiers whose semantics this
  // weekly-set proof cannot represent. These are calendar terms, not
  // operation detection or an attempt to interpret the whole utterance.
  const unsupported = "daily|every day|every other|alternate|alternating|biweekly|fortnightly|monthly|yearly|annually|weekdays|weekends|twice|thrice|except|excluding|unless|until|through|during|irregular|holidays?|roz|roj|हर दिन|रोज़|रोज|प्रतिदिन|हर दूसरे|वैकल्पिक|पाक्षिक|मासिक|सालाना|महीने|छोड़कर|छोड़कर|सिवाय|जब तक|नहीं|मत";
  if (matches(text, unsupported).length) return null;
  const anchoredRepeat = explicitWeekdayRepeatPattern();
  const repeated = [...text.matchAll(anchoredRepeat)];
  if (repeated.length !== 1) return null;
  // Unknown residue immediately conjoined to a weekday list is not an
  // independently resolved list. The caller separately checks operation.
  const trailing = text.slice(repeated[0].index! + repeated[0][0].length);
  if (/^\s*(?:,?\s*(?:and|or|aur|ya|और|या|एंड|&)(?![\p{L}\p{M}\p{N}]))/iu.test(trailing)) return null;
  const days = explicitWeekdays(repeated[0][1]).sort((a,b) => a-b);
  const all = recurrenceEvidence(text);
  if (!days.length || all.conflict || all.daily || all.negativeDaily ||
      all.days.join(",") !== days.join(",")) return null;
  // Do not accept an additional repeat anchor with a missing/unknown day.
  const repeatResidue = text.replace(anchoredRepeat, " ");
  if (matches(repeatResidue, "every|each|har|हर|साप्ताहिक|weekly").length) return null;
  const ranges = [...text.matchAll(clockRangePattern())];
  if (ranges.length !== 1) return null;
  // Any other numeric constraint could be an interval, count or date; it is
  // outside this proof. Relative date and weekday list are already bound.
  if (/\d/u.test(text.replace(clockRangePattern(), " "))) return null;
  const parts = matches(text, dayParts);
  if (parts.length > 1) return null;
  const clock = extractLiteralStandaloneDateAndClock(
    `${relative[0][0]} ${parts[0]?.[0] ?? ""} ${ranges[0][0]}`, now, timeZone);
  if (!clock) return null;
  if (!days.includes(new Date(clock.scheduledDate + "T00:00:00Z").getUTCDay())) return null;
  const today = calendarAnchorsInTimeZone(now, timeZone).today.date;
  // The weekly projection uses repeatDays without a plannedDate lower
  // bound. A tomorrow start cannot exclude an occurrence due today if
  // the chosen repeat set includes today's weekday.
  if (clock.scheduledDate !== today && days.includes(new Date(today + "T00:00:00Z").getUTCDay())) return null;
  return { plannedDate:clock.scheduledDate, startMinutes:clock.startMinutes, endMinutes:clock.endMinutes,
    repeatDays:days.join(",") };
}

/** Whole-current-request proof for the optional compact exact weekly proposal.
 * The generic schedule extractor is NOT sufficient for this purpose. Here
 * every recognized title, scheduling field and explicit tier is consumed;
 * remaining text must be a closed affirmative single-create grammar. No
 * operation is executed or inferred from the classifier title alone. */
export function hasFullyBoundWeeklyTaskCreation(message: string, selectedTitle: string, now: Date, timeZone: string,
  explicitTier?: "S" | "A" | "B" | "C"): boolean {
  if (!extractExplicitWeeklyTaskSchedule(message, selectedTitle, now, timeZone) ||
      /[?？]|__title__/iu.test(message)) return false;
  const title = normalize(selectedTitle).trim().replace(/\s+/g, " ");
  let text = normalize(message).replace(/\s+/g, " ");
  const titleToken = token(escapeRegex(title));
  // Unique full quote and title span already checked by schedule evidence.
  if (/["“”]/u.test(text)) text = text.replace(/"[^"“”]+"|“[^"“”]+”/gu, " __title__ ");
  else text = text.replace(titleToken, " __title__ ");
  // Consume date/clock markers and only directly adjacent calendar glue.
  text = text.replace(token("(?:(?:starting(?:\\s+on)?|from|on)\\s+)?(?:today|tomorrow|aaj|kal|आज|कल)(?:\\s+(?:से|को|se))?"), " ");
  text = text.replace(explicitWeekdayRepeatPattern(), " ");
  text = text.replace(token(dayParts + "(?:\\s+को)?"), " ");
  const range = [...text.matchAll(clockRangePattern())];
  if (range.length !== 1 || range[0].index === undefined) return false;
  const end = range[0].index + range[0][0].length;
  const after = text.slice(end).replace(/^\s+(?:तक(?:\s+का)?|tak(?:\s+ka)?|का|ke liye)(?![\p{L}\p{M}\p{N}])/iu, "");
  text = text.slice(0,range[0].index) + " " + after;
  const letters = "s|a|b|c|एस|ए|बी|सी";
  const tierMap: Record<string,string> = {s:"S",a:"A",b:"B",c:"C","एस":"S","ए":"A","बी":"B","सी":"C"};
  const label = "tier|priority|टियर|टिअर|प्रायोरिटी|प्राथमिकता";
  const tierPattern = token(`(?:${label})\\s*[:=]?\\s*(${letters})|(${letters})\\s*[- ]?\\s*(?:tier|टियर)`);
  const tiers = [...text.matchAll(tierPattern)];
  if (tiers.length !== (explicitTier ? 1 : 0) || explicitTier && tierMap[tiers[0][1] ?? tiers[0][2]] !== explicitTier) return false;
  text = text.replace(tierPattern," ");
  // Commas are grammatical separators; no other sentence/control punctuation
  // may survive. Politeness is limited to optional leading/trailing markers.
  text = text.trim().replace(/[.!।]+$/u,"").replace(/,/g," ").replace(/\s+/g," ").trim()
    .replace(/^(?:please|कृपया|प्लीज़|प्लीज)\s+/iu,"").replace(/\s+(?:please|कृपया|प्लीज़|प्लीज)$/iu,"").trim();
  const noun = "(?:tasks?|quests?|habits?|टास्क|काम|हैबिट|आदत)";
  const determiner = "(?:(?:a|one|new|my|एक|नया|नई|मेरे|ek|naya)\\s+)*";
  const localVerb = "(?:बना\\s+दो|बना\\s+दीजिए|बनाओ|बनाइए|रख\\s+दो|रख\\s+दीजिए|जोड़\\s+दो|जोड़\\s+दो|ऐड\\s+कर\\s+दो|add\\s+kar\\s+do|add\\s+karo|create\\s+karo|bana\\s+do|banao|rakh\\s+do|jod\\s+do)";
  const englishCreate = `(?:create|add|make)\\s+${determiner}(?:${noun}\\s+(?:(?:named|called|titled)\\s+)?__title__|__title__\\s+${noun})`;
  const localCreate = `__title__\\s+(?:(?:नाम\\s+का|नाम\\s+की|naam\\s+ka|naam\\s+ki|का|की|ka|ki)\\s+)?${determiner}${noun}\\s+${localVerb}`;
  // Recurrence follow-up may be expressed as a small adjunct to the same
  // task, not another operation. The actual repeat days were bound above.
  const repeatEn = "(?:(?:and\\s+)?(?:make\\s+sure\\s+(?:that\\s+)?)?(?:(?:it|this\\s+task|the\\s+task)\\s+)?(?:repeat|repeats))";
  const repeatHi = "(?:(?:और|एंड|aur|and)\\s+)?(?:(?:ये\\s+भी\\s+)?(?:मेक\\s+श्योर\\s+करना\\s+कि|सुनिश्चित\\s+करो\\s+कि)\\s+)?(?:(?:ये|यह|इस|वो)\\s+टास्क\\s+)?(?:रिपीट\\s+हो|दोहराया\\s+जाए)";
  const plainCreate = new RegExp(`^(?:${englishCreate}|${localCreate})(?:\\s+(?:${repeatEn}|${repeatHi}))?$`, "iu");
  if (plainCreate.test(text)) return true;
  // A standalone activity-time statement followed by an explicit request to
  // add that same activity to the user's tasks; all schedule markers and
  // title have already been consumed and no other clause is accepted.
  const localActivity = "(?:मेरा|मेरी|मेरे|mera|meri)\\s+__title__\\s+(?:का|की|ka|ki)\\s+(?:टाइम|समय|time)\\s+(?:है|hai)";
  const localAdd = `(?:उसको|इसको|इसे|उसके\\s+लिए|usko|isko)\\s+(?:मेरे|मेरी|mere)\\s+${noun}\\s+(?:में|mein|me)\\s+${localVerb}`;
  return new RegExp(`^${localActivity}\\s+${localAdd}\\s+${repeatHi}$`, "iu").test(text);
}

export type IndependentWeeklyTaskCreationEvidence = ExplicitWeeklyTaskSchedule & {
  title: string;
  tier?: "S" | "A" | "B" | "C";
};

/** Independent title discovery is narrower than validating a selected title.
 * Unquoted spans with connective, operation, calendar or option words are
 * not names unless the user quotes them explicitly. */
const independentWeeklyTitleControls = token([
  "and|or|then|but|also|if|unless|when|before|after|otherwise|except|instead|without|not|never|no",
  "create|add|make|delete|remove|erase|complete|finish|start|stop|play|pause|run|schedule|move|rename|update|edit|set|change|send|show|list|ask|explain|tell|say|quote|pretend|example|hypothetical",
  "tasks?|quests?|habits?|backlog|dump|named|called|titled|name|for|from|to|until|at|on|by|in|as|with|today|tomorrow|yesterday|tonight|daily|weekly|week|month|year|every|once|repeat|recurring|priority|tier|deadline|minutes?|hours?|am|pm|morning|afternoon|evening|night|noon|midnight|please|a|an|one|new|my|the|it|time|venue|location|notes|category",
  "zero|two|three|four|five|six|seven|eight|nine|ten|hundred|first|second|third|alternate|alternating|biweekly|fortnightly|monthly|yearly|annually|weekday|weekdays|weekend|weekends|twice|thrice|holidays?|दो|तीन|चार|पाँच|छह|सात|आठ|नौ|दस|बार|पाक्षिक|मासिक|सालाना|महीने",
  "agar|jab|mat|nahi|nahin|aur|ya|phir|baad|pehle|sirf|har|roz|roj|hafte|aaj|kal|subah|savera|dopahar|shaam|sham|raat|baje|se|tak|ka|ki|ke|liye|naam|banao|bana|karo|kar|do|rakh|jod|hata|ho|kya|kyun|mera|meri|mere|ek|naya|usko|isko",
  "अगर|जब|मत|नहीं|और|या|फिर|बाद|पहले|सिर्फ|हर|रोज़|रोज|प्रतिदिन|साप्ताहिक|हफ्ते|हफ़्ते|आज|कल|परसों|सुबह|सवेरे|दोपहर|शाम|रात|बजे|से|तक|का|की|के|लिए|नाम|टास्क|काम|हैबिट|आदत|बैकलॉग|टियर|प्राथमिकता|प्रायोरिटी|बनाओ|बना|बनाइए|दीजिए|करो|कर|दो|रख|जोड़|जोड़|हटा|मिटा|ऐड|हो|है|क्या|क्यों|बताओ|समझाओ|माना|कहूँ|कहना|कृपया|प्लीज़|मेरा|मेरी|मेरे|एक|नया|नई|टाइम|समय|उसको|इसको|इसे|एंड|रिपीट",
].join("|"));

/** Independently prove a complete current weekly creation, without a
 * classifier-selected title. Enumerate only bounded literal name spans
 * adjacent to the task noun or activity-time relation; then require the
 * existing complete affirmative grammar and positive schedule evidence.
 * A complete quoted title is also a candidate, never an embedded command.
 * Ambiguous/partial names and every unknown residue fail closed. */
export function extractIndependentWeeklyTaskCreation(message: string, now: Date, timeZone: string):
  IndependentWeeklyTaskCreationEvidence | null {
  if (typeof message !== "string" || message.length > 800 || /[?？\r\n\u0000-\u001f\u007f<>;]|__title__/iu.test(message)) return null;
  const candidates = new Map<string,string>();
  const remember = (start: number, end: number, quoted = false) => {
    const title = message.slice(start,end).trim();
    const clean = normalize(title);
    // Unquoted discovery intentionally supports at most four ordinary words;
    // longer or control-bearing literal names must be quoted or discovered
    // and checked through the separate classifier-bound route.
    if (!title || title.length > 120 || !quoted &&
        (!/^[\p{L}\p{M}]+(?:\s+[\p{L}\p{M}]+){0,3}$/u.test(title) ||
          [...clean.matchAll(independentWeeklyTitleControls)].length || explicitWeekdays(clean).length)) return;
    candidates.set(`${start}:${end}`,title);
  };
  if (/["“”]/u.test(message)) {
    const quotes = [...message.matchAll(/"([^"“”]+)"|“([^"“”]+)”/gu)];
    if (quotes.length !== 1 || quotes[0].index === undefined) return null;
    const quote = quotes[0];
    if (/["“”]/u.test(message.slice(0,quote.index) + message.slice(quote.index+quote[0].length))) return null;
    remember(quote.index+1,quote.index+quote[0].length-1,true);
  } else {
    const noun = "(?:tasks?|quests?|habits?|टास्क|काम|हैबिट|आदत)";
    const beforeAnchor = token(`(?:(?:नाम\\s+का|नाम\\s+की|naam\\s+ka|naam\\s+ki|का|की|ka|ki)\\s+)?(?:(?:a|one|new|my|एक|नया|नई|मेरे|ek|naya)\\s+)*${noun}|(?:का|की|ka|ki)\\s+(?:टाइम|समय|time)\\s+(?:है|hai)`);
    const afterAnchor = token(`${noun}(?:\\s+(?:named|called|titled))?`);
    const boundedWords = "[\\p{L}\\p{M}]+(?:\\s+[\\p{L}\\p{M}]+){0,3}";
    for(const anchor of message.matchAll(beforeAnchor)) {
      const prefix = message.slice(0,anchor.index);
      // Match a suffix of at most four words; never start inside a word.
      const words = new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])(${boundedWords})\\s+$`,"u").exec(prefix);
      if (!words) continue;
      for(const word of words[1].matchAll(/[\p{L}\p{M}]+/gu)) {
        remember(words.index+word.index!,words.index+words[1].length);
      }
    }
    for(const anchor of message.matchAll(afterAnchor)) {
      const start = anchor.index!+anchor[0].length;
      const suffix = message.slice(start);
      const words = new RegExp(`^\\s+(${boundedWords})(?![\\p{L}\\p{M}\\p{N}])`,"u").exec(suffix);
      if (!words) continue;
      const offset=start+words[0].length-words[1].length;
      for(const word of words[1].matchAll(/[\p{L}\p{M}]+/gu)) {
        remember(offset,offset+word.index!+word[0].length);
      }
    }
  }
  // Bounded argument discovery only. Do not perform expensive repeated
  // calendar proof for unnatural high-cardinality candidate input.
  if (candidates.size > 32) return null;
  const proven: IndependentWeeklyTaskCreationEvidence[] = [];
  const letters = "s|a|b|c|एस|ए|बी|सी";
  const labels = "tier|priority|टियर|टिअर|प्रायोरिटी|प्राथमिकता";
  const tierPattern = token(`(?:${labels})\\s*[:=]?\\s*(${letters})|(${letters})\\s*[- ]?\\s*(?:tier|टियर)`);
  const tierMap:Record<string,NonNullable<IndependentWeeklyTaskCreationEvidence["tier"]>> =
    {s:"S",a:"A",b:"B",c:"C","एस":"S","ए":"A","बी":"B","सी":"C"};
  for(const title of candidates.values()) {
    const masked = scheduleText(message,[title]);
    const tiers = [...masked.matchAll(tierPattern)];
    if (tiers.length > 1) continue;
    const tier = tiers.length ? tierMap[tiers[0][1] ?? tiers[0][2]] : undefined;
    if (tiers.length && !tier) continue;
    const schedule = extractExplicitWeeklyTaskSchedule(message,title,now,timeZone);
    if (!schedule || !hasFullyBoundWeeklyTaskCreation(message,title,now,timeZone,tier)) continue;
    proven.push({title,...schedule,...(tier && {tier})});
    if (proven.length > 1) return null;
  }
  return proven.length === 1 ? proven[0] : null;
}
