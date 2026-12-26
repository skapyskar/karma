import { parseReviewedReminder, reviewedReminderSuffix, type ReviewedReminder } from "./reviewedReminderSpec";
import { batchFields, reviewedBatchTitleOK } from "./compoundEdit";
import { actionLocalCommand, describeNamedAction, parseNamedEdit, resolveNamedAction, type NamedEdit } from "./namedAction";
import { sameCompletionTarget, type CompletionTarget } from "./namedCompletion";

// Bounded task edits, acknowledgement projection and reviewed foreground
// Focus handoff. No device effect is executed by the outbox.
export type LocalWorkflowPlan = { kind: "workflow"; command: string; steps: NamedEdit[]; sequential?: true; readAfter?: "confirmed_change"; audioAfter?: "pause_music"; inventoryAfter?: "reminders" | "routines"; reminderAfter?: ReviewedReminder; focusAfter?: number; automaticFocus?: true; backgroundAutomaticFocus?: true };
const PREFIX = "workflow edit ";
export const focusWorkflowSuffix = (minutes:number, automatic=false, background=false) => ` and then ${automatic ? "automatically " : ""}start focus for ${minutes} minutes${background ? " in background" : ""}`;
export const focusWorkflowMinutes = (command:string) => {
  const match = command.match(/ and then (?:automatically )?start focus for ([1-9]\d{0,2}) minutes(?: in background)?$/i);
  const minutes = Number(match?.[1]);
  return Number.isInteger(minutes) && minutes>=1 && minutes<=180 && (!/ in background$/i.test(command) || / and then automatically start focus for [1-9]\d{0,2} minutes in background$/i.test(command)) ? minutes : null;
};
export const automaticFocusWorkflow = (command:string) => / and then automatically start focus for [1-9]\d{0,2} minutes(?: in background)?$/i.test(command) && focusWorkflowMinutes(command)!==null;
export const backgroundAutomaticFocusWorkflow = (command:string) => automaticFocusWorkflow(command) && / in background$/i.test(command);
export const CONFIRMED_CHANGE_SUFFIX = " and then report the confirmed change";
export const CONFIRMED_CHANGES_SUFFIX = " and then report the confirmed changes";
/** One terminal capability contract, shared by deterministic and AI planning.
 * The literal request controls the consent mode and duration, not the model. */
export const AUDIO_PAUSE_SUFFIX = " and then pause music";
export type WorkflowInventory = "reminders" | "routines";
export const inventoryWorkflowSuffix = (domain: WorkflowInventory) => ` and then list ${domain}`;
export type MixedContinuation = { kind: "confirmed_change" } | { kind: "audio_pause" } | { kind: "inventory_read"; domain: WorkflowInventory } | { kind: "reminder_save"; spec: ReviewedReminder } |
  { kind: "focus_start"; minutes: number; mode: "manual" | "foreground" | "background" };
export function parseMixedContinuation(terminal: string): MixedContinuation | null {
  if (/^(?:report|show(?: me)?|tell me) the confirmed change$/i.test(terminal) ||
      /^tell me what changed once confirmed$/i.test(terminal)) return { kind: "confirmed_change" };
  if (/^pause (?:the )?music$/i.test(terminal)) return { kind: "audio_pause" };
  const inventory = terminal.match(/^(?:list|show(?: me)?) (?:my )?(reminders|routines)$/i);
  if (inventory) return { kind: "inventory_read", domain: inventory[1].toLowerCase() as WorkflowInventory };
  const reminder = parseReviewedReminder(terminal);
  if (reminder) return { kind: "reminder_save", spec: reminder };
  // No task linking, conditions, additional actions, or inferred duration.
  const focus = terminal.match(/^(automatically )?(?:start|begin) (?:a )?focus(?: (?:timer|session))? for ([1-9]\d{0,2}) minutes?( in (?:the )?background)?$/i) ??
    terminal.match(/^(automatically )?(?:start|begin) (?:a )?([1-9]\d{0,2})[- ]minute focus (?:timer|session)( in (?:the )?background)?$/i);
  if (!focus || (focus[3] && !focus[1])) return null;
  const minutes = Number(focus[2]);
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 180) return null;
  return { kind: "focus_start", minutes, mode: focus[3] ? "background" : focus[1] ? "foreground" : "manual" };
}
export const mixedContinuationSuffix = (continuation: MixedContinuation) => continuation.kind === "confirmed_change" ? CONFIRMED_CHANGE_SUFFIX :
  continuation.kind === "audio_pause" ? AUDIO_PAUSE_SUFFIX : continuation.kind === "inventory_read" ? inventoryWorkflowSuffix(continuation.domain) : continuation.kind === "reminder_save" ? reviewedReminderSuffix(continuation.spec) : focusWorkflowSuffix(continuation.minutes, continuation.mode !== "manual", continuation.mode === "background");
