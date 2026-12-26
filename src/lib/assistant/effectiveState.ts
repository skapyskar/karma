type SyncSnapshot = { pendingCount: number; conflicts: number | readonly unknown[] };

function conflictCount(conflicts: SyncSnapshot["conflicts"]): number {
  return typeof conflicts === "number" ? conflicts : conflicts.length;
}

export function assistantRequestNeedsTaskState(domains: string[]): boolean {
  return domains.includes("tasks") || domains.includes("schedule");
}

export function taskSyncBlocksOnlinePlanning(snapshot: SyncSnapshot): boolean {
  return snapshot.pendingCount > 0 || conflictCount(snapshot.conflicts) > 0;
}

export async function flushTaskStateBeforeOnlinePlanning<T extends SyncSnapshot>(
  readState: () => Promise<T>,
  synchronize: () => Promise<T>,
  signal: AbortSignal,
  timeoutMs = 8_000,
): Promise<T> {
  const current = await readState();
  return taskSyncBlocksOnlinePlanning(current)
    ? waitForSyncOrAbort(synchronize(), signal, timeoutMs)
    : current;
}

export function waitForSyncOrAbort<T>(promise: Promise<T>, signal: AbortSignal, timeoutMs = 8_000): Promise<T> {
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      clearTimeout(timeout);
      signal.removeEventListener("abort", onAbort);
    };
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      cleanup();
      callback();
    };
    const onAbort = () => finish(() => reject(abortError()));
    const timeout = setTimeout(() => finish(() => reject(new Error("Task changes did not sync in time."))), timeoutMs);
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
    promise.then(value => finish(() => resolve(value)), error => finish(() => reject(error)));
  });
}

function abortError() {
  const error = new Error("Sync wait was cancelled.");
  error.name = "AbortError";
  return error;
}
