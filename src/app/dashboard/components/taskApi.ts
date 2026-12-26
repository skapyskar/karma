"use client";

import { commitReviewedWorkflow } from "@/lib/assistant/localWorkflowCommit";
import type { CompletionProof } from "@/lib/assistant/durableCompletion";
import { calendarDateInput, dayKey, dayStart } from "@/lib/dates";
import type { RewardEvent } from "../../components/RewardLayer";
import { enqueueReviewedTaskUpdate, enqueueOfflineMutation, enqueueOfflineTaskBatch, enqueueOfflineTaskCreations, enqueueOfflineTaskMutations, generateMutationId, getOfflineSnapshot, getSyncStatus, synchronizeNow } from "@/lib/offline/syncEngine";
import { createMutationSyncScheduler } from "@/lib/offline/mutationSyncScheduler";

let activeOfflineUserId: string | null = null;
let offlineAccountEpoch = 0;
const mutationSync = createMutationSyncScheduler(() => Date.now(), (delay, run) => {
  const timer = window.setTimeout(run, delay);
  return () => window.clearTimeout(timer);
});

function scheduleTaskSync(userId: string) {
  if (activeOfflineUserId !== userId || !navigator.onLine) return;
  mutationSync.request(userId, () => {
    if (activeOfflineUserId !== userId || !navigator.onLine) return;
    void getSyncStatus(userId).then(status => {
      // Another event may already have drained the durable outbox.
      if (activeOfflineUserId === userId && navigator.onLine && status.pendingCount > status.conflicts.length) {
        return synchronizeNow(userId, true);
      }
    }).catch(() => {});
  });
}

export function setActiveOfflineUserId(userId: string | null) {
  if (activeOfflineUserId && activeOfflineUserId !== userId) mutationSync.cancel(activeOfflineUserId);
  if (activeOfflineUserId !== userId) offlineAccountEpoch++;
  activeOfflineUserId = userId;
}
export function getActiveOfflineUserId(): string | null {
  return activeOfflineUserId;
}

export function getOfflineAccountEpoch(): number {
  return offlineAccountEpoch;
}

export interface CompleteResponse extends RewardEvent {
  success: boolean;
  syncState?: "queued";
  isFullyCompleted: boolean;
  newCompletedFrequency: number;
}