const norm = (s: string) => s.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
export const isWorkflowEnvelope = (text: string) => text.trim().toLowerCase().startsWith(PREFIX);
/** Reserve explicit edit/edit compounds even when strict parsing rejects them.
 * The existing same-task planner still has priority; never fall through to a
 * legacy direct metadata batch for a malformed workflow-shaped request. */
export const localWorkflowCandidate = (text: string) => isWorkflowEnvelope(text) ||
  /^(?:please\s+)?(?:rename|set|move)\s/i.test(text.trim()) && /(?:\b(?:and(?: then| also)?|then)\s+|;\s*)(?:rename|set|move|report|show|tell|read|start|begin|automatically|pause|play|stop|list|run|schedule|remind|save)\s/i.test(text);
export function parseLocalWorkflow(input: string): LocalWorkflowPlan | null {
  if (input.length > 400 || input.normalize("NFKC") !== input || /[\r\n\u2028\u2029?]/.test(input)) return null;
  const raw = input.trim(), envelope = isWorkflowEnvelope(raw);
  const body = (envelope ? raw.slice(PREFIX.length) : raw.replace(/^please\s+/i, "")).replace(/[.!]$/, "");
  // Only the explicit two-clause sequence is supported; derive its edge from
  // the literal connector, not provider metadata.
  const parts = body.split(/,?\s+and then\s+/i);
  const terminal = parts[parts.length - 1];
  const continuation = parts.length >= 2 && parts.length <= 3 ? parseMixedContinuation(terminal) : null;
  const readMany = parts.length >= 2 && parts.length <= 3 && /^report the confirmed changes$/i.test(terminal);
  const readAfter = readMany || continuation?.kind === "confirmed_change";
  const audioAfter = continuation?.kind === "audio_pause";
  const inventoryAfter = continuation?.kind === "inventory_read" ? continuation.domain : undefined;
  const reminderAfter = continuation?.kind === "reminder_save" ? continuation.spec : undefined;
  const focusAfter = continuation?.kind === "focus_start" ? continuation.minutes : null;
  const automaticFocus = continuation?.kind === "focus_start" && continuation.mode !== "manual";
  const backgroundAutomaticFocus = continuation?.kind === "focus_start" && continuation.mode === "background";
  const edits = continuation || readMany ? parts.slice(0, -1).join(" and then ") : body;
  const sequential = /\band then\b/i.test(edits);
  const clauses = edits.split(sequential ? /,?\s+and then\s+/i : /(?:,?\s+and\s+|;\s+)/i);
  if (sequential && clauses.length !== 2) return null;
  if (readMany ? clauses.length !== 2 : focusAfter || audioAfter || inventoryAfter || reminderAfter ? (clauses.length !== 1 && clauses.length !== 2) : clauses.length !== (readAfter ? 1 : 2)) return null;
  const steps: NamedEdit[] = [], targets = new Set<string>();
  for (const clause of clauses) {
    if (!/^(?:rename|set|move)\s/i.test(clause)) return null;
    const plan = parseNamedEdit(clause);
    const action = plan && actionLocalCommand(plan);
    if (!plan || !action || !(action.kind === "rename" || action.kind === "prioritize" || action.kind === "move") ||
        !reviewedBatchTitleOK(action.target) || /^(?:name|title|priority|date|schedule) of\b|['’]s (?:name|title|priority|date|schedule)$/i.test(action.target) || (action.kind === "rename" && !reviewedBatchTitleOK(action.title)) || targets.has(norm(action.target))) return null;
    // Canonical-only grammar for multi-entity edits; avoid permissive single
    // action parser dropping modifiers or interpreting a clause approximately.
    if (norm(clause) !== norm(plan.command)) return null;
    targets.add(norm(action.target)); steps.push(plan);
  }
  const command = PREFIX + steps.map(step => step.command).join(sequential ? " and then " : " and ") + (readMany ? CONFIRMED_CHANGES_SUFFIX : continuation ? mixedContinuationSuffix(continuation) : "");
  if (command.length > 300 || (envelope && command !== raw)) return null;
  return {kind:"workflow", command, steps, ...(sequential && {sequential:true as const}), ...(readAfter && {readAfter:"confirmed_change" as const}), ...(focusAfter && {focusAfter}), ...(audioAfter && {audioAfter:"pause_music" as const}), ...(inventoryAfter && {inventoryAfter}), ...(reminderAfter && {reminderAfter}), ...(automaticFocus && {automaticFocus:true as const}), ...(backgroundAutomaticFocus && {backgroundAutomaticFocus:true as const})};
}
export function resolveLocalWorkflow(plan: LocalWorkflowPlan, rows: readonly Record<string, unknown>[], now = new Date()): CompletionTarget[] | null {
  const parsed = parseLocalWorkflow(plan.command);
  if (!parsed || JSON.stringify(parsed) !== JSON.stringify(plan)) return null;
  const targets: CompletionTarget[] = [], newTitles = new Set<string>();
  for (const step of parsed.steps) {
    const result = resolveNamedAction(step, rows, now), command = actionLocalCommand(step);
    if (!("target" in result) || !command) return null;
    const row = rows.find(r => r.id === result.target.taskId);
    if (!row || (row.type !== "DAILY" && row.type !== "BACKLOG")) return null;
    if (command.kind === "rename") {
      const title = norm(command.title);
      // No rename chains, swaps, duplicates, or no-op renames. The two steps
      // must remain independent of each other's result.
      if (newTitles.has(title) || rows.some(r => typeof r.title === "string" && norm(r.title) === title)) return null;
      newTitles.add(title);
    }
    targets.push(result.target);
  }
  return new Set(targets.map(t => t.taskId)).size === targets.length ? targets : null;
}
export const sameWorkflowTargets = (a: readonly CompletionTarget[], b: readonly CompletionTarget[]) =>
  a.length === b.length && a.every((target, i) => sameCompletionTarget(target, b[i]) && target.label === b[i].label);
export function workflowFields(plan: LocalWorkflowPlan, targets: readonly CompletionTarget[], rows: readonly Record<string, unknown>[], now = new Date()) {
  const resolved = resolveLocalWorkflow(plan, rows, now);
  if (!resolved || !sameWorkflowTargets(targets, resolved)) return null;
  return plan.steps.map((step, i) => {
    const command = actionLocalCommand(step);
    if (!command) throw new Error("Invalid workflow step");
    const fields = command.kind === "rename" ? { title: command.title } : command.kind === "prioritize" ? { tier: command.tier } :
      command.kind === "move" ? batchFields({kind:"reviewedBatch",target:command.target,day:command.day},now) : null;
    if (!fields) throw new Error("Invalid workflow action");
    return { target: resolved[i], fields };
  });
}
export const describeLocalWorkflow = (plan: LocalWorkflowPlan, targets: readonly CompletionTarget[]) =>
  plan.steps.map((step, i) => describeNamedAction(step, targets[i])).join(plan.sequential ? "; and only after server confirmation, " : "; and ");
