export type SpokenOutcome = {
  reply: string;
  committedReceipts?: string[];
  approvalPending?: boolean;
  workflowStatus?: string;
  deviceConfirmed?: boolean;
};

/** Prefer confirmed app receipts over model prose whenever an action was involved. */
export function spokenOutcomeSummary(outcome: SpokenOutcome): string {
  if (outcome.approvalPending) return "I’ve prepared the change for your review. Nothing has been applied yet.";
  if (["OUTCOME_UNKNOWN", "PARTIALLY_COMMITTED"].includes(outcome.workflowStatus ?? "")) {
    return "I can’t confirm that every requested action finished. Check the workflow status before trying again.";
  }
  if (outcome.deviceConfirmed) return "The requested device action completed and its state was confirmed.";
  if (outcome.committedReceipts?.length) return outcome.committedReceipts.join(" ");
  if (["COMMITTED", "COMPLETED"].includes(outcome.workflowStatus ?? "")) return "The requested actions completed and were recorded.";
  if (["FAILED", "CANCELLED"].includes(outcome.workflowStatus ?? "")) {
    return "The requested action did not complete. No successful result was confirmed.";
  }
  return cleanSpokenText(outcome.reply);
}

export function cleanSpokenText(value: string, maxChars = 600): string {
  return value
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/\b[0-9a-f]{8}-[0-9a-f-]{27,}\b/gi, " ")
    .replace(/\b(?:request|workflow|approval|operation|device)\s*(?:id|token)\s*[:#=]?\s*[\w-]{8,}/gi, " ")
    .replace(/\{[^{}]*\}/g, " ")
    .replace(/[#*_`>|\[\]]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxChars);
}
