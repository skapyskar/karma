type PendingMutation = {
  operation: string;
  entityId?: string;
  payload: Record<string, unknown>;
  rejected?: boolean;
  conflictServerTask?: unknown;
};

type LocalTaskTitle = { id: string; title: string };

const actionLabels: Record<string, string> = {
  CREATE_TASK: "Added",
  UPDATE_TASK: "Updated",
  DELETE_TASK: "Deleted",
  COMPLETE_TASK: "Completed",
  UNCOMPLETE_TASK: "Reopened",
};

/** Describe queued task operations without returning mutation payloads or server error text. */
export function formatPendingSyncSummary(mutations: readonly PendingMutation[], tasks: readonly LocalTaskTitle[]) {
  if (mutations.length === 0) return "Everything is synced.";
  const taskById = new Map(tasks.map(task => [task.id, task]));
  const rows = mutations.slice(0, 8).map(mutation => {
    const task = mutation.entityId ? taskById.get(mutation.entityId) : undefined;
    const payloadTitle = typeof mutation.payload.title === "string" ? mutation.payload.title : undefined;
    const title = (task?.title ?? payloadTitle ?? "task").slice(0, 100);
    const action = actionLabels[mutation.operation] ?? "Changed";
    const state = mutation.rejected || mutation.conflictServerTask ? "needs attention" : "waiting to sync";
    return `• ${action} “${title}” — ${state}`;
  });
  if (mutations.length > rows.length) rows.push(`Plus ${mutations.length - rows.length} more queued changes.`);
  const conflicts = mutations.filter(mutation => mutation.rejected || mutation.conflictServerTask).length;
  return [`${mutations.length} task change${mutations.length === 1 ? "" : "s"} not yet synced${conflicts ? `; ${conflicts} need attention` : ""}.`, ...rows].join("\n");
}
