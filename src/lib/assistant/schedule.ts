export interface TimeWindow { start: string; end: string }
export interface ScheduleSlot { taskId: string; title?: string; tier?: string; start: string; end: string; durationMinutes?: number }

interface RecurringWindow { plannedStartTime: Date; plannedEndTime: Date; repeatDays: string | null }

export interface Candidate {
  id: string;
  title: string;
  tier: string;
  deadline: Date | null;
  deadlineTime?: Date | null;
  allocatedDuration: number | null;
}

export type PreferredTimeOfDay = "morning" | "afternoon" | "evening";

export function validateScheduleSlots(slots: ScheduleSlot[]): { valid: boolean; reason?: string } {
  const parsed = slots.map(slot => ({ taskId: slot.taskId, startMs: Date.parse(slot.start), endMs: Date.parse(slot.end) }))
    .sort((a, b) => a.startMs - b.startMs);
  for (let index = 0; index < parsed.length; index++) {
    if (!Number.isFinite(parsed[index].startMs) || !Number.isFinite(parsed[index].endMs)) {
      return { valid: false, reason: `Invalid date in slot for task ${parsed[index].taskId}` };
    }
    if (parsed[index].endMs <= parsed[index].startMs) {
      return { valid: false, reason: `Slot end must be after start for task ${parsed[index].taskId}` };
    }
    if (index > 0 && parsed[index].startMs < parsed[index - 1].endMs) {
      return { valid: false, reason: `Overlapping schedule detected between ${parsed[index - 1].taskId} and ${parsed[index].taskId}` };
    }
  }
  return { valid: true };
}

function zonedParts(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en", { timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(date);
  const value = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return { year: Number(value.year), month: Number(value.month), day: Number(value.day), hour: Number(value.hour), minute: Number(value.minute) };
}

function zonedInstant(parts: ReturnType<typeof zonedParts>, timeZone: string): number | null {
  const target = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
  let guess = target;
  for (let attempt = 0; attempt < 4; attempt++) {
    const local = zonedParts(new Date(guess), timeZone);
    const represented = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute);
    const delta = target - represented;
    if (delta === 0) return guess;
    guess += delta;
  }
  return null;
}

export function deadlineFor(task: Candidate, timeZone: string): number {
  if (task.deadlineTime) return task.deadlineTime.getTime();
  if (!task.deadline) return Number.POSITIVE_INFINITY;
  const due = task.deadline;
  // The backlog date picker stores a date as UTC midnight. Treat that as a
  // calendar-day deadline in the user's timezone, not as midnight at its start.
  if (due.getUTCHours() === 0 && due.getUTCMinutes() === 0 && due.getUTCSeconds() === 0 && due.getUTCMilliseconds() === 0) {
    return zonedInstant({ year: due.getUTCFullYear(), month: due.getUTCMonth() + 1, day: due.getUTCDate(), hour: 23, minute: 59 }, timeZone)
      ?? due.getTime() + 86_340_000;
  }
  return due.getTime();
}

export function expandWeeklyOccupancy(recurring: RecurringWindow[], windows: TimeWindow[], timeZone: string): TimeWindow[] {
  if (!recurring.length || !windows.length) return [];
  const result: TimeWindow[] = [];
  for (const item of recurring) {
    const days = new Set((item.repeatDays ?? "").split(",").map(value => Number(value.trim())).filter(value => Number.isInteger(value) && value >= 0 && value <= 6));
    if (!days.size) continue;
    const startClock = zonedParts(item.plannedStartTime, timeZone);
    const endClock = zonedParts(item.plannedEndTime, timeZone);
    for (const window of windows) {
      const windowStart = Date.parse(window.start);
      const windowEnd = Date.parse(window.end);
      if (!Number.isFinite(windowStart) || !Number.isFinite(windowEnd)) continue;
      const firstDay = zonedParts(new Date(windowStart), timeZone);
      const lastDay = zonedParts(new Date(windowEnd - 1), timeZone);
      const firstDayUtc = Date.UTC(firstDay.year, firstDay.month - 1, firstDay.day);
      const lastDayUtc = Date.UTC(lastDay.year, lastDay.month - 1, lastDay.day);
      for (let offset = 0; offset <= Math.ceil((lastDayUtc - firstDayUtc) / 86_400_000); offset++) {
        const current = new Date(firstDayUtc + offset * 86_400_000);
        const day = { year: current.getUTCFullYear(), month: current.getUTCMonth() + 1, day: current.getUTCDate() };
        const weekday = current.getUTCDay();
        if (!days.has(weekday)) continue;
        let endDay = day;
        if (endClock.hour * 60 + endClock.minute <= startClock.hour * 60 + startClock.minute) {
          const next = new Date(Date.UTC(day.year, day.month - 1, day.day + 1));
          endDay = { year: next.getUTCFullYear(), month: next.getUTCMonth() + 1, day: next.getUTCDate() };
        }
        const start = zonedInstant({ ...day, hour: startClock.hour, minute: startClock.minute }, timeZone);
        const end = zonedInstant({ ...endDay, hour: endClock.hour, minute: endClock.minute }, timeZone);
        if (start !== null && end !== null && end > start && start < windowEnd && end > windowStart) {
          result.push({ start: new Date(start).toISOString(), end: new Date(end).toISOString() });
        }
      }
    }
  }
  return result;
}

