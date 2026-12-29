import type { Task } from "../../prisma/generated/client";
import { Category, TaskTier, TaskType } from "../../prisma/generated/enums";
import { dayKey, dayStart, daysBetween, habitWeekdays } from "./dates";

const format = "karma/task@1";
const dateFields = ["plannedDate", "scheduledDate", "deadline", "deadlineTime", "plannedStartTime", "plannedEndTime"] as const;
type DateField = typeof dateFields[number];
type TaskDetails = Pick<Task, "title" | "description" | "venue" | "type" | "tier" | "category" | "repeatDays" | "allocatedDuration" | "frequency">;
type TaskCopy = TaskDetails & Record<DateField, string | null>;
export type TaskCopySource = TaskDetails & Pick<Task, DateField>;
type Destination = { type: Task["type"]; weekday?: number };
export type TaskPaste = TaskCopy & { pasteTimeZone?: string };

export function copyTaskText(task: TaskCopySource) {
  const { title, description, venue, type, tier, category, repeatDays, allocatedDuration, frequency } = task;
  const dates = Object.fromEntries(dateFields.map(key => [key, task[key] ? new Date(task[key]).toISOString() : null]));
  return JSON.stringify({ format, task: {
    title, description, venue, type, tier, category, repeatDays, allocatedDuration, frequency, ...dates,
  } }, null, 2);
}

function readTaskCopy(text: string): TaskCopy {
  let data;
  try { data = JSON.parse(text); } catch { /* The clipboard may contain ordinary text. */ }
  const task = data?.task;
  const optionalText = (value: unknown, limit: number) => value == null ||
    (typeof value === "string" && value.length <= limit);
  if (data?.format !== format || typeof task?.title !== "string" || !task.title.trim() || task.title.length > 200 ||
      !Object.values(TaskType).includes(task.type) || !Object.values(TaskTier).includes(task.tier) ||
      !Object.values(Category).includes(task.category) || !optionalText(task.description, 100_000) ||
      !optionalText(task.venue, 200) || (task.repeatDays != null && !/^[0-6](,[0-6]){0,6}$/.test(task.repeatDays)) ||
      (task.allocatedDuration != null && (!Number.isSafeInteger(task.allocatedDuration) || task.allocatedDuration < 1)) ||
      !Number.isSafeInteger(task.frequency) || task.frequency < 1 || task.frequency > 50 ||
      dateFields.some(key => task[key] != null && (typeof task[key] !== "string" || !Number.isFinite(Date.parse(task[key]))))) {
    throw new Error("Copy a Karma task first. The clipboard doesn’t contain a valid task.");
  }
  const { title, description, venue, type, tier, category, repeatDays, allocatedDuration, frequency } = task;
  return { title, description, venue, type, tier, category, repeatDays, allocatedDuration, frequency,
    plannedDate: task.plannedDate ?? null, scheduledDate: task.scheduledDate ?? null,
    deadline: task.deadline ?? null, deadlineTime: task.deadlineTime ?? null,
    plannedStartTime: task.plannedStartTime ?? null, plannedEndTime: task.plannedEndTime ?? null };
}

export function prepareTaskPaste(text: string, destination: Destination, today = new Date()): TaskPaste {
  const task = readTaskCopy(text);
  const { type } = destination;
  if (type === "BACKLOG") return { ...task, type, scheduledDate: null, repeatDays: null };

  const target = dayStart(today);
  const sourceDays = habitWeekdays(task.repeatDays);
  const repeatDays = type === "WEEKLY"
    ? String(destination.weekday ?? (sourceDays.length && task.type === "WEEKLY" ? sourceDays.join(",") : today.getDay()))
    : null;
  const weekDays = habitWeekdays(repeatDays);
  if (weekDays.length) target.setDate(target.getDate() + Math.min(...weekDays.map(day => (day - today.getDay() + 7) % 7)));
  const anchor = task.plannedStartTime ?? task.scheduledDate ?? task.plannedDate ?? task.deadlineTime ?? task.deadline;
  const shift = (value: string | null) => {
    if (!value || !anchor) return null;
    const source = new Date(value);
    const date = new Date(target);
    date.setDate(date.getDate() + daysBetween(new Date(anchor), source));
    date.setHours(source.getHours(), source.getMinutes(), source.getSeconds(), source.getMilliseconds());
    return date.toISOString();
  };
  const start = shift(task.plannedStartTime);
  const end = shift(task.plannedEndTime);
  if ((start || end) && (!start || !end || Date.parse(end) <= Date.parse(start))) {
    throw new Error("This task’s time range is incomplete or invalid. Fix its schedule before copying.");
  }
  const scheduled = new Date(target);
  scheduled.setHours(12);
  return { ...task, type, repeatDays, plannedDate: scheduled.toISOString(),
    scheduledDate: type === "DAILY" ? scheduled.toISOString() : null,
    deadline: shift(task.deadline), deadlineTime: shift(task.deadlineTime),
    plannedStartTime: start, plannedEndTime: end,
    ...(start && { pasteTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }),
  };
}

