"use client";

import { createLocalTaskRuntime } from "@/lib/assistant/localTaskRuntime";
import { getOfflineSnapshot, getSyncStatus, synchronizeNow } from "@/lib/offline/syncEngine";
import { readLatestWorkflowStatus } from "@/lib/offline/workflowReceipts";
import { getOutbox } from "@/lib/offline/db";
import * as taskApi from "./taskApi";

export type { DeleteProposal, TaskChoice, LocalReferences, FollowUpOffer } from "@/lib/assistant/localTaskRuntime";
export { referencesFromTaskSearchResults } from "@/lib/assistant/localTaskRuntime";

// Keep one authoritative offline store and mutation scheduler. This adapter binds
// the existing account-implicit task API synchronously at the effect boundary.
// The shared engine also checks account identity after every asynchronous effect.
function accountMutation<T>(account: string, run: () => Promise<T>): Promise<T | null> {
  if (taskApi.getActiveOfflineUserId() !== account) return Promise.resolve(null);
  return run();
}

const runtime = createLocalTaskRuntime({
  activeAccount: taskApi.getActiveOfflineUserId,
  accountEpoch: taskApi.getOfflineAccountEpoch,
  readSnapshot: getOfflineSnapshot,
  readSync: getSyncStatus,
  readWorkflowStatus: readLatestWorkflowStatus,
  readOutbox: getOutbox,
  synchronize: synchronizeNow,
  isOnline: () => typeof navigator === "undefined" || navigator.onLine,
  confirmDuration: (_account, prompt) => typeof window === "undefined" || typeof window.confirm !== "function" ? null : window.confirm(prompt),
  createTask: (account, payload) => accountMutation(account, () => taskApi.createTask(payload)),
  createTasks: (account, payloads) => accountMutation(account, () => taskApi.createTasks(payloads)),
  updateTask: (account, payload) => accountMutation(account, () => taskApi.updateTask(payload)),
  updateReviewedTask: (account, _payload, guard, current) => taskApi.updateReviewedTask(account, guard, current),
  updateTasks: (account, payloads) => accountMutation(account, () => taskApi.updateTasks(payloads)),
  createAndUpdateTasks: (account, creates, updates) => accountMutation(account, () => taskApi.createAndUpdateTasks(creates, updates)),
  completeTask: (account, payload) => accountMutation(account, () => taskApi.completeTask(payload)),
  uncompleteTask: (account, taskId, count, version) => accountMutation(account, () => taskApi.uncompleteTask(taskId, count, version)),
  deleteTask: (account, taskId, version) => accountMutation(account, () => taskApi.deleteTask(taskId, version)),
  setHabitOccurrenceSkipped: (account, payload) => accountMutation(account, () => taskApi.setHabitOccurrenceSkipped(payload)),
});

export const { runLocalTaskCommand, runLocalTaskTitleFollowUp, approveLocalDelete } = runtime;
