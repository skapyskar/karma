export type AssistantCancellationOutcome =
  | "saved-actions"
  | "cancelled"
  | "completed"
  | "partial"
  | "failed"
  | "awaiting-approval"
  | "unknown";

/** Classifies what can be safely said after the client aborts an online turn. */
export function assistantCancellationOutcome(status: string | null, hasVerifiedActions: boolean): AssistantCancellationOutcome {
  if (hasVerifiedActions) return "saved-actions";
  switch (status) {
    case "CANCELLED": return "cancelled";
    case "COMMITTED":
    case "COMPLETED": return "completed";
    case "PARTIALLY_COMMITTED": return "partial";
    case "FAILED": return "failed";
    case "AWAITING_APPROVAL": return "awaiting-approval";
    default: return "unknown";
  }
}
