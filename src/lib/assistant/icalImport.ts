export type CalendarImportEvent = {
  title: string;
  venue?: string;
  destination: "DAILY" | "WEEKLY";
  tier: "B";
  start: string;
  end: string;
  sourceTimeZone: string;
};

export type CalendarImportResult =
  | { found: false }
  | { found: true; ok: false; error: string }
  | { found: true; ok: true; calendarText: string; events: CalendarImportEvent[] };

const WEEKDAY = new Map(["SU", "MO", "TU", "WE", "TH", "FR", "SA"].map((day, index) => [day, index]));
const DATE_TIME = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z|[+-]\d{4})?$/i;

function partsAt(instant: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(new Date(instant));
  return Object.fromEntries(parts.map(part => [part.type, part.value]));
}

function dateKey(year: number, month: number, day: number) {
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() + 1 !== month || date.getUTCDate() !== day) return null;
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function validZone(value: string) {
  if (!/^[A-Za-z0-9._+-]+(?:\/[A-Za-z0-9._+-]+)*$/.test(value)) return false;
  try { new Intl.DateTimeFormat("en", { timeZone: value }).format(); return true; }
  catch { return false; }
}

function parseDateTime(value: string, timeZone: string): { instant: number; local: string; offset: string } | null {
  const match = DATE_TIME.exec(value);
  if (!match) return null;
  const [, yearText, monthText, dayText, hourText, minuteText, secondText = "00", suffix = ""] = match;
  const year = Number(yearText), month = Number(monthText), day = Number(dayText);
  const hour = Number(hourText), minute = Number(minuteText), second = Number(secondText);
  const key = dateKey(year, month, day);
  if (!key || hour > 23 || minute > 59 || second > 59) return null;
  const local = `${key}T${hourText}:${minuteText}:${secondText}`;
  const wallTime = Date.UTC(year, month - 1, day, hour, minute, second);
  let instant: number;
  if (suffix.toUpperCase() === "Z") instant = wallTime;
  else if (/^[+-]\d{4}$/.test(suffix)) {
    const offset = (Number(suffix.slice(1, 3)) * 60 + Number(suffix.slice(3, 5))) * (suffix[0] === "+" ? 1 : -1);
    if (Math.abs(offset) > 14 * 60) return null;
    instant = wallTime - offset * 60_000;
  } else {
    if (!validZone(timeZone)) return null;
    const offsets = new Set<number>();
    for (let delta = -48; delta <= 48; delta += 6) {
      const sample = wallTime + delta * 3_600_000;
      const localAtSample = partsAt(sample, timeZone);
      const represented = Date.UTC(Number(localAtSample.year), Number(localAtSample.month) - 1,
        Number(localAtSample.day), Number(localAtSample.hour), Number(localAtSample.minute), Number(localAtSample.second));
      offsets.add(Math.round((represented - sample) / 60_000));
    }
    const candidates = [...offsets].map(offset => wallTime - offset * 60_000).filter(candidate => {
      const actual = partsAt(candidate, timeZone);
      return Number(actual.year) === year && Number(actual.month) === month && Number(actual.day) === day &&
        Number(actual.hour) === hour && Number(actual.minute) === minute && Number(actual.second) === second;
    });
    if (candidates.length !== 1) return null; // nonexistent DST time or ambiguous clock-change hour
    instant = candidates[0];
  }
  const offsetMinutes = Math.round((wallTime - instant) / 60_000);
  const sign = offsetMinutes >= 0 ? "+" : "-";
  const absolute = Math.abs(offsetMinutes);
  const offset = `${sign}${String(Math.floor(absolute / 60)).padStart(2, "0")}:${String(absolute % 60).padStart(2, "0")}`;
  return { instant, local, offset };
}

function localTimeAtDate(local: string, timeZone: string, date: string) {
  return parseDateTime(`${date.replaceAll("-", "")}T${local.slice(11, 13)}${local.slice(14, 16)}${local.slice(17, 19)}`, timeZone);
}

function unescapeText(value: string) {
  return value.replace(/\\[nN]/g, "\n").replace(/\\([\\,;])/g, "$1").trim();
}

function property(line: string) {
  const colon = line.indexOf(":");
  if (colon < 1) return null;
  const [name, ...rawParams] = line.slice(0, colon).split(";");
  const params = new Map<string, string>();
  for (const part of rawParams) {
    const equals = part.indexOf("=");
    if (equals > 0) params.set(part.slice(0, equals).toUpperCase(), part.slice(equals + 1).replace(/^"|"$/g, ""));
  }
  return { name: name.toUpperCase(), params, value: line.slice(colon + 1) };
}