async function call<T>(
  operation: Parameters<typeof enqueueOfflineMutation>[1],
  body: Record<string, unknown>, entityId: string, pendingResult: T
): Promise<(T & { syncState: "queued" }) | null> {
  body = { ...body,
    timeZone: typeof body.timeZone === "string" ? body.timeZone : (Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"),
    ...(Object.hasOwn(body, "scheduledDate") && { scheduledDate: calendarDateInput(body.scheduledDate) }),
    ...(Object.hasOwn(body, "plannedDate") && { plannedDate: calendarDateInput(body.plannedDate) }),
  };
  const userId = activeOfflineUserId;
  if (!userId) return null;
  const snapshot = await getOfflineSnapshot(userId);
  if (activeOfflineUserId !== userId) return null;
  let task = snapshot.tasks.find(t => t.id === entityId);
  if (body.expectedVersion !== undefined && task?.version !== body.expectedVersion) return null;
  if (operation === "COMPLETE_TASK" && task?.type === "WEEKLY") {
    const instance = snapshot.tasks.find(t => t.templateId === entityId &&
      !!t.scheduledDate && dayKey(new Date(String(t.scheduledDate))) === dayKey());
    if (instance && typeof instance.id === "string") {
      if (body.expectedVersion !== undefined) return null;
      task = instance;
      entityId = instance.id;
      body = { ...body, taskId: instance.id };
    } else {
      body = { ...body, instanceId: "local_" + generateMutationId() };
    }
  }
  const payload = task && operation !== "CREATE_TASK"
    ? { expectedVersion: task.version, ...body } : body;
  await enqueueOfflineMutation(userId, operation, "TASK", entityId, payload);
  scheduleTaskSync(userId);
  if (operation === "COMPLETE_TASK" && task) {
    const frequency = Number(task.frequency ?? 1);
    const progress = Math.min(frequency, Number(task.completedFrequency ?? 0) + Number(payload.count ?? 1));
    return { ...pendingResult, syncState: "queued", isFullyCompleted: progress >= frequency, newCompletedFrequency: progress };
  }
  return { ...(pendingResult as Record<string, unknown>), syncState: "queued" } as T & { syncState: "queued" };
}

export function createTask(payload: Record<string, unknown>) {
  const tempId = (payload.id as string | undefined) ?? `local_${generateMutationId()}`;
  return call<{ success: boolean; task: { id: string } }>(
    "CREATE_TASK", { ...payload, id: tempId }, tempId, { success: true, task: { id: tempId } }
  );
}

export async function createTasks(payloads: Record<string, unknown>[]) {
  if (!payloads.length || payloads.some(payload => typeof payload.title !== "string" || !payload.title.trim() || payload.title.length > 200)) return null;
  const userId = activeOfflineUserId;
  if (!userId) return null;
  const snapshot = await getOfflineSnapshot(userId);
  if (activeOfflineUserId !== userId || snapshot.userProfile?.id !== userId) return null;
  const tasks = payloads.map(payload => {
    const id = typeof payload.id === "string" ? payload.id : `local_${generateMutationId()}`;
    return { id, payload: { ...payload, id,
      timeZone: typeof payload.timeZone === "string" ? payload.timeZone : (Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"),
      ...(Object.hasOwn(payload, "scheduledDate") && { scheduledDate: calendarDateInput(payload.scheduledDate) }),
      ...(Object.hasOwn(payload, "plannedDate") && { plannedDate: calendarDateInput(payload.plannedDate) }),
    } };
  });
  const mutations = await enqueueOfflineTaskCreations(userId, tasks);
  if (activeOfflineUserId !== userId) return null;
  scheduleTaskSync(userId);
  return { success: true, syncState: "queued" as const, tasks: tasks.map(task => ({ id: task.id })), mutationIds: mutations.map(item => item.clientMutationId) };
}

export function completeTask(payload: {
  taskId: string;
  durationMet?: boolean;
  count?: number;
  expectedVersion?: number;
}) {
  return call<CompleteResponse>("COMPLETE_TASK", {
    ...payload, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  }, payload.taskId, {
    success: true, isFullyCompleted: false, newCompletedFrequency: payload.count ?? 1,
    xpGained: 0, coinsGained: 0,
  } as CompleteResponse);
}

export function uncompleteTask(taskId: string, count = 1, expectedVersion?: number) {
  return call("UNCOMPLETE_TASK", { taskId, count, ...(expectedVersion !== undefined && { expectedVersion }) }, taskId, { success: true });
}

export function deleteTask(taskId: string, expectedVersion?: number) {
  return call("DELETE_TASK", { taskId, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    ...(expectedVersion !== undefined && { expectedVersion }) }, taskId, { success: true });
}

export function updateTask(payload: Record<string, unknown> & { taskId: string }) {
  return call("UPDATE_TASK", payload, payload.taskId, { success: true });
}

export function notifyReviewedGraphQueued(account: string) {
  if (activeOfflineUserId !== account) return;
  window.dispatchEvent(new CustomEvent("karma:sync-updated",{detail:{userId:account,domains:["tasks"]}}));
  scheduleTaskSync(account);
}

export async function queueReviewedWorkflow(account: string, nonce: string, proof: CompletionProof, turnId: string, current: () => boolean) {
  const epoch=offlineAccountEpoch;
  const bound=()=>activeOfflineUserId===account && offlineAccountEpoch===epoch && current();
  const result=await commitReviewedWorkflow(account,nonce,proof,turnId,bound);
  if (result==="saved" && bound()) {
    window.dispatchEvent(new CustomEvent("karma:sync-updated",{detail:{userId:account,domains:["tasks"]}}));
    scheduleTaskSync(account);
  }
  return result;
}

export async function updateReviewedTask(account: string, guard: Parameters<typeof enqueueReviewedTaskUpdate>[1], current: () => boolean) {
  const epoch = offlineAccountEpoch;
  const bound = () => activeOfflineUserId === account && offlineAccountEpoch === epoch && current();
  if (!bound() || !await enqueueReviewedTaskUpdate(account, guard, bound)) return null;
  scheduleTaskSync(account);
  return {success:true,syncState:"queued" as const};
}

export async function updateTasks(changes: Array<Record<string, unknown> & { taskId: string }>) {
  if (!changes.length || changes.length > 4 || new Set(changes.map(change => change.taskId)).size !== changes.length ||
    changes.some(change => Object.keys(change).some(key => !["taskId", "expectedVersion", "title", "tier"].includes(key)) ||
      (change.title !== undefined && (typeof change.title !== "string" || !change.title.trim() || change.title.length > 200)) ||
      (change.tier !== undefined && !["S", "A", "B", "C"].includes(String(change.tier))) ||
      typeof change.taskId !== "string" || !Number.isSafeInteger(change.expectedVersion))) return null;
  const userId = activeOfflineUserId;
  if (!userId) return null;
  const snapshot = await getOfflineSnapshot(userId);
  if (activeOfflineUserId !== userId || snapshot.userProfile?.id !== userId) return null;
  const validatedChanges = changes.map(change => ({
    taskId: change.taskId as string,
    expectedVersion: change.expectedVersion as number,
    ...(typeof change.title === "string" ? { title: change.title } : {}),
    ...(change.tier === "S" || change.tier === "A" || change.tier === "B" || change.tier === "C" ? { tier: change.tier } : {}),
  }));
  const updates = validatedChanges.map((change): { operation: "UPDATE_TASK"; entityId: string; payload: Record<string, unknown> } | null => {
    const task = snapshot.tasks.find(row => row.id === change.taskId);
    if (!task || task.version !== change.expectedVersion || !Number.isSafeInteger(task.version)) return null;
    return { operation: "UPDATE_TASK" as const, entityId: String(task.id),
      payload: { expectedVersion: task.version,
        ...(typeof change.title === "string" && { title: change.title.trim() }),
        ...(change.tier !== undefined && { tier: change.tier }) } };
  });
  if (updates.some(update => update === null)) return null;
  const mutations = await enqueueOfflineTaskMutations(userId, updates.filter((update): update is NonNullable<typeof update> => update !== null));
  if (activeOfflineUserId !== userId) return null;
  scheduleTaskSync(userId);
  return { success: true, syncState: "queued" as const, taskIds: updates.map(update => update!.entityId),
    mutationIds: mutations.map(mutation => mutation.clientMutationId) };
}

/** Queue a completely validated create+metadata batch in one account-scoped outbox transaction. */
export async function createAndUpdateTasks(payloads: Record<string, unknown>[], changes: Array<Record<string, unknown> & { taskId: string }>) {
  if (!payloads.length || !changes.length || payloads.length + changes.length > 4 ||
    payloads.some(payload => Object.keys(payload).some(key => !["title", "type", "repeatDays", "scheduledDate"].includes(key)) ||
      typeof payload.title !== "string" || !payload.title.trim() || payload.title.length > 200 ||
      ![undefined, "DAILY", "WEEKLY", "BACKLOG"].includes(payload.type as string | undefined) ||
      (payload.repeatDays !== undefined && typeof payload.repeatDays !== "string") ||
      (payload.scheduledDate !== undefined && typeof payload.scheduledDate !== "string"))) return null;
  if (!changes.length || new Set(changes.map(change => change.taskId)).size !== changes.length ||
    changes.some(change => Object.keys(change).some(key => !["taskId", "expectedVersion", "title", "tier"].includes(key)) ||
      (change.title !== undefined && (typeof change.title !== "string" || !change.title.trim() || change.title.length > 200)) ||
      (change.tier !== undefined && !["S", "A", "B", "C"].includes(String(change.tier))) ||
      typeof change.taskId !== "string" || !Number.isSafeInteger(change.expectedVersion))) return null;
  const userId = activeOfflineUserId;
  if (!userId) return null;
  const snapshot = await getOfflineSnapshot(userId);
  if (activeOfflineUserId !== userId || snapshot.userProfile?.id !== userId) return null;
  const updates = changes.map(change => {
    const taskId = change.taskId as string;
    const expectedVersion = change.expectedVersion as number;
    const task = snapshot.tasks.find(row => row.id === taskId);
    if (!task || task.version !== expectedVersion || !Number.isSafeInteger(task.version)) return null;
    return { operation: "UPDATE_TASK" as const, entityId: taskId, payload: {
      expectedVersion: task.version,
      ...(typeof change.title === "string" && { title: change.title.trim() }),
      ...(change.tier === "S" || change.tier === "A" || change.tier === "B" || change.tier === "C" ? { tier: change.tier } : {}),
    } };
  });
  if (updates.some(update => update === null)) return null;
  const tasks = payloads.map(payload => {
    const id = `local_${generateMutationId()}`;
    return { operation: "CREATE_TASK" as const, entityId: id, payload: { ...payload, id,
      ...(Object.hasOwn(payload, "scheduledDate") && { scheduledDate: calendarDateInput(payload.scheduledDate) }),
    } };
  });
  const mutations = await enqueueOfflineTaskBatch(userId, [...tasks, ...updates.filter((update): update is NonNullable<typeof update> => update !== null)]);
  if (activeOfflineUserId !== userId) return null;
  scheduleTaskSync(userId);
  return { success: true, syncState: "queued" as const, taskIds: [...tasks.map(task => task.entityId), ...updates.map(update => update!.entityId)],
    mutationIds: mutations.map(mutation => mutation.clientMutationId) };
}

export function setHabitOccurrenceSkipped(payload: { taskId: string; instanceId: string; skipped: boolean; occurrenceDate?: Date }) {
  return call(payload.skipped ? "SKIP_HABIT_OCCURRENCE" : "RESTORE_HABIT_OCCURRENCE", {
    taskId: payload.taskId, instanceId: payload.instanceId, skipped: payload.skipped,
    scheduledDate: dayKey(dayStart(payload.occurrenceDate)),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  }, payload.taskId, { success: true });
}
