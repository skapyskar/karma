import { deadlineFor, type Candidate } from "./schedule";

export type ContextTask = Candidate & {
  deadlineTime?: Date | string | null;
  scheduledDate?: Date | string | null;
  plannedStartTime?: Date | string | null;
  plannedEndTime?: Date | string | null;
  isCompleted?: boolean;
  isSkipped?: boolean;
};

export type ContextSuggestion = { key: string; title: string; body: string };

/** Select one bounded, read-only suggestion from a real task snapshot. */
export function buildContextualSuggestion(input: {
  event: "sync" | "focus-completed";
  tasks: ContextTask[];
  timeZone: string;
  now?: number;
  focusTaskId?: string | null;
}): ContextSuggestion | null {
  const now = input.now ?? Date.now();
  const localDay = localDayKey(now, input.timeZone);
  const open = input.tasks.filter(task => task.id && !task.isCompleted && !task.isSkipped);
  const priority = (tier: string) => ({ S: 0, A: 1, B: 2, C: 3 }[tier as "S" | "A" | "B" | "C"] ?? 4);
  const ranked = [...open].sort((a, b) => priority(a.tier) - priority(b.tier) || deadlineFor(a, input.timeZone) - deadlineFor(b, input.timeZone) || a.title.localeCompare(b.title));

  if (input.event === "focus-completed") {
    const next = ranked.find(task => task.id !== input.focusTaskId);
    if (!next) return null;
    const minutes = Math.min(90, Math.max(15, Math.round(next.allocatedDuration ?? 25)));
    return { key: `focus-completed:${input.focusTaskId ?? "unlinked"}:${next.id}:${localDay}`,
      title: "A gentle next step", body: `Nice focus session. Take a short break, then consider ${next.title} for about ${minutes} minutes.` };
  }

  const overdue = ranked.filter(task => {
    const deadlineValue = task.deadlineTime ?? task.deadline;
    if (!deadlineValue) return false;
    const date = new Date(deadlineValue);
    if (!Number.isFinite(date.getTime())) return false;
    const due = deadlineFor({ ...task, deadline: task.deadlineTime ? null : date, deadlineTime: task.deadlineTime ? date : null }, input.timeZone);
    return due < now;
  }).sort((a, b) => priority(a.tier) - priority(b.tier) || deadlineFor(a, input.timeZone) - deadlineFor(b, input.timeZone));
  if (overdue[0]) return { key: `overdue:${localDay}:${overdue[0].id}`,
    title: "A task may need attention", body: `${overdue[0].title} is past its deadline. Would you like to review or reschedule it?` };

  const upcoming = open.flatMap(task => {
    const start = task.plannedStartTime ? new Date(task.plannedStartTime).getTime() : NaN;
    return Number.isFinite(start) && start >= now && start <= now + 30 * 60_000 ? [{ task, start }] : [];
  }).sort((a, b) => a.start - b.start)[0];
  if (upcoming) return { key: `commitment:${upcoming.task.id}:${new Date(upcoming.start).toISOString()}`,
    title: "Coming up soon", body: `${upcoming.task.title} is scheduled to start soon. You could take a moment to get ready.` };

  const nextCommitment = open.flatMap(task => {
    const start = task.plannedStartTime ? new Date(task.plannedStartTime).getTime() : NaN;
    return Number.isFinite(start) && start > now && start <= now + 3 * 60 * 60_000 ? [{ task, start }] : [];
  }).sort((a, b) => a.start - b.start)[0];
  const nextTask = ranked.find(task => !task.plannedStartTime && task.id !== nextCommitment?.task.id);
  if (nextCommitment && nextTask) {
    const gap = Math.floor((nextCommitment.start - now) / 60_000);
    const estimate = Math.min(60, Math.max(15, Math.round(nextTask.allocatedDuration ?? 25)));
    if (gap >= estimate + 10) return { key: `gap:${nextTask.id}:${nextCommitment.task.id}:${new Date(nextCommitment.start).toISOString()}`,
      title: "A useful opening", body: `There are about ${gap} minutes before ${nextCommitment.task.title}. You could focus on ${nextTask.title} for ${estimate} minutes.` };
  }
  return null;
}

function localDayKey(timestamp: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(timestamp));
  const value = Object.fromEntries(parts.map(item => [item.type, item.value]));
  return `${value.year}-${value.month}-${value.day}`;
}