function eventPeriods(lines: string[], defaultTimeZone: string): CalendarImportEvent[] {
  const values = new Map<string, ReturnType<typeof property>>();
  let rule: string | null = null;
  for (const line of lines) {
    const entry = property(line);
    if (!entry) continue;
    if (entry.name === "RRULE") rule = entry.value;
    else if (["SUMMARY", "LOCATION", "DTSTART", "DTEND", "STATUS", "RECURRENCE-ID", "EXDATE", "RDATE"].includes(entry.name)) {
      values.set(entry.name, entry);
    }
  }
  if (values.get("STATUS")?.value.toUpperCase() === "CANCELLED") return [];
  if (["RECURRENCE-ID", "EXDATE", "RDATE"].some(name => values.has(name))) {
    throw new Error("This calendar uses recurrence exceptions that Skar cannot safely import yet.");
  }
  const summary = values.get("SUMMARY");
  const startProperty = values.get("DTSTART");
  const endProperty = values.get("DTEND");
  if (!summary || !startProperty || !endProperty) {
    throw new Error("Each calendar event needs a title and timed start/end values. All-day events are not supported.");
  }
  const title = unescapeText(summary.value).replace(/[\s\u0000-\u001f]+/g, " ").trim();
  const venueValue = values.get("LOCATION") ? unescapeText(values.get("LOCATION")!.value).replace(/[\s\u0000-\u001f]+/g, " ").trim() : "";
  if (!title || title.length > 120 || venueValue.length > 200) throw new Error("Calendar title or venue is empty or too long.");
  if ([startProperty, endProperty].some(item => item.params.get("VALUE") === "DATE")) {
    throw new Error("All-day calendar events are not supported; import timed events only.");
  }
  const startHasExplicitZone = /(?:Z|[+-]\d{4})$/i.test(startProperty.value);
  const endHasExplicitZone = /(?:Z|[+-]\d{4})$/i.test(endProperty.value);
  if (startProperty.params.has("TZID") !== endProperty.params.has("TZID")) {
    throw new Error("An event's start and end must use the same time-zone format.");
  }
  if ((startProperty.params.has("TZID") && startHasExplicitZone) || (endProperty.params.has("TZID") && endHasExplicitZone)) {
    throw new Error("A calendar date-time cannot combine TZID with a Z or numeric offset suffix.");
  }
  const numericOffset = /([+-])(\d{2})(\d{2})$/.exec(startProperty.value);
  const offsetLabel = numericOffset ? `UTC${numericOffset[1]}${numericOffset[2]}:${numericOffset[3]}` : "UTC";
  const timeZone = startProperty.params.get("TZID") ?? (startHasExplicitZone ? offsetLabel : defaultTimeZone);
  if (rule && [startProperty, endProperty].some(item => /[+-]\d{4}$/.test(item.value) && !item.params.has("TZID"))) {
    throw new Error("Recurring events with numeric offsets need a TZID so daylight-saving changes can be handled safely.");
  }
  if (startProperty.params.has("TZID") && endProperty.params.has("TZID") &&
      startProperty.params.get("TZID") !== endProperty.params.get("TZID")) {
    throw new Error("An event's start and end use different time zones.");
  }
  const start = parseDateTime(startProperty.value, timeZone);
  const endNumericOffset = /([+-])(\d{2})(\d{2})$/.exec(endProperty.value);
  const endZone = endProperty.params.get("TZID") ?? (endHasExplicitZone
    ? endNumericOffset ? `UTC${endNumericOffset[1]}${endNumericOffset[2]}:${endNumericOffset[3]}` : "UTC"
    : timeZone);
  const end = parseDateTime(endProperty.value, endZone);
  if (!start || !end || end.instant <= start.instant || end.instant - start.instant > 24 * 60 * 60_000) {
    throw new Error("Calendar event time or time zone is invalid, ambiguous, or spans more than one day.");
  }

  let weekdays = [new Date(Date.parse(`${start.local}Z`)).getUTCDay()];
  if (rule) {
    const fields = new Map(rule.split(";").map(field => {
      const [key, ...rest] = field.split("=");
      return [key.toUpperCase(), rest.join("=").toUpperCase()];
    }));
    if (fields.get("FREQ") !== "WEEKLY" || fields.has("COUNT") || fields.has("UNTIL") ||
        fields.has("BYMONTH") || fields.has("BYMONTHDAY") || fields.has("BYSETPOS") ||
        (fields.has("INTERVAL") && fields.get("INTERVAL") !== "1") ||
        [...fields.keys()].some(key => !["FREQ", "BYDAY", "INTERVAL", "WKST"].includes(key))) {
      throw new Error("Only simple weekly calendar recurrences without an end date or exceptions are supported.");
    }
    if (fields.has("WKST") && !WEEKDAY.has(fields.get("WKST")!)) throw new Error("Calendar recurrence has an invalid week start day.");
    weekdays = fields.has("BYDAY") ? fields.get("BYDAY")!.split(",").map(day => {
      if (!WEEKDAY.has(day)) throw new Error("Only unnumbered weekly weekdays are supported in calendar recurrence.");
      return WEEKDAY.get(day)!;
    }) : weekdays;
    if (!weekdays.length || new Set(weekdays).size !== weekdays.length) throw new Error("Calendar recurrence contains duplicate or missing weekdays.");
  }
  return weekdays.map(weekday => {
    const startDate = new Date(Date.parse(`${start.local}Z`));
    const weekStart = new Date(Date.UTC(startDate.getUTCFullYear(), startDate.getUTCMonth(), startDate.getUTCDate() - startDate.getUTCDay()));
    let day = new Date(weekStart.getTime() + weekday * 86_400_000);
    const recurrenceStartDay = Date.UTC(startDate.getUTCFullYear(), startDate.getUTCMonth(), startDate.getUTCDate());
    if (day.getTime() < recurrenceStartDay) day = new Date(day.getTime() + 7 * 86_400_000);
    const localDate = day.toISOString().slice(0, 10);
    const localStart = rule ? localTimeAtDate(start.local, timeZone, localDate) : start;
    const localEnd = rule ? localTimeAtDate(end.local, endZone, localDate) : end;
    if (!localStart || !localEnd || localEnd.instant <= localStart.instant || localEnd.instant - localStart.instant > 24 * 60 * 60_000) {
      throw new Error("A recurring event falls in an invalid or ambiguous local time.");
    }
    return { title, ...(venueValue && { venue: venueValue }), destination: rule ? "WEEKLY" as const : "DAILY" as const,
      tier: "B" as const, start: `${localStart.local.slice(0, 16)}${localStart.offset}`,
      end: `${localEnd.local.slice(0, 16)}${localEnd.offset}`, sourceTimeZone: timeZone };
  });
}

