import { dayKey } from "../dates";

interface AgendaRow {
  id: string;
  type?: unknown;
  scheduledDate?: unknown;
  templateId?: unknown;
  repeatDays?: unknown;
  isSkipped?: unknown;
  isCompleted?: unknown;
}

/** A pending day consists of real daily rows plus due, not-yet-instantiated habits. */
export function selectOpenAgendaTasks<T extends AgendaRow>(tasks: readonly T[], date = new Date(), skippedTemplates: ReadonlySet<string> = new Set()): T[] {
  const key = dayKey(date);
  const daily = tasks.filter(task => {
    if (task.type !== "DAILY" || !task.scheduledDate) return false;
    const scheduled = new Date(String(task.scheduledDate));
    return Number.isFinite(scheduled.getTime()) && dayKey(scheduled) === key;
  });
  const instantiated = new Set(daily.map(task => task.templateId));
  const templates = tasks.filter(task => task.type === "WEEKLY" &&
    String(task.repeatDays ?? "").split(",").includes(String(date.getDay())) &&
    !instantiated.has(task.id) && !skippedTemplates.has(task.id));
  return [...daily, ...templates].filter(task => task.isSkipped !== true && task.isCompleted !== true);
}
