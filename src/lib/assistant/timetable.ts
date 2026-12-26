import { TaskDomainError, type CreateTaskInput } from "../services/taskService";

export const MAX_TIMETABLE_PERIODS = 60;

const timestamp = /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::00)?(?:Z|[+-]\d{2}:\d{2})$/;

function periodDate(value: unknown) {
  if (typeof value !== "string" || !timestamp.test(value)) {
    throw new TaskDomainError("Each period needs a date, time and time zone.");
  }
  const day = value.slice(0, 10);
  const calendarDate = new Date(day + "T00:00:00Z");
  const instant = Date.parse(value);
  if (!Number.isFinite(instant) || !Number.isFinite(calendarDate.getTime()) || calendarDate.toISOString().slice(0, 10) !== day) {
    throw new TaskDomainError("A timetable period has an invalid date.");
  }
  return { instant, day, weekday: calendarDate.getUTCDay(), time: value.slice(11, 16) };
}

export function timetableTasks(items: unknown): CreateTaskInput[] {
  if (!Array.isArray(items) || items.length < 1 || items.length > MAX_TIMETABLE_PERIODS) {
    throw new TaskDomainError(`Choose between 1 and ${MAX_TIMETABLE_PERIODS} timetable periods.`);
  }
  const periods = items.map((item: unknown) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new TaskDomainError("Invalid timetable period.");
    const { title, destination, tier, venue, start, end } = item as Record<string, unknown>;
    if (typeof title !== "string" || !title.trim() || title.trim().length > 120 ||
        (venue !== undefined && (typeof venue !== "string" || venue.trim().length > 200)) ||
        (destination !== "DAILY" && destination !== "WEEKLY" && destination !== "BACKLOG") ||
        (tier !== "S" && tier !== "A" && tier !== "B" && tier !== "C")) {
      throw new TaskDomainError("Each period needs a title, destination and valid priority.");
    }
    const from = periodDate(start);
    const to = periodDate(end);
    const duration = (to.instant - from.instant) / 60_000;
    if (from.day !== to.day || !Number.isInteger(duration) || duration <= 0 || duration > 1440 || from.time >= to.time) {
      throw new TaskDomainError("Each period must start and end in order on the same day.");
    }
    const input: CreateTaskInput = {
      title: title.trim(), venue: typeof venue === "string" ? venue.trim() || null : null,
      type: destination, tier, category: "ACADEMICS",
      plannedDate: String(start), plannedStartTime: String(start), plannedEndTime: String(end),
      allocatedDuration: duration,
      ...(destination === "DAILY" && { scheduledDate: String(start) }),
      ...(destination === "WEEKLY" && { repeatDays: String(from.weekday) }),
    };
    return { input, from, to };
  });
  const seen = new Set<string>();
  for (const { input, from, to } of periods) {
    const key = JSON.stringify([input.title.toLowerCase(), input.type,
      input.type === "WEEKLY" ? from.weekday : from.day, from.time, to.time]);
    if (seen.has(key)) throw new TaskDomainError("The timetable contains a duplicate period.");
    seen.add(key);
  }
  return periods.sort((a, b) => a.from.instant - b.from.instant).map(({ input }) => input);
}