export function pasteScheduleConflict(candidate: Record<string, unknown>, tasks: Record<string, unknown>[]) {
  const start = Date.parse(String(candidate.plannedStartTime ?? ""));
  const end = Date.parse(String(candidate.plannedEndTime ?? ""));
  const timeZone = String(candidate.pasteTimeZone ?? "");
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return "The pasted task has an invalid time range.";
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat("en-GB", {
      timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
      second: "2-digit", hourCycle: "h23",
    });
  } catch { return "The pasted task has an invalid time zone."; }

  // Put each timestamp on the local calendar and compare recurring intervals by weekday.
  const wallTime = (date: number) => {
    const parts = Object.fromEntries(formatter.formatToParts(date).map(part => [part.type, Number(part.value)]));
    return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  };
  const day = 86_400_000;
  const week = 7 * day;
  const wallStart = wallTime(start), wallEnd = wallTime(end);
  const hhmm = (value: number) => new Date(value).toISOString().slice(11, 16);
  const describe = (task: Record<string, unknown>, from: number, to: number) =>
    `Time clash with “${String(task.title)}” (${hhmm(from)}–${hhmm(to)}). Task wasn’t pasted.`;
  const overlaps = (s: number, e: number, otherStart: number, otherEnd: number) => s < otherEnd && e > otherStart;
  const recurring = (task: Record<string, unknown>, from: number, to: number) => {
    const weekday = new Date(from).getUTCDay();
    const days = habitWeekdays(typeof task.repeatDays === "string" ? task.repeatDays : null);
    return days.map(index => {
      const shift = (index - weekday) * day;
      return [from + shift, to + shift] as const;
    });
  };
  const periodicOverlap = (s: number, e: number, otherStart: number, otherEnd: number) => {
    const offset = Math.floor((s - otherStart) / week) * week;
    return overlaps(s, e, otherStart + offset, otherEnd + offset) ||
      overlaps(s, e, otherStart + offset + week, otherEnd + offset + week);
  };

  const candidateRepeats = candidate.type === "WEEKLY";
  const periods = candidateRepeats ? recurring(candidate, wallStart, wallEnd) : [[wallStart, wallEnd]];
  for (const task of tasks) {
    if (task.type === "BACKLOG" || (candidate.id && task.id === candidate.id)) continue;
    const otherStart = Date.parse(String(task.plannedStartTime ?? ""));
    const otherEnd = Date.parse(String(task.plannedEndTime ?? ""));
    if (!Number.isFinite(otherStart) || !Number.isFinite(otherEnd) || otherEnd <= otherStart) continue;
    if (!candidateRepeats && task.type !== "WEEKLY") {
      if (overlaps(start, end, otherStart, otherEnd)) return describe(task, wallTime(otherStart), wallTime(otherEnd));
      continue;
    }
    const from = wallTime(otherStart), to = wallTime(otherEnd);
    if (task.type === "WEEKLY") {
      if (periods.some(([s, e]) => recurring(task, from, to).some(([a, b]) => periodicOverlap(s, e, a, b)))) {
        return describe(task, from, to);
      }
    } else if (from >= Math.floor(wallStart / day) * day &&
        periods.some(([s, e]) => periodicOverlap(from, to, s, e))) {
      return describe(task, from, to);
    }
  }
  return null;
}

export function compareQuestSchedule(a: Task, b: Task) {
  const date = (a.scheduledDate ? dayKey(new Date(a.scheduledDate)) : "9999")
    .localeCompare(b.scheduledDate ? dayKey(new Date(b.scheduledDate)) : "9999");
  const start = (task: Task) => task.plannedStartTime ? new Date(task.plannedStartTime).getTime() : Infinity;
  return date || (start(a) - start(b) || 0);
}
