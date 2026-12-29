import { dayStart } from "../dates";
import type { OutboxMutation } from "./db";

export function projectTasks(
  confirmed: Record<string, unknown>[], pending: OutboxMutation[], userId: string
) {
  const tasks = new Map(confirmed.map(task => [task.id, task]));
  const blockedEntities = new Set<string>();
  for (const { entityType, operation, entityId, payload, createdAt, rejected, conflictServerTask } of pending) {
    if (entityType !== "TASK") continue;
    if (!entityId) continue;
    const instanceId = typeof payload.instanceId === "string" ? payload.instanceId : undefined;
    // Once the server rejects or conflicts an operation, later operations for
    // that entity are not eligible for sync until the user resolves it. Keep
    // that same boundary in effective state so reads cannot report an
    // uncommitted proposal as if it were authoritative.
    if (rejected || conflictServerTask) {
      blockedEntities.add(entityId);
      if (instanceId) blockedEntities.add(instanceId);
      continue;
    }
    if (blockedEntities.has(entityId) || (instanceId && blockedEntities.has(instanceId))) continue;
    const task = tasks.get(entityId);
    if (operation === "DELETE_TASK") tasks.delete(entityId);
    else if (operation === "SKIP_HABIT_OCCURRENCE" || operation === "RESTORE_HABIT_OCCURRENCE") {
      const template = tasks.get(entityId);
      if (instanceId && template) {
        const current = tasks.get(instanceId);
        const plannedDay = typeof payload.scheduledDate === "string"
          ? /^\d{4}-\d{2}-\d{2}$/.test(payload.scheduledDate)
            ? new Date(`${payload.scheduledDate}T12:00:00`)
            : new Date(payload.scheduledDate)
          : new Date(createdAt);
        const hasExistingOccurrence = !!current;
        tasks.set(instanceId, { ...template, ...current, id: instanceId, type: "DAILY", templateId: entityId,
          plannedDate: plannedDay.toISOString(), scheduledDate: plannedDay.toISOString(),
          isSkipped: operation === "SKIP_HABIT_OCCURRENCE",
          ...(!hasExistingOccurrence && { isCompleted: false, completedFrequency: 0 }),
          version: Number(current?.version ?? 0) + 1, _pendingLocal: true });
      }
    }
    else if (operation === "CREATE_TASK") {
      if (payload.pasteTimeZone && rejected) continue;
      const fields = { ...payload };
      delete fields.pasteTimeZone;
      tasks.set(entityId, { type: "DAILY", tier: "C", category: "LIFE", frequency: 1,
        plannedDate: payload.scheduledDate ?? new Date(createdAt).toISOString(),
        ...fields, id: entityId, userId, version: 1, completedFrequency: 0, isCompleted: false, _pendingLocal: true });
    } else if (task) {
      if (operation === "UPDATE_TASK") {
        const scheduled = payload.plannedDate !== undefined ? payload.plannedDate : payload.scheduledDate;
        tasks.set(entityId, { ...task, ...payload,
          ...(scheduled !== undefined && { scheduledDate: scheduled, plannedDate: scheduled ?? new Date(createdAt).toISOString() }),
          version: Number(task.version ?? 1) + 1, _pendingLocal: true });
      } else {
        const frequency = Number(task.frequency ?? 1);
        const delta = Number(payload.count ?? 1) * (operation === "COMPLETE_TASK" ? 1 : -1);
        const progress = Math.min(frequency, Math.max(0, Number(task.completedFrequency ?? 0) + delta));
        const optimistic = { ...task, version: Number(task.version ?? 1) + 1, completedFrequency: progress,
          isCompleted: progress >= frequency, completedAt: progress >= frequency ? new Date(createdAt).toISOString() : null, _pendingLocal: true };
        if (task.type === "WEEKLY" && typeof payload.instanceId === "string") {
          const date = dayStart(new Date(createdAt)).toISOString();
          tasks.set(payload.instanceId, { ...optimistic, id: payload.instanceId, version: 1,
            type: "DAILY", templateId: entityId, plannedDate: date, scheduledDate: date });
        } else tasks.set(entityId, optimistic);
      }
    }
  }
  return [...tasks.values()];
}
