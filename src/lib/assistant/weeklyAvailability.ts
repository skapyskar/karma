export interface WeeklyAvailabilityWindow {
  days: number[];
  start: string;
  end: string;
}

export interface AvailabilityException {
  date: string;
  windows: Array<{ start: string; end: string }>;
}

export interface WeeklyAvailabilityProfile {
  version: 1;
  timeZone: string;
  weeklyWindows: WeeklyAvailabilityWindow[];
  dateOverrides: AvailabilityException[];
}

export interface AvailabilityWindow { start: string; end: string }

const clockPattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const datePattern = /^\d{4}-\d{2}-\d{2}$/;

function validDate(value: string) {
  if (!datePattern.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() + 1 === month && date.getUTCDate() === day;
}

function validClockWindow(window: { start: unknown; end: unknown }): window is { start: string; end: string } {
  return typeof window.start === "string" && typeof window.end === "string" &&
    clockPattern.test(window.start) && clockPattern.test(window.end) && window.start !== window.end;
}

export function validateWeeklyAvailabilityProfile(value: unknown): WeeklyAvailabilityProfile | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const candidate = value as Record<string, unknown>;
  if (candidate.version !== 1 || typeof candidate.timeZone !== "string" || candidate.timeZone.length > 80 ||
      !Array.isArray(candidate.weeklyWindows) || candidate.weeklyWindows.length > 56 ||
      !Array.isArray(candidate.dateOverrides) || candidate.dateOverrides.length > 120) return null;
  try { new Intl.DateTimeFormat("en", { timeZone: candidate.timeZone }).format(); }
  catch { return null; }
  const weeklyWindows: WeeklyAvailabilityWindow[] = [];
  for (const raw of candidate.weeklyWindows) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const window = raw as Record<string, unknown>;
    if (!Array.isArray(window.days) || !window.days.length || window.days.length > 7 ||
        !window.days.every(day => Number.isInteger(day) && Number(day) >= 0 && Number(day) <= 6) ||
        new Set(window.days).size !== window.days.length || !validClockWindow({ start: window.start, end: window.end })) return null;
    weeklyWindows.push({ days: [...window.days] as number[], start: window.start as string, end: window.end as string });
  }
  const dateOverrides: AvailabilityException[] = [];
  const seenDates = new Set<string>();
  for (const raw of candidate.dateOverrides) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const override = raw as Record<string, unknown>;
    if (typeof override.date !== "string" || !validDate(override.date) || seenDates.has(override.date) ||
        !Array.isArray(override.windows) || override.windows.length > 8) return null;
    if (!override.windows.every(window => window && typeof window === "object" && !Array.isArray(window) &&
        validClockWindow(window as { start: unknown; end: unknown }))) return null;
    seenDates.add(override.date);
    dateOverrides.push({ date: override.date, windows: override.windows as Array<{ start: string; end: string }> });
  }
  return { version: 1, timeZone: candidate.timeZone, weeklyWindows, dateOverrides };
}

function localParts(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en", { timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(date);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return { year: Number(values.year), month: Number(values.month), day: Number(values.day),
    hour: Number(values.hour), minute: Number(values.minute) };
}

function localInstant(parts: ReturnType<typeof localParts>, timeZone: string): number | null {
  const target = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
  let guess = target;
  for (let attempt = 0; attempt < 5; attempt++) {
    const local = localParts(new Date(guess), timeZone);
    const difference = target - Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute);
    if (difference === 0) return guess;
    guess += difference;
  }
  return null;
}

function localDateKey(parts: Pick<ReturnType<typeof localParts>, "year" | "month" | "day">) {
  return String(parts.year).padStart(4, "0") + "-" + String(parts.month).padStart(2, "0") + "-" + String(parts.day).padStart(2, "0");
}

/** Expands a saved weekly profile into local-time windows for at most 31 calendar days. */
export function expandWeeklyAvailability(
  profile: WeeklyAvailabilityProfile,
  from: Date,
  days: number,
): AvailabilityWindow[] {
  if (!Number.isInteger(days) || days < 1 || days > 31 || !Number.isFinite(from.getTime())) {
    throw new Error("Availability expansion needs a valid start and 1–31 days");
  }
  const validated = validateWeeklyAvailabilityProfile(profile);
  if (!validated) throw new Error("Saved weekly availability is invalid");
  const overrides = new Map(validated.dateOverrides.map(item => [item.date, item.windows]));
  const result: AvailabilityWindow[] = [];
  const first = localParts(from, validated.timeZone);
  const firstUtc = Date.UTC(first.year, first.month - 1, first.day);
  const rangeStart = from.getTime();
  const lastDate = new Date(firstUtc + days * 86_400_000);
  const rangeEndParts = { year: lastDate.getUTCFullYear(), month: lastDate.getUTCMonth() + 1, day: lastDate.getUTCDate() };
  const rangeEnd = localInstant({ ...rangeEndParts, hour: 0, minute: 0 }, validated.timeZone) ?? rangeStart + days * 86_400_000;

  for (let offset = 0; offset < days; offset++) {
    const date = new Date(firstUtc + offset * 86_400_000);
    const parts = { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() };
    const dateKey = localDateKey(parts);
    const weekday = date.getUTCDay();
    const rules = overrides.has(dateKey)
      ? overrides.get(dateKey)!
      : validated.weeklyWindows.filter(window => window.days.includes(weekday));
    for (const rule of rules) {
      const [startHour, startMinute] = rule.start.split(":").map(Number);
      const [endHour, endMinute] = rule.end.split(":").map(Number);
      const start = localInstant({ ...parts, hour: startHour, minute: startMinute }, validated.timeZone);
      const overnight = endHour * 60 + endMinute < startHour * 60 + startMinute;
      const endDate = overnight ? new Date(Date.UTC(parts.year, parts.month - 1, parts.day + 1)) : date;
      const endParts = { year: endDate.getUTCFullYear(), month: endDate.getUTCMonth() + 1, day: endDate.getUTCDate() };
      const end = localInstant({ ...endParts, hour: endHour, minute: endMinute }, validated.timeZone);
      if (start === null || end === null || end <= start || end <= rangeStart || end > rangeEnd) continue;
      if (overnight && overrides.has(localDateKey(endParts))) continue;
      result.push({ start: new Date(start).toISOString(), end: new Date(end).toISOString() });
    }
  }
  result.sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  for (let index = 1; index < result.length; index++) {
    if (Date.parse(result[index].start) < Date.parse(result[index - 1].end)) {
      throw new Error("Weekly availability windows overlap after timezone expansion");
    }
  }
  return result;
}