export function planAcrossWindows(tasks: Candidate[], occupied: TimeWindow[], windows: TimeWindow[], now = Date.now(), timeZone = "UTC",
  preferredTimeOfDay?: PreferredTimeOfDay) {
  if (!Array.isArray(windows) || windows.length < 1 || windows.length > 14) {
    throw new Error("Choose between one and fourteen daily availability windows");
  }
  const orderedWindows = windows.map(window => ({ window, start: Date.parse(window.start), end: Date.parse(window.end) }))
    .sort((a, b) => a.start - b.start);
  for (let i = 0; i < orderedWindows.length; i++) {
    const current = orderedWindows[i];
    if (!Number.isFinite(current.start) || !Number.isFinite(current.end) || current.end <= current.start || current.end - current.start > 24 * 3600_000) {
      throw new Error("Each availability window must be valid and no longer than one day");
    }
    if (i > 0 && current.start < orderedWindows[i - 1].end) throw new Error("Availability windows cannot overlap");
  }
  const blocks: Array<[number, number]> = occupied.map(slot => [Date.parse(slot.start), Date.parse(slot.end)] as [number, number])
    .filter(([start, end]) => Number.isFinite(start) && Number.isFinite(end) && end > start)
    .sort((a, b) => a[0] - b[0]);
  const priority = (tier: string) => ({ S: 0, A: 1, B: 2, C: 3 }[tier as "S" | "A" | "B" | "C"] ?? 4);
  const orderedTasks = tasks.map((task, index) => ({ task, index })).sort((a, b) => {
    const aDeadline = deadlineFor(a.task, timeZone);
    const bDeadline = deadlineFor(b.task, timeZone);
    return aDeadline - bDeadline || priority(a.task.tier) - priority(b.task.tier) || a.index - b.index;
  });
  const proposedSchedule: Array<{ taskId: string; title: string; tier: string; start: string; end: string; durationMinutes: number; preferenceMatched?: boolean }> = [];
  const focusRecommendations: Array<{ taskId: string; title: string; minutes: number; scheduledStart: string }> = [];
  const unscheduled: Array<{ taskId: string; title: string; reason: string }> = [];
  const preferredWindows = preferredTimeOfDay ? windowsForPreferredTime(orderedWindows.map(item => ({ start: item.start, end: item.end })), timeZone, preferredTimeOfDay) : [];
  for (const { task } of orderedTasks) {
    if (proposedSchedule.length >= 30) {
      unscheduled.push({ taskId: task.id, title: task.title, reason: "This preview is limited to 30 task changes; request another batch" });
      continue;
    }
    const duration = (task.allocatedDuration ?? 30) * 60_000;
    const deadline = deadlineFor(task, timeZone);
    let placed: { start: number; end: number } | null = null;
    if (Number.isFinite(duration) && duration > 0 && duration <= 24 * 60 * 60_000) {
      if (preferredTimeOfDay) placed = findInWindows(preferredWindows, blocks, duration, deadline, now);
      if (!placed) placed = findInWindows(orderedWindows, blocks, duration, deadline, now);
    }
    if (!placed) {
      unscheduled.push({ taskId: task.id, title: task.title, reason: explainUnscheduled(duration, now, deadline, orderedWindows) });
      continue;
    }
    const start = new Date(placed.start).toISOString();
    const end = new Date(placed.end).toISOString();
    const durationMinutes = duration / 60_000;
    const localHour = zonedParts(new Date(placed.start), timeZone).hour;
    const preferenceMatched = preferredTimeOfDay ? matchesPreferredHour(localHour, preferredTimeOfDay) : undefined;
    proposedSchedule.push({ taskId: task.id, title: task.title, tier: task.tier, start, end, durationMinutes,
      ...(preferenceMatched !== undefined && { preferenceMatched }) });
    focusRecommendations.push({ taskId: task.id, title: task.title, minutes: Math.min(180, Math.max(1, Math.round(durationMinutes))), scheduledStart: start });
    blocks.push([placed.start, placed.end + 10 * 60_000]);
    blocks.sort((a, b) => a[0] - b[0]);
  }
  return { windows: orderedWindows.map(({ window }) => window), proposedSchedule, unscheduled, focusRecommendations, breakMinutes: 10 };
}

