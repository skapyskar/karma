/**
 * Remove only an unmistakable destination/date/recurrence suffix when the
 * corresponding structured scheduling field is already present.
 */
export function normalizeScheduledTaskTitle<T extends Record<string, unknown>>(tool: string, input: T): T {
  if (tool !== "create_task" && tool !== "update_task") return input;
  if (typeof input.title !== "string") return input;
  let title = input.title.trim();
  if (input.type === "BACKLOG" && input.list === undefined) {
    title = title.replace(/\s+(?:to|in|into)\s+(?:my|the)\s+backlog$/i, "").trim();
  }
  if (input.scheduledDate !== undefined) {
    title = title.replace(/\s+for\s+(?:today|tomorrow)$/i, "").trim();
  }
  if (input.type === "WEEKLY" && input.repeatDays !== undefined) {
    title = title.replace(/\s+every\s+(?:day|daily|weekday|weekdays|weekend|weekends|monday|tuesday|wednesday|thursday|friday|saturday|sunday)(?:\s*(?:,|and)\s*(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday))*$/i, "").trim();
  }
  return title && title !== input.title ? { ...input, title } : input;
}
