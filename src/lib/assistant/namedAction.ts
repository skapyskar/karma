import { batchCommand, batchFields, describeBatch, parseReviewedBatch } from "./compoundEdit";
import { normalizeUtterance, parseLocalCommand, taskReference, type LocalCommand } from "./localCommands";
import { completionCommand, parseNamedCompletion, resolveNamedCompletion, sameCompletionTarget, type NamedCompletion, type CompletionTarget } from "./namedCompletion";
import { dayKey } from "../dates";

export type NamedEdit = { kind: "edit"; command: string };
export type NamedAction = NamedCompletion | NamedEdit;
const normalize = (s: string) => s.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
const safeTitle = (s: string) => /^[A-Za-z0-9][A-Za-z0-9 .'’_-]{0,119}$/.test(s) && !/[. '’_-]$/.test(s) && !/\s{2,}/.test(s) && taskReference(s) === null && !/^(?:all|everything|one|any|the one)$/i.test(s);
/** Reuse the existing parser, with an explicit single-effect admission boundary.
 * No fuzzy resolution, typo recovery, destructive actions or external references.
 * Reviewed compound metadata edits are admitted only by the separate strict parser. */
export function parseNamedEdit(input: string): NamedEdit | null {
  const batch = parseReviewedBatch(input);
  if (batch) return { kind: "edit", command: batchCommand(batch) };
  if (input.length > 400 || /[;\n?]|\b(?:not|never|don['’]t|dont|unless|except|if|then|also|and|or|but|instead|without)\b/i.test(input)) return null;
  const value = normalizeUtterance(input);
  if (!/^(?:rename|set|make|change|update|move|reschedule|push|shift|put|bump|save|undo completion)\s/i.test(value)) return null;
  const cmd = parseLocalCommand(value);
  if (!cmd || !(cmd.kind === "rename" || cmd.kind === "prioritize" || cmd.kind === "move" || cmd.kind === "undo") || !safeTitle(cmd.target)) return null;
  let command: string;
  switch (cmd.kind) {
    case "rename": if (!safeTitle(cmd.title) || /\bto\b/i.test(cmd.target)) return null; command = `rename ${cmd.target} to ${cmd.title}`; break;
    case "prioritize": command = `set ${cmd.target} to tier ${cmd.tier}`; break;
    case "move": command = `move ${cmd.target} to ${cmd.day}`; break;
    case "undo": command = `undo completion of ${cmd.target}`; break;
  }
  // Round-trip check protects against title/parameter delimiters and grammar drift.
  const roundTrip = parseLocalCommand(command);
  if (JSON.stringify(roundTrip) !== JSON.stringify(cmd)) return null;
  return { kind: "edit", command };
}
export function parseNamedAction(text: string): NamedAction | null { return parseNamedCompletion(text) ?? parseNamedEdit(text); }
export const namedActionCommand = (plan: NamedAction) => plan.kind === "edit" ? plan.command : completionCommand(plan);
export function actionLocalCommand(plan: NamedAction): LocalCommand | null {
  if (plan.kind !== "edit") return { kind: "complete", target: plan.title };
  const batch = parseReviewedBatch(plan.command);
  if (batch && batchCommand(batch) === plan.command) return batch;
  const edit = parseNamedEdit(plan.command);
  return edit?.command === plan.command ? parseLocalCommand(edit.command) : null;
}
export const reviewActionRequest = (text: string): string | null => {
  const m = /^review action(?:\s*[:,-]\s*|\s+)([\s\S]+)$/i.exec(text.trim());
  return m?.[1].trim() ?? (/^review action[.!?]*$/i.test(text.trim()) ? "" : null);
};
const dateOf = (row: Record<string, unknown>) => typeof row.scheduledDate === "string" && Number.isFinite(Date.parse(row.scheduledDate)) ?
  (/^\d{4}-\d{2}-\d{2}$/.test(row.scheduledDate) ? row.scheduledDate : dayKey(new Date(row.scheduledDate))) : "unscheduled";
/** Shared, read-only resolution for reviewable edits. Initially ordinary tasks
 * only: weekly occurrence changes need their own explicit occurrence contract. */
export function resolveNamedAction(plan: NamedAction, rows: readonly Record<string, unknown>[], now = new Date()): { target: CompletionTarget } | { text: string } {
  if (plan.kind !== "edit") return resolveNamedCompletion(plan, rows, now);
  const command = actionLocalCommand(plan);
  if (!command || !(command.kind === "rename" || command.kind === "prioritize" || command.kind === "move" || command.kind === "undo" || command.kind === "reviewedBatch")) return { text: "That action is not supported for review. Nothing changed." };
  const matches = rows.filter(r => !r.templateId && typeof r.title === "string" && normalize(r.title) === normalize(command.target));
  if (matches.length !== 1) return { text: matches.length ? "Several entries share that exact title. Choose the intended entry in Karma. Nothing changed." : "No exact task title matched. Nothing changed." };
  const row = matches[0];
  if (row.type === "WEEKLY" || row.templateId || row._pendingLocal === true || row.isSkipped === true || typeof row.id !== "string" || !row.id || typeof row.title !== "string" || !Number.isSafeInteger(row.version) || Number(row.version) < 0) return { text: "That task is recurring, skipped, pending sync or lacks a valid version. Open Karma to review it. Nothing changed." };
  if (command.kind === "reviewedBatch" && row.type !== "DAILY" && row.type !== "BACKLOG") return { text: "Only ordinary tasks support combined edits. Nothing changed." };
  if ((command.kind === "move" || (command.kind === "reviewedBatch" && command.day !== undefined)) && (row.isCompleted === true || row.plannedStartTime || row.plannedEndTime)) return { text: "Completed or timed tasks cannot be moved through this proposal. Nothing changed." };
  if (command.kind === "undo" && !(Number(row.completedFrequency ?? 0) > 0)) return { text: "That task has no completion to undo. Nothing changed." };
  const label = `${row.title} (${dateOf(row)} task)`;
  return { target: { taskId: row.id, title: row.title, version: Number(row.version), day: dayKey(now), label,
    occurrence: JSON.stringify([row.type, dateOf(row), row.isCompleted === true, row.isSkipped === true, row.completedFrequency ?? 0, row.plannedStartTime ?? null, row.plannedEndTime ?? null, row.tier ?? null]) } };
}
export function describeNamedAction(plan: NamedAction, target: CompletionTarget): string {
  if (plan.kind !== "edit") return `log one completion for ${target.label}`;
  const command = actionLocalCommand(plan);
  switch (command?.kind) {
    case "reviewedBatch": return `update ${target.label} together: ${describeBatch(command)}`;
    case "rename": return `rename ${target.label} to ${command.title}`;
    case "prioritize": return `set ${target.label} to tier ${command.tier}`;
    case "move": return `move ${target.label} to ${command.day}`;
    case "undo": return `undo one completion for ${target.label}`;
    default: return "review an unsupported action";
  }
}

/** Used at both transaction boundaries. Derive fields again from the immutable
 * reviewed command, not from untrusted mutation payloads or the current model. */
export function validatedBatchFields(plan: NamedAction, target: CompletionTarget, rows: readonly Record<string, unknown>[], now = new Date()): Record<string, unknown> | null {
  const command = actionLocalCommand(plan);
  if (command?.kind !== "reviewedBatch") return null;
  const resolved = resolveNamedAction(plan, rows, now);
  return "target" in resolved && sameCompletionTarget(target, resolved.target) ? batchFields(command, now) : null;
}