export function planWithinWindow(tasks: Candidate[], occupied: TimeWindow[], window: TimeWindow, now = Date.now(), timeZone = "UTC",
  preferredTimeOfDay?: PreferredTimeOfDay) {
  const result = planAcrossWindows(tasks, occupied, [window], now, timeZone, preferredTimeOfDay);
  return { window, proposedSchedule: result.proposedSchedule, unscheduled: result.unscheduled,
    focusRecommendations: result.focusRecommendations, breakMinutes: result.breakMinutes };
}

function findInWindows(windows: Array<{ start: number; end: number }>, blocks: Array<[number, number]>, duration: number,
  deadline: number, now: number) {
  for (const { start, end } of windows) {
    let time = Math.ceil(Math.max(now, start) / 60_000) * 60_000;
    for (const [busyStart, busyEnd] of blocks) {
      if (time + duration <= busyStart) break;
      if (time < busyEnd) time = Math.ceil(busyEnd / 60_000) * 60_000;
    }
    if (time + duration <= Math.min(end, deadline)) return { start: time, end: time + duration };
  }
  return null;
}

function windowsForPreferredTime(windows: Array<{ start: number; end: number }>, timeZone: string, preference: PreferredTimeOfDay) {
  const [startHour, endHour] = preference === "morning" ? [6, 12] : preference === "afternoon" ? [12, 17] : [17, 22];
  const result: Array<{ start: number; end: number }> = [];
  for (const window of windows) {
    const first = zonedParts(new Date(window.start), timeZone);
    const last = zonedParts(new Date(window.end - 1), timeZone);
    const firstDay = Date.UTC(first.year, first.month - 1, first.day);
    const lastDay = Date.UTC(last.year, last.month - 1, last.day);
    for (let day = firstDay; day <= lastDay; day += 86_400_000) {
      const date = new Date(day);
      const localDate = { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() };
      const preferredStart = zonedInstant({ ...localDate, hour: startHour, minute: 0 }, timeZone);
      const preferredEnd = zonedInstant({ ...localDate, hour: endHour, minute: 0 }, timeZone);
      if (preferredStart === null || preferredEnd === null) continue;
      const start = Math.max(window.start, preferredStart);
      const end = Math.min(window.end, preferredEnd);
      if (end > start) result.push({ start, end });
    }
  }
  return result.sort((a, b) => a.start - b.start);
}

function matchesPreferredHour(hour: number, preference: PreferredTimeOfDay) {
  return preference === "morning" ? hour >= 6 && hour < 12 : preference === "afternoon" ? hour >= 12 && hour < 17 : hour >= 17 && hour < 22;
}

function explainUnscheduled(duration: number, now: number, deadline: number, windows: Array<{ start: number; end: number }>) {
  if (!Number.isFinite(duration) || duration <= 0 || duration > 24 * 60 * 60_000) return "Its estimated duration is invalid or exceeds one day; update the estimate before scheduling";
  if (deadline <= now) return "Its deadline has passed; review or reschedule the deadline first";
  const candidates = windows.map(({ start, end }) => ({ start: Math.max(start, now), end: Math.min(end, deadline) })).filter(item => item.end > item.start);
  if (!candidates.length) return "There is no remaining available time before its deadline";
  if (candidates.every(item => item.end - item.start < duration)) return "Every remaining availability window is shorter than its estimated duration";
  return "Existing commitments and required 10-minute recovery breaks leave no contiguous slot before its deadline";
}
