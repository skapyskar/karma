import { createHash } from "node:crypto";
import { APPROVAL_RECEIPT_FIELDS } from "./approvalPresentation";

// These tools write an AssistantActionLog in the same transaction as their domain change.
// Proposal records remain excluded until their approved change has actually committed.
export const CONFIRMED_ASSISTANT_ACTION_TOOLS = [
  "create_task", "duplicate_task", "create_proactive_rule", "set_routine_enabled", "set_proactive_rule_enabled", "set_ai_chat_provider", "set_reply_autoplay", "complete_task", "set_habit_occurrence", "create_reminder", "approved", "approved_timetable",
] as const;

const RECEIPT_FIELDS = APPROVAL_RECEIPT_FIELDS;

export function approvedChangeReceipt(args: unknown) {
  if (!args || typeof args !== "object" || Array.isArray(args)) return [];
  const changes = (args as Record<string, unknown>).changes;
  if (!Array.isArray(changes)) return [];
  return changes.flatMap(value => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return [];
    const change = value as Record<string, unknown>;
    const input = change.input && typeof change.input === "object" && !Array.isArray(change.input)
      ? change.input as Record<string, unknown> : {};
    const fields = RECEIPT_FIELDS.flatMap(field => Object.hasOwn(input, field) ? [{ field, value: input[field] }] : []);
    return [{ title: typeof change.title === "string" ? change.title.slice(0, 200) : null,
      kind: typeof change.kind === "string" ? change.kind : null, fields }];
  });
}

/** Timetable approvals persist their source task list directly instead of a { changes } proposal. */
export function approvedTimetableReceipt(args: unknown) {
  if (!Array.isArray(args)) return [];
  return args.slice(0, 60).flatMap(value => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return [];
    const task = value as Record<string, unknown>;
    const fields = RECEIPT_FIELDS.filter(field => field !== "title")
      .flatMap(field => Object.hasOwn(task, field) ? [{ field, value: task[field] }] : []);
    return [{ title: typeof task.title === "string" ? task.title.slice(0, 200) : null, kind: "create", fields }];
  });
}

export function assistantOperationId(requestId: string | undefined, provider: string, step: number, callIndex: number) {
  if (!requestId) return undefined;
  return createHash("sha256").update(`${requestId}:${provider}:${step}:${callIndex}`).digest("hex");
}

function canonical(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().map(key =>
    [key, canonical((value as Record<string, unknown>)[key])]));
}

export function assistantOperationFingerprint(toolName: string, args: Record<string, unknown>) {
  return createHash("sha256").update(JSON.stringify([toolName, canonical(args)])).digest("hex");
}
