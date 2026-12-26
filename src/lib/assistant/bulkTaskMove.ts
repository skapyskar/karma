import { deadlineFor } from "./schedule";

type BulkTask = {
  id: string;
  title: string;
  tier: string;
  type: string;
  isCompleted: boolean;
  isSkipped?: boolean;
  deadline: Date | null;
  deadlineTime?: Date | null;
  allocatedDuration?: number | null;
};

export type BulkMoveExclusion = { id: string; title: string; reason: "excluded-title" | "due-today" | "past-deadline" };

function parts(date: Date, timeZone: string) {
  const values = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(date).map(part => [part.type, part.value]));
  return { year: Number(values.year), month: Number(values.month), day: Number(values.day), hour: Number(values.hour), minute: Number(values.minute) };
}

function localInstant(value: { year: number; month: number; day: number; hour: number; minute: number }, timeZone: string) {
  const target = Date.UTC(value.year, value.month - 1, value.day, value.hour, value.minute);
  let guess = target;
  for (let attempt = 0; attempt < 4; attempt++) {
    const actual = parts(new Date(guess), timeZone);
    const represented = Date.UTC(actual.year, actual.month - 1, actual.day, actual.hour, actual.minute);
    const correction = target - represented;
    guess += correction;
    if (correction === 0) return new Date(guess);
  }
  return null;
}

export function localDateKey(date: Date, timeZone: string) {
  const value = parts(date, timeZone);
  return `${value.year}-${String(value.month).padStart(2, "0")}-${String(value.day).padStart(2, "0")}`;
}

export function nextLocalDateStart(date: Date, timeZone: string) {
  const value = parts(date, timeZone);
  const next = new Date(Date.UTC(value.year, value.month - 1, value.day + 1));
  return localInstant({ year: next.getUTCFullYear(), month: next.getUTCMonth() + 1, day: next.getUTCDate(), hour: 0, minute: 0 }, timeZone);
}

export function bulkMoveSelection<T extends BulkTask>(input: {
  tasks: T[];
  excludeTitleTerms: string[];
  excludeDueToday: boolean;
  now: Date;
  timeZone: string;
}) {
  const terms = input.excludeTitleTerms.map(term => term.trim().toLocaleLowerCase()).filter(Boolean);
  if (!terms.length || terms.length > 10 || terms.some(term => term.length > 80)) throw new Error("Provide 1 to 10 clear title exclusions.");
  const today = localDateKey(input.now, input.timeZone);
  const included: T[] = [];
  const excluded: BulkMoveExclusion[] = [];
  for (const task of input.tasks) {
    if (task.type !== "DAILY" || task.isCompleted || task.isSkipped) continue;
    if (terms.some(term => task.title.toLocaleLowerCase().includes(term))) {
      excluded.push({ id: task.id, title: task.title, reason: "excluded-title" });
      continue;
    }
    const deadline = deadlineFor({ id: task.id, title: task.title, tier: task.tier, deadline: task.deadline ?? null,
      deadlineTime: task.deadlineTime, allocatedDuration: task.allocatedDuration ?? null }, input.timeZone);
    if (Number.isFinite(deadline)) {
      const deadlineDate = localDateKey(new Date(deadline), input.timeZone);
      if (deadlineDate < today) {
        excluded.push({ id: task.id, title: task.title, reason: "past-deadline" });
        continue;
      }
      if (input.excludeDueToday && deadlineDate === today) {
        excluded.push({ id: task.id, title: task.title, reason: "due-today" });
        continue;
      }
    }
    included.push(task);
  }
  return { included, excluded };
}

export function shiftTimedTaskToDate(task: {
  plannedStartTime?: Date | null;
  plannedEndTime?: Date | null;
}, targetDate: Date, timeZone: string) {
  if (!task.plannedStartTime && !task.plannedEndTime) return null;
  if (!task.plannedStartTime || !task.plannedEndTime) throw new Error("A task has an incomplete time slot; refresh its schedule before moving the batch.");
  const start = parts(task.plannedStartTime, timeZone);
  const end = parts(task.plannedEndTime, timeZone);
  const target = parts(targetDate, timeZone);
  const startDate = localInstant({ ...target, hour: start.hour, minute: start.minute }, timeZone);
  const endDate = localInstant({ ...target, hour: end.hour, minute: end.minute }, timeZone);
  if (!startDate || !endDate || endDate <= startDate) throw new Error("A timed task cannot be moved safely across this date or timezone change.");
  return { plannedStartTime: startDate.toISOString(), plannedEndTime: endDate.toISOString() };
}
