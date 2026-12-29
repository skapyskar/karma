import { splitTaskGraphReview } from "./taskGraphReviewSyntax";
import { CONFIRMED_CHANGES_SUFFIX, mixedContinuationSuffix, parseMixedContinuation, parseLocalWorkflow, type LocalWorkflowPlan, type MixedContinuation } from "./localWorkflow";
import { batchCommand, isBatchEnvelope, parseReviewedBatch, reviewedBatchTitleOK, type ReviewedBatch } from "./compoundEdit";
import { actionLocalCommand, namedActionCommand, parseNamedAction, reviewActionRequest, type NamedAction } from "./namedAction";
import { explicitAIQuestion } from "./namedCompletion";
import { parseLocalCommand } from "./localCommands";

/** A provider may suggest reviewed task edits or a bounded mixed workflow. It cannot
 * choose an ID, account, execution target, permission, or invoke a tool. */
export const ACTION_PLAN_PROTOCOL = "action-plan-v1" as const;
type SingleActionPlan = { kind: "rename"; target: string; title: string } |
  { kind: "prioritize"; target: string; tier: "S" | "A" | "B" | "C" } |
  { kind: "move"; target: string; day: "today" | "tomorrow" } |
  { kind: "undo"; target: string };
type BatchStep = Exclude<SingleActionPlan, { kind: "undo" }>;
type TaskGraphActionPlan = { kind: "task_graph"; edits: Extract<SingleActionPlan, {kind:"prioritize"}>[] };
export type BackgroundActionPlan = SingleActionPlan | TaskGraphActionPlan | { kind: "mixed"; steps: [BatchStep, MixedContinuation] | [BatchStep, BatchStep, MixedContinuation] } | { kind: "batch"; steps: BatchStep[] } | { kind: "workflow"; steps: BatchStep[] } | { kind: "none" };
export const ACTION_PLAN_SYSTEM = `Interpret explicitly requested edits to ordinary existing Karma tasks. Return exactly one JSON object, with no markdown: {"kind":"rename","target":"exact current title","title":"exact new title"}, {"kind":"prioritize","target":"exact current title","tier":"S"|"A"|"B"|"C"}, {"kind":"move","target":"exact current title","day":"today"|"tomorrow"}, {"kind":"undo","target":"exact current title"}, or {"kind":"none"}. For two or three distinct rename, prioritize or move clauses on the same original task, return {"kind":"batch","steps":[one single-edit object per clause in utterance order]}. Each step must use the original exact title; a later explicit it/its refers only to that original task. No undo in a batch, no repeated field, no extra or omitted clauses. For exactly two independent or explicitly ordered rename, prioritize or move clauses with two different explicitly named original tasks, return {"kind":"workflow","steps":[one single-edit object per clause in utterance order]}. A workflow may use the literal connector and then for two distinct named tasks; never invent sequencing, dependency metadata, pronouns standing for a task, or inferred entities. No undo in a workflow. For one rename, prioritize or move clause explicitly followed by and then and a confirmed-change report or a bounded Focus start, return {"kind":"mixed","steps":[one single-edit object,{"kind":"confirmed_change"}]} or {"kind":"mixed","steps":[one single-edit object,{"kind":"focus_start","minutes":25,"mode":"manual"|"foreground"|"background"}]}. For two explicitly named task edits joined by and or and then, followed by and then report the confirmed changes or a bounded Focus start, return the same mixed object with both edits in order before the terminal object. For one or two task edits (joined by and or and then) followed by and then pause music, return the same mixed object with terminal {"kind":"audio_pause"}. This is manual foreground-only; do not infer automatic playback control. For one or two task edits followed by and then list reminders or list routines, return the same mixed object with terminal {"kind":"inventory_read","domain":"reminders"|"routines"}. These are foreground read-only inventory requests, never scheduling or running a routine. The literal connector between edits controls sequencing; never supply dependency metadata. Use the actual requested integer minutes (1–180), not the example. Manual is the default; foreground requires the word automatically; background requires both automatically and in background (or in the background). Do not infer permission, duration, task-linked Focus, or an extra action. Urgent=S, high=A, medium=B, low=C. Undo means undo ONE existing completion, not an arbitrary undo. Use only literal evidence in the current message. Never infer a title, change spelling, invent a date, choose between targets, interpret a conditional or any other dependent request outside the explicit supported forms, or plan an unsupported capability. No task data, tools, IDs, permissions, or execution are available. For an explicit review task graph or review automatic task graph request, return {"kind":"task_graph","edits":[one prioritize object per task edit in utterance order]}. There must be one to four distinct named priority edits. Only transcribe the priority edits; the runtime independently derives all ordering, terminal capabilities and automatic consent from the literal original message. Never include dependencies, permissions, IDs or terminal actions in that JSON object. If any task edit cannot be interpreted exactly, return {"kind":"none"}. A valid plan will be separately resolved and presented for confirmation; nothing has been done.`;
const blocked = /[;,:\r\n\u0000-\u001f\u007f]|\b(?:not|never|don['’]t|dont|unless|except|if|then|also|and|or|but|instead|without|while|after|before|all|every|everything|both|each|delete|remove|skip|create|habit|habits|recurring|repeat|routine|remind|reminder|minutes?|hours?)\b/i;
const polite = /^(?:(?:can|could|would|will) you\s+|i(?: would|'d|’d) like(?: you)? to\s+|i want(?: you)? to\s+|please\s+)+/i;
const explicitIntent = /^(?:rename|change|update|set|make|give|raise|lower|bump|prioriti[sz]e|move|reschedule|push|shift|postpone|defer|delay|undo|reverse|revert|reopen|put)\b/i;
const normal = (s: string) => s.normalize("NFKC").trim().replace(/\s+/g, " ");
const body = (s: string) => normal(s).replace(polite, "").replace(/[.!?]$/, "").trim();
function isSingleActionRequest(request: string): boolean {
  if (!request.trim() || request.length > 400 || blocked.test(request) || /[\u2028\u2029]/.test(request)) return false;
  if (request.normalize("NFKC") !== request) return false;
  const text = normal(request);
  if (blocked.test(text) || text.length > 400 || /[^A-Za-z0-9 .'’_!?-]/.test(text)) return false;
  // Questions about actions are not instructions. Only polite request forms may
  // end in a question mark; never admit embedded questions or quoted instructions.
  if (/\?/.test(text) && (!polite.test(text) || !/^[^?]+\?$/.test(text))) return false;
  const instruction = body(text);
  return explicitIntent.test(instruction) && !/[!?]/.test(instruction) &&
    (/^rename\b/i.test(instruction) || /\b(?:name|title|called|named|priority|tier|[SABC]-tier|urgent|high|medium|low|today|tomorrow|completion)\b/i.test(instruction));
}
const splitCompound = (instruction: string) => instruction.split(/(?:,?\s+and(?: then| also)?\s+|;\s+)/i);
/** Preserve the previously supported explicit local metadata/create batches.
 * Reserve other task-edit compounds before generic effect-bearing routing. */
export function compoundActionCandidate(request: string): boolean {
  const instruction = body(request);
  if (isBatchEnvelope(request.trim()) || !explicitIntent.test(instruction) || !/(?:\band\b|\bthen\b|;)/i.test(instruction)) return false;
  const parts = splitCompound(instruction);
  // Do not swallow unrelated requests such as "make coffee and explain Redis".
  const first = parts[0];
  if (!isSingleActionRequest(first) && !/^(?:rename|move|reschedule|postpone|defer|delay|prioriti[sz]e|undo|reverse|revert)\b/i.test(first) &&
      !/\b(?:task|priority|tier|completion|name|title|schedule|date)\b/i.test(first)) return false;
  if (!parseReviewedBatch(request) && parts.length >= 2 && parts.length <= 4 &&
      !/[.!?\r\n\u0000-\u001f\u007f]/.test(instruction) &&
      !/\b(?:it|its|called|named|(?:name|title|priority|date|schedule) of)\b|['’]s (?:name|title|priority|date|schedule)\b/i.test(instruction)) {
    const local = parseLocalCommand(request);
    if (local?.kind === "compound" && local.actions.length === parts.length && local.actions.every((action, i) => {
      const part = parts[i];
      if (action.kind === "create") return /^(?:create|add|new)\b/i.test(part) && JSON.stringify(parseLocalCommand(part)) === JSON.stringify(action);
      if (action.kind === "duplicate") return false;
      const named = parseNamedAction(part);
      return reviewedBatchTitleOK(action.target) && (action.kind !== "rename" || reviewedBatchTitleOK(action.title)) &&
        named?.kind === "edit" && JSON.stringify(actionLocalCommand(named)) === JSON.stringify(action);
    }) && new Set(local.actions.filter(action => action.kind !== "create" && action.kind !== "duplicate").map(action => action.target.toLowerCase())).size === local.actions.filter(action => action.kind !== "create" && action.kind !== "duplicate").length) {
      // Two noncanonical task edits must not fall back to a direct legacy
      // metadata batch. Keep the established create and larger batch paths.
      return local.actions.length === 2 && local.actions.every(action => action.kind !== "create") && !parseLocalWorkflow(request);
    }
  }
  return true;
}
/** Only explicit conjunctions are admitted; every clause must independently
 * satisfy the single-action admission boundary. No implicit or conditional steps. */
function compoundClauses(request: string): string[] | null {
  if (request.length > 400 || request.normalize("NFKC") !== request || /[\r\n\u0000-\u001f\u007f\u2028\u2029]/.test(request)) return null;
  const text = normal(request);
  if (/\?/.test(text) && (!polite.test(text) || !/^[^?]+\?$/.test(text))) return null;
  const instruction = body(text);
  // Do not allow sentence boundaries to be swallowed into a title.
  if (/[.!?]/.test(instruction)) return null;
  const clauses = splitCompound(instruction);
  return clauses.length >= 2 && clauses.length <= 3 && clauses.every(part => isSingleActionRequest(part) &&
    !/^(?:undo|reverse|revert|reopen)\b/i.test(part)) ? clauses : null;
}
/** Full-utterance, literal admission for mixed task/device/read workflows. The
 * dependency is fixed to the preceding edit; the AI cannot set consent or edges. */
function mixedClauses(request: string): { edits: string[]; continuation: MixedContinuation; sequential: boolean } | null {
  if (request.length > 400 || request.normalize("NFKC") !== request || /[\r\n\u0000-\u001f\u007f\u2028\u2029]/.test(request)) return null;
  const text = normal(request);
  if (/\?/.test(text) && (!polite.test(text) || !/^[^?]+\?$/.test(text))) return null;
  const instruction = body(text);
  if (/[.!?]/.test(instruction)) return null;
  const parts = instruction.split(/,?\s+and then\s+/i);
  if (parts.length !== 2 && parts.length !== 3) return null;
  const terminal = parts[parts.length - 1];
  const sequential = parts.length === 3;
  const edits = sequential ? parts.slice(0, -1) : parts[0].split(/,?\s+and\s+/i);
  if (edits.length > 2 || !edits.every(edit => isSingleActionRequest(edit) && !/^(?:undo|reverse|revert|reopen)\b/i.test(edit))) return null;
  const continuation: MixedContinuation | null = edits.length === 2 && /^report the confirmed changes$/i.test(terminal) ? {kind:"confirmed_change"} : parseMixedContinuation(terminal);
  if (edits.length === 2 && continuation?.kind === "confirmed_change" && !/^report the confirmed changes$/i.test(terminal)) return null;
  return continuation && continuation.kind !== "reminder_save" ? { edits, continuation, sequential } : null;
}
export function isBackgroundActionRequest(request: string): boolean {
  return taskGraphClauses(request) !== null || isSingleActionRequest(request) || compoundClauses(request) !== null || mixedClauses(request) !== null;
}
/** Explicit review and Ask AI may use the planner; ordinary commands only fall
 * back when the existing local parser has no result. No new provider call for
 * deterministic commands, reads, or existing completion routing. */
export function actionPlannerQuestion(transcript: string): string | null {
  if (splitTaskGraphReview(transcript)) return null;
  const review = reviewActionRequest(transcript);
  const explicit = explicitAIQuestion(transcript);
  const question = review ?? explicit ?? transcript;
  if (!isBackgroundActionRequest(question)) return null;
  if (mixedClauses(question)) return !parseLocalWorkflow(question) ? question : null;
  if (compoundClauses(question)) return !parseReviewedBatch(question) && !parseLocalWorkflow(question) && compoundActionCandidate(question) ? question : null;
  const instruction = body(question);
  // The legacy edit grammar can swallow descriptive words into a task title
  // (e.g. 'change the priority of DSA to tier A'). Route those unmistakable
  // paraphrases to the typed planner. Never reclassify a bare canonical
  // confirmation command (rename/set/move/undo completion of).
  const descriptive = /^(?:change|update|raise|lower|bump) (?:the )?(?:name|title|priority|date|schedule) of /i.test(instruction) ||
    /^(?:change|update|raise|lower|bump) .+['’]s (?:name|title|priority) to /i.test(instruction) ||
    /^make .+ (?:have|be) (?:a )?/i.test(instruction) ||
    ((review !== null || explicit !== null) && /\btask (?:called|named) /i.test(instruction));
  if (!descriptive && (parseNamedAction(question) || (review === null && explicit === null && parseLocalCommand(question)))) return null;
  return question;
}
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const titlePattern = /^[A-Za-z0-9][A-Za-z0-9 .'’_-]{0,119}$/;
// A run-on second instruction must not be swallowed into a new task title.
// Literal action-like titles can still use the established exact local route.
const nestedAction = /\b(?:rename|change|update|set|move|reschedule|push|shift|postpone|defer|delay|prioriti[sz]e)\s+.+?\s+(?:to|until|as|for)\b|\b(?:confirm action|discard action|resume action|show my tasks|start a focus|undo completion)\b/i;
const titleOK = (v: unknown): v is string => typeof v === "string" && titlePattern.test(v) && !/[. '’_-]$/.test(v) && !/\s{2,}/.test(v) && !nestedAction.test(v);
const keys = (p: Record<string, unknown>, expected: string) => Object.keys(p).sort().join(",") === expected;
// Match the *entire* utterance with fields bound to their semantic positions.
// A substring match would permit a model to shorten 'Advanced DSA' to 'DSA',
// reverse rename fields, or ignore a second action. This intentionally abstains
// on ambiguous/unbounded language rather than treating LLM output as authority.
const matches = (request: string, patterns: string[]) => patterns.some(p => new RegExp(`^(?:${p})$`, "i").test(body(request)));
const named = (target: string) => `(?:(?:my|the) )?(?:task (?:called|named) )?${escape(target)}`;
const asNamedAction = (p: SingleActionPlan): NamedAction | null => {
  const command = p.kind === "rename" ? `rename ${p.target} to ${p.title}` : p.kind === "prioritize" ? `set ${p.target} to tier ${p.tier}` :
    p.kind === "move" ? `move ${p.target} to ${p.day}` : `undo completion of ${p.target}`;
  const plan = parseNamedAction(command);
  if (!plan || plan.kind !== "edit" || namedActionCommand(plan) !== command) return null;
  const local = actionLocalCommand(plan);
  return local && "target" in local && local.target === p.target && local.kind === p.kind &&
    (p.kind !== "rename" || (local.kind === "rename" && local.title === p.title)) &&
    (p.kind !== "prioritize" || (local.kind === "prioritize" && local.tier === p.tier)) &&
    (p.kind !== "move" || (local.kind === "move" && local.day === p.day)) ? plan : null;
};
function parseSinglePlan(raw: unknown, request: string, allowReference = false): SingleActionPlan | null {
  if (!isSingleActionRequest(request)) return null;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const p = raw as Record<string, unknown>;
  if (!titleOK(p.target) || /^(?:my|the)\b|^task (?:called|named)\b/i.test(p.target)) return null;
  const target = allowReference ? `(?:${named(p.target)}|it)` : named(p.target);
  let plan: SingleActionPlan;
  switch (p.kind) {
    case "rename": {
      if (!keys(p, "kind,target,title") || !titleOK(p.title) || p.title.toLowerCase() === p.target.toLowerCase()) return null;
      const title = escape(p.title);
      if (!matches(request, [`rename ${target} (?:to|as) ${title}`, `(?:change|update) (?:the )?(?:name|title) of ${target} to ${title}`, `(?:change|update) ${target}['’]s (?:name|title) to ${title}`, ...(allowReference ? [`(?:change|update) its (?:name|title) to ${title}`] : []), `(?:change|update) ${target} (?:to be called|to be named) ${title}`, `make ${target} (?:be )?(?:called|named) ${title}`])) return null;
      // A rename must preserve the literal user-supplied spelling and casing.
      const literal = body(request).slice(-p.title.length);
      if (literal.toLowerCase() !== p.title.toLowerCase()) return null;
      plan = { kind: "rename", target: p.target, title: literal }; break;
    }
    case "prioritize": {
      if (!keys(p, "kind,target,tier") || !(p.tier === "S" || p.tier === "A" || p.tier === "B" || p.tier === "C")) return null;
      const word = { S: "urgent", A: "high", B: "medium", C: "low" }[p.tier];
      const priority = `(?:${word}(?: priority)?|tier ${p.tier}|${p.tier}[- ]tier)`;
      if (!matches(request, [`(?:set|change|update|raise|lower|bump) (?:the )?priority of ${target} to ${priority}`, `(?:set|change|update|raise|lower|bump) ${target}['’]s priority to ${priority}`, ...(allowReference ? [`(?:set|change|update|raise|lower|bump) its priority to ${priority}`] : []), `(?:set|make|change|update) ${target} (?:to |as )?${priority}`, `give ${target} (?:a )?${priority}`, `make ${target} (?:have|be) (?:a )?${priority}`, `prioriti[sz]e ${target} as ${priority}`])) return null;
      plan = { kind: "prioritize", target: p.target, tier: p.tier }; break;
    }
    case "move": {
      if (!keys(p, "day,kind,target") || !(p.day === "today" || p.day === "tomorrow")) return null;
      if (!matches(request, [`(?:move|reschedule|push|shift|postpone|defer|delay) ${target} (?:back )?(?:to|until|for) ${p.day}`, `(?:move|reschedule|postpone|defer|delay) ${target} (?:so it is|so it falls) (?:on )?${p.day}`, `put ${target} off until ${p.day}`, `(?:change|update) (?:the )?(?:date|schedule) of ${target} to ${p.day}`])) return null;
      plan = { kind: "move", target: p.target, day: p.day }; break;
    }
    case "undo": {
      if (!keys(p, "kind,target") || !matches(request, [`(?:undo|reverse|revert) (?:the )?(?:last |latest |most recent )?completion (?:of|for|on) ${target}`, `(?:undo|reverse|revert) ${target}['’]s (?:last |latest |most recent )?completion`])) return null;
      plan = { kind: "undo", target: p.target }; break;
    }
    default: return null;
  }
  return asNamedAction(plan) ? plan : null;
}
/** The explicit graph prefix and every literal edit must be independently admissible.
 * Only priority edits are accepted by this graph adapter. */
function taskGraphClauses(request:string) {
  const graph=splitTaskGraphReview(request);
  return graph && !graph.background && graph.parts.every(part=>isSingleActionRequest(part) && !/\b(?:rename|undo|move|reschedule|postpone|defer|delay|completion|today|tomorrow)\b/i.test(part)) ? graph : null;
}
export function taskGraphAIRequest(request:string):boolean { return taskGraphClauses(request)!==null; }
function parseTaskGraphAction(p:Record<string,unknown>,request:string):TaskGraphActionPlan|null {
  const graph=taskGraphClauses(request);
  if(!graph || p.kind!=="task_graph" || !keys(p,"edits,kind") || !Array.isArray(p.edits) || p.edits.length!==graph.parts.length) return null;
  const edits:TaskGraphActionPlan["edits"]=[];
  for(let i=0;i<graph.parts.length;i++) {
    const edit=parseSinglePlan(p.edits[i],graph.parts[i]);
    if(!edit || edit.kind!=="prioritize" || /\b(?:it|its|them|their|this|that|these|those)\b/i.test(edit.target)) return null;
    edits.push(edit);
  }
  if(new Set(edits.map(e=>normal(e.target).toLowerCase())).size!==edits.length) return null;
  return {kind:"task_graph",edits};
}
/** Canonical command is rebuilt from validated fields and literal review syntax. */
export function taskGraphPlanCommand(content:string,request:string):string|null {
  const graph=taskGraphClauses(request),plan=parseBackgroundActionPlan(content,request);
  if(!graph || plan?.kind!=="task_graph") return null;
  return `review ${graph.automatic?"automatic ":""}task graph `+plan.edits.map(e=>`set ${e.target} to tier ${e.tier}`).join(graph.ordered?" then ":" and ")+
    (graph.domain?` then list ${graph.domain}`:"")+(graph.minutes!==undefined?` then start focus for ${graph.minutes} minutes`:"")+(graph.pause?" then pause music":"");
}
/** Compile ordered clauses into the existing atomic Stage 10A envelope. The
 * first step anchors identity; later it/its binds only to that original title.
 * The model supplies neither dependency IDs nor executable references. */
function compileBatch(steps: BatchStep[]): NamedAction | null {
  const target = steps[0]?.target;
  if (!target || steps.length < 2 || steps.length > 3) return null;
  const batch: ReviewedBatch = { kind: "reviewedBatch", target };
  for (const step of steps) {
    if (step.target.toLowerCase() !== target.toLowerCase()) return null;
    if (step.kind === "rename" && batch.title === undefined) batch.title = step.title;
    else if (step.kind === "prioritize" && batch.tier === undefined) batch.tier = step.tier;
    else if (step.kind === "move" && batch.day === undefined) batch.day = step.day;
    else return null;
  }
  const command = batchCommand(batch);
  const plan = parseNamedAction(command);
  return plan?.kind === "edit" && plan.command === command ? plan : null;
}
/** Compile two explicitly named edits into the existing durable workflow.
 * Only the literal connector determines sequencing, never model metadata. */
function compileWorkflow(steps: BatchStep[], sequential = false): LocalWorkflowPlan | null {
  if (steps.length !== 2 || steps[0].target.toLowerCase() === steps[1].target.toLowerCase() ||
      steps.some(step => /\b(?:it|its|them|their|this|that|these|those)\b/i.test(step.target))) return null;
  const edits = steps.map(asNamedAction);
  if (edits.some(edit => edit?.kind !== "edit")) return null;
  const command = edits.map(edit => edit?.kind === "edit" ? edit.command : "").join(sequential ? " and then " : " and ");
  return parseLocalWorkflow(command);
}
function compileMixed(edits: BatchStep[], continuation: MixedContinuation, sequential = false): LocalWorkflowPlan | null {
  if (edits.length < 1 || edits.length > 2 || edits.some(edit => /\b(?:it|its|them|their|this|that|these|those)\b/i.test(edit.target))) return null;
  const named = edits.map(asNamedAction);
  if (named.some(edit => edit?.kind !== "edit")) return null;
  const suffix = edits.length === 2 && continuation.kind === "confirmed_change" ? CONFIRMED_CHANGES_SUFFIX : mixedContinuationSuffix(continuation);
  return parseLocalWorkflow(named.map(edit => edit?.kind === "edit" ? edit.command : "").join(sequential ? " and then " : " and ") + suffix);
}
function matchesContinuation(raw: unknown, expected: MixedContinuation): boolean {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const p = raw as Record<string, unknown>;
  return (expected.kind === "confirmed_change" || expected.kind === "audio_pause") ? keys(p, "kind") && p.kind === expected.kind :
    expected.kind === "inventory_read" ? keys(p, "domain,kind") && p.kind === expected.kind && p.domain === expected.domain :
    expected.kind === "reminder_save" ? false : keys(p, "kind,minutes,mode") && p.kind === expected.kind && p.minutes === expected.minutes && p.mode === expected.mode;
}
export function parseBackgroundActionPlan(content: string, request: string): BackgroundActionPlan | null {
  if (content.length > 1000 || !isBackgroundActionRequest(request)) return null;
  let raw: unknown;
  try { raw = JSON.parse(content); } catch { return null; }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const p = raw as Record<string, unknown>;
  if (p.kind === "none" && keys(p, "kind")) return { kind: "none" };
  if (taskGraphClauses(request)) return parseTaskGraphAction(p,request);
  const mixed = mixedClauses(request);
  if (mixed) {
    if (p.kind !== "mixed" || !keys(p, "kind,steps") || !Array.isArray(p.steps) || p.steps.length !== mixed.edits.length + 1 ||
        !matchesContinuation(p.steps[mixed.edits.length], mixed.continuation)) return null;
    const edits: BatchStep[] = [];
    for (let i = 0; i < mixed.edits.length; i++) {
      const edit = parseSinglePlan(p.steps[i], mixed.edits[i]);
      if (!edit || edit.kind === "undo") return null;
      edits.push(edit);
    }
    if (!compileMixed(edits, mixed.continuation, mixed.sequential)) return null;
    return { kind: "mixed", steps: edits.length === 2 ? [edits[0], edits[1], mixed.continuation] : [edits[0], mixed.continuation] };
  }
  const clauses = compoundClauses(request);
  if (!clauses) return parseSinglePlan(raw, request);
  if ((p.kind !== "batch" && p.kind !== "workflow") || !keys(p, "kind,steps") || !Array.isArray(p.steps) || p.steps.length !== clauses.length) return null;
  const sequential = /\band then\b/i.test(body(request));
  if (p.kind === "workflow" && (clauses.length !== 2 || (/\bthen\b/i.test(body(request)) && !sequential))) return null;
  const steps: BatchStep[] = [];
  for (let i = 0; i < clauses.length; i++) {
    const step = parseSinglePlan(p.steps[i], clauses[i], p.kind === "batch" && i > 0);
    if (!step || step.kind === "undo" || (p.kind === "batch" && i > 0 && step.target.toLowerCase() !== steps[0].target.toLowerCase())) return null;
    steps.push(step);
  }
  return p.kind === "workflow" ? compileWorkflow(steps, sequential) ? { kind: "workflow", steps } : null : compileBatch(steps) ? { kind: "batch", steps } : null;
}
/** Re-run the same parser on each client, even if the server validated it. */
export function backgroundActionToProposal(content: string, request: string): NamedAction | LocalWorkflowPlan | null {
  const plan = parseBackgroundActionPlan(content, request);
  if (plan?.kind === "mixed") return plan.steps.length === 3 ? compileMixed([plan.steps[0], plan.steps[1]], plan.steps[2], mixedClauses(request)?.sequential === true) : compileMixed([plan.steps[0]], plan.steps[1]);
  return plan && plan.kind !== "none" && plan.kind !== "task_graph" ? plan.kind === "workflow" ? compileWorkflow(plan.steps, /\band then\b/i.test(body(request))) : plan.kind === "batch" ? compileBatch(plan.steps) : asNamedAction(plan) : null;
}
