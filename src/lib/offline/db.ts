"use client";

export type TaskMutationOperation = "CREATE_TASK" | "UPDATE_TASK" | "DELETE_TASK" | "COMPLETE_TASK" | "UNCOMPLETE_TASK" |
  "SKIP_HABIT_OCCURRENCE" | "RESTORE_HABIT_OCCURRENCE";

export interface OutboxMutation {
  clientMutationId: string;
  operation: TaskMutationOperation | "CANCEL_REMINDER";
  entityType: "TASK" | "REMINDER";
  entityId?: string;
  payload: Record<string, unknown>;
  createdAt: number;
  retries: number;
  reminderLocalState?: "device_pending" | "confirmed";
  nextRetryAt?: number;
  lastError?: string;
  /** Local-only link to the durable reviewed workflow. Not part of the server mutation. */
  workflowProposalId?: string;
  rejected?: boolean;
  conflictServerTask?: Record<string, unknown>;
}

const DB_PREFIX = "karma_offline_";
const DB_VERSION = 1;

function openUserDb(userId: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB is not available"));
      return;
    }
    const req = indexedDB.open(`${DB_PREFIX}${userId}`, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("tasks")) db.createObjectStore("tasks", { keyPath: "id" });
      if (!db.objectStoreNames.contains("dayLogs")) db.createObjectStore("dayLogs", { keyPath: "id" });
      if (!db.objectStoreNames.contains("outbox")) db.createObjectStore("outbox", { keyPath: "clientMutationId" });
      if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta", { keyPath: "key" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

// IDB requests can succeed before quota checks or disk writes abort the
// enclosing transaction. Expose only committed results to callers.
export async function localTransaction<T>(
  userId: string, stores: string[], mode: IDBTransactionMode,
  run: (tx: IDBTransaction) => (() => T)
): Promise<T> {
  const db = await openUserDb(userId);
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(stores, mode);
      tx.onabort = () => reject(tx.error ?? new Error("Local transaction aborted"));
      try {
        const result = run(tx);
        tx.oncomplete = () => resolve(result());
      } catch (error) {
        tx.abort();
        reject(error);
      }
    });
  } finally {
    db.close();
  }
}

function withStore<T>(
  userId: string, name: string, mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T>
) {
  return localTransaction(userId, [name], mode, tx => {
    const req = fn(tx.objectStore(name));
    return () => req.result;
  });
}

export async function getOutbox(userId: string): Promise<OutboxMutation[]> {
  const rows = await withStore<OutboxMutation[]>(userId, "outbox", "readonly", (s) => s.getAll());
  return (rows ?? []).sort((a, b) => a.createdAt - b.createdAt);
}

export async function putOutboxMutation(userId: string, mut: OutboxMutation): Promise<void> {
  await withStore(userId, "outbox", "readwrite", (s) => s.put(mut));
}

export async function removeOutboxMutation(userId: string, clientMutationId: string): Promise<void> {
  await withStore(userId, "outbox", "readwrite", (s) => s.delete(clientMutationId));
}

export async function getMeta<T = unknown>(userId: string, key: string): Promise<T | null> {
  const row = await withStore<{ key: string; value: T } | undefined>(userId, "meta", "readonly", (s) => s.get(key));
  return row ? row.value : null;
}

export async function setMeta<T = unknown>(userId: string, key: string, value: T): Promise<void> {
  await withStore(userId, "meta", "readwrite", (s) => s.put({ key, value }));
}

export async function putTasks(userId: string, tasks: Array<Record<string, unknown>>): Promise<void> {
  if (tasks.length === 0) return;
  await localTransaction(userId, ["tasks"], "readwrite", tx => {
    for (const task of tasks) tx.objectStore("tasks").put(task);
    return () => undefined;
  });
}

export async function deleteLocalTasks(userId: string, taskIds: string[]): Promise<void> {
  await localTransaction(userId, ["tasks"], "readwrite", tx => {
    for (const id of taskIds) tx.objectStore("tasks").delete(id);
    return () => undefined;
  });
}

export async function getLocalTasks(userId: string): Promise<Array<Record<string, unknown>>> {
  return (await withStore<Array<Record<string, unknown>>>(userId, "tasks", "readonly", (s) => s.getAll())) ?? [];
}

export async function putDayLogs(userId: string, dayLogs: Array<Record<string, unknown>>): Promise<void> {
  if (dayLogs.length === 0) return;
  await localTransaction(userId, ["dayLogs"], "readwrite", tx => {
    for (const log of dayLogs) tx.objectStore("dayLogs").put(log);
    return () => undefined;
  });
}

export async function getLocalDayLogs(userId: string): Promise<Array<Record<string, unknown>>> {
  return (await withStore<Array<Record<string, unknown>>>(userId, "dayLogs", "readonly", (s) => s.getAll())) ?? [];
}

export async function clearAccountData(userId: string): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  await new Promise<void>((resolve) => {
    const req = indexedDB.deleteDatabase(`${DB_PREFIX}${userId}`);
    req.onsuccess = () => resolve();
    req.onerror = () => resolve();
    req.onblocked = () => resolve();
  });
}
