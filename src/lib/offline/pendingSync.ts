/** Decide whether a local recovery check warrants network traffic. */
export function shouldRetryPendingSync(
  status: { pendingCount: number; conflicts: readonly unknown[]; lastFailureCode?: string | null },
  online: boolean,
  visible: boolean,
): boolean {
  return online && visible && status.pendingCount > 0 && status.conflicts.length === 0
    && (!status.lastFailureCode || status.lastFailureCode === "NETWORK" || status.lastFailureCode === "TEMPORARY_SERVER");
}