/** Parse a safe, bounded subset of iCalendar data without sending the raw file to the model. */
export function parseIcsTimetable(source: string, defaultTimeZone = "UTC"): CalendarImportResult {
  const calendars = source.match(/BEGIN:VCALENDAR/gi) ?? [];
  if (calendars.length > 1) {
    return { found: true, ok: false, error: "Paste one VCALENDAR block at a time; multiple calendar blocks are not supported." };
  }
  const begin = /BEGIN:VCALENDAR\s*/i.exec(source);
  if (!begin) return { found: false };
  const endMatch = /END:VCALENDAR/i.exec(source.slice(begin.index));
  if (!endMatch) return { found: true, ok: false, error: "The calendar is incomplete; include its END:VCALENDAR line and try again." };
  const calendarText = source.slice(begin.index, begin.index + endMatch.index + endMatch[0].length);
  if (new TextEncoder().encode(calendarText).length > 50_000) {
    return { found: true, ok: false, error: "This calendar is too large to paste at once. Split it into smaller calendar imports." };
  }
  const unfolded = calendarText.replace(/\r?\n[ \t]/g, "").split(/\r?\n/);
  const events: CalendarImportEvent[] = [];
  let current: string[] | null = null;
  try {
    for (const line of unfolded) {
      if (/^BEGIN:VEVENT$/i.test(line)) {
        if (current) throw new Error("Nested calendar events are invalid.");
        current = [];
      } else if (/^END:VEVENT$/i.test(line)) {
        if (!current) throw new Error("Calendar event boundary is invalid.");
        events.push(...eventPeriods(current, defaultTimeZone));
        current = null;
        if (events.length > 60) throw new Error("This calendar contains more than 60 periods. Split it into smaller imports; no entries were added.");
      } else if (current) current.push(line);
    }
    if (current) throw new Error("The calendar contains an incomplete event.");
    if (!events.length) throw new Error("No supported timed calendar events were found.");
    return { found: true, ok: true, calendarText, events };
  } catch (error) {
    return { found: true, ok: false, error: error instanceof Error ? error.message : "Calendar could not be parsed safely." };
  }
}
