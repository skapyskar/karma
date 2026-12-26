export type LocalMutationOutcome = { success: boolean; syncState?: "queued" | "synced" | "conflict" | "failed" } | null | undefined;

/** Keep assistant narration aligned with the durability state returned by the shared task API. */
export function describeLocalMutation(
  outcome: LocalMutationOutcome,
  confirmedText: string,
  unavailableText: string,
): string {
  if (!outcome?.success || outcome.syncState === "conflict" || outcome.syncState === "failed") return unavailableText;
  if (outcome.syncState === "queued") return `${confirmedText} It’s saved on this device and queued to sync.`;
  return confirmedText;
}
