import { batchFields, isBatchEnvelope, parseReviewedBatch } from "./compoundEdit";
import { parseNamedAction, resolveNamedAction } from "./namedAction";
import { parseNamedCompletion, resolveNamedCompletion, sameCompletionTarget, type CompletionTarget } from "./namedCompletion";
import { normalizeUtterance, parseLocalCommand, taskReference } from "./localCommands";
import { createLocalTaskRuntime, type LocalTaskPorts } from "./localTaskRuntime";
import { bindWorkerSnapshot, type WorkerBindingFailure } from "./workerReadiness";
import { makeBackgroundChat, appendBackgroundChat, decodeBackgroundInbox, BACKGROUND_CHAT_KEY, BACKGROUND_EFFECT_RECEIPT_PREFIX as RECEIPT_PREFIX, MAX_BACKGROUND_EFFECT_RECEIPTS as MAX_RECEIPTS, type BackgroundChat, type BackgroundInbox, type SaveBackgroundResult } from "./backgroundChatJournal";
import { localTransaction, type OutboxMutation } from "../offline/db";
import { calendarDateInput, dayKey } from "../dates";
import { projectTasks } from "../offline/taskProjection";

// Production writes require a one-use native grant plus a live native fence.
// The synthetic probe path remains isolated by the native host.
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
type CreateSaveResult = SaveBackgroundResult | "receipt_full";
type NativeAuthorization = { account: string; current: () => boolean };
export function isWorkerCreateCandidate(transcript: string): boolean {
  if (!transcript.trim() || transcript.length > 4000) return false;
  const command = parseLocalCommand(transcript);
  return command?.kind === "create" && !!command.title.trim() && command.title.length <= 200;
}
// The original create wire mode and receipt namespace also carry explicitly admitted
// single-task mutations. Probe mode remains creation-only.
const EDIT_KINDS = new Set(["rename", "prioritize", "move", "repeat", "complete", "undo", "skipOccurrence", "restoreOccurrence", "reviewedBatch"]);
// Explicit habit syntax selects a weekly template, never a similarly named daily task.
function workerEditCommand(transcript: string) {
  const batch = isBatchEnvelope(transcript) ? parseReviewedBatch(transcript) : null;
  if (batch) return {command:batch, explicitKind:null, durationMet:null, dateHint:null, literalTarget:null};
  const normalized = normalizeUtterance(transcript);
  const duration = /(?:,?\s+)(i met the required duration|without duration credit)$/i.exec(normalized);
  const value = duration ? normalized.slice(0, duration.index).trim() : normalized;
  const durationMet = duration ? duration[1].toLowerCase() === "i met the required duration" : null;
  const named = parseNamedCompletion(value);
  if (named) return { command: { kind: "complete" as const, target: named.title }, explicitKind: named.kind, durationMet, dateHint: named.day, literalTarget: named.literalTitle ?? null };
  const explicit = /^(?:complete|finish|i finished)\s+(?:(?:my|the)\s+)?(habit|task)\s+(.+)$/i.exec(value) ??
    /^mark\s+(?:(?:my|the)\s+)?(habit|task)\s+(.+?)\s+(?:as\s+)?(?:done|complete)$/i.exec(value) ??
    /^(?:check|tick)\s+(?:(?:my|the)\s+)?(habit|task)\s+(.+?)\s+off$/i.exec(value);
  if (explicit) {
    const rawTarget = explicit[2].trim();
    const dateSuffix = explicit[1].toLowerCase() === "task" ? /\s+(?:on (\d{4}-\d{2}-\d{2})|(today|tomorrow|yesterday))$/i.exec(rawTarget) : null;
    const command = parseLocalCommand(`complete ${dateSuffix ? rawTarget.slice(0, dateSuffix.index) : rawTarget}`);
    return { command: command?.kind === "complete" ? command : null, explicitKind: explicit[1].toLowerCase(), durationMet,
      dateHint: dateSuffix ? (dateSuffix[1] || dateSuffix[2].toLowerCase()) : null, literalTarget: dateSuffix ? rawTarget : null };
  }
  const command = parseLocalCommand(value);
  return { command: duration && command?.kind !== "complete" ? null : command, explicitKind: null, durationMet, dateHint: null, literalTarget: null };
}
export function isWorkerMutationCandidate(transcript: string): boolean {
  if (!transcript.trim() || transcript.length > 4000) return false;
  const { command } = workerEditCommand(transcript);
  return !!command && EDIT_KINDS.has(command.kind) && "target" in command &&
    !!command.target.trim() && command.target.length <= 200 && taskReference(command.target.normalize("NFKC").toLowerCase().trim().replace(/\s+/g, " ")) === null;
}
/** A dedicated offline mode can only create the literal prepared title as a daily task. */
export function offlineTaskCommand(title: string): string | null {
  if (!/^[A-Za-z0-9]+(?: [A-Za-z0-9]+)*$/.test(title) || title.length > 120 ||
      /\b(?:and|then|also|plus|except|unless|not|but|today|tomorrow|backlog|habit|task|quest|called|named|every|for|to|in|on|create|add|new|make|delete|remove|rename|set|change|complete|finish|move|start|stop|pause|resume|save|schedule|remind)\b/i.test(title)) return null;
  const text = `create task called ${title}`;
  const parsed = parseLocalCommand(text);
  return parsed?.kind === "create" && parsed.title === title && parsed.list === "today" ? text : null;
}
export type CreateCommit = { chat: BackgroundChat; mutation: OutboxMutation; expectedTasks?: Record<string, unknown>[]; expectedDay?: string };

export type CreateResult = WorkerBindingFailure | { status: "unsupported" | "command_failed" | "reply_too_large" | "journal_full" | "journal_invalid" | "duplicate" | "receipt_full" } | { status: "create_complete"; text: string } | { status: "command_failed"; text: string };
type ReadPorts = Pick<LocalTaskPorts, "readSnapshot" | "readSync" | "readOutbox">;
type Commit = (account: string, current: () => boolean, plan: CreateCommit) => Promise<CreateSaveResult>;

// Pure plan: let the shared command engine generate both task fields and reply,
// but do not execute an effect until the whole turn can be committed atomically.
export async function executeWorkerCreate(scope: string, transcript: string, turnId: string,
  storage: Pick<Storage, "getItem">, ports: ReadPorts, commit: Commit, authorization?: NativeAuthorization): Promise<CreateResult> {
  try {
    if (!UUID.test(turnId) || !transcript.trim() || transcript.length > 4000) return { status: "unsupported" };
    const command = parseLocalCommand(transcript);
    if (command?.kind !== "create" || !command.title.trim() || command.title.length > 200) return { status: "unsupported" };
    const binding = await bindWorkerSnapshot(scope, storage, ports.readSnapshot);
    if (binding.status !== "bound") return binding;
    if (authorization && (authorization.account !== binding.account || !authorization.current())) return { status: "binding_mismatch" };
    if (!authorization && binding.account !== `probe-${binding.nonce}`) return { status: "unsupported" };
    const stillCurrent = () => binding.current() && (!authorization || authorization.current());
    const current = () => stillCurrent() ? binding.account : null;
    const deny = async (): Promise<never> => { throw new Error("Unsupported worker effect"); };
    const taskId = `local_${turnId}`;
    let planned: OutboxMutation | undefined;
    const runtime = createLocalTaskRuntime({
      activeAccount: current, accountEpoch: () => stillCurrent() ? 0 : 1,
      readSnapshot: async account => { if (account !== current()) throw new Error("Account changed"); return binding.snapshot; },
      readSync: ports.readSync, readOutbox: ports.readOutbox,
      synchronize: deny, isOnline: () => false, confirmDuration: () => null,
      createTask: async (account, payload) => {
        if (account !== current() || planned) throw new Error("Invalid create plan");
        const body = { ...payload, id: taskId, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
          ...(Object.hasOwn(payload, "scheduledDate") && { scheduledDate: calendarDateInput(payload.scheduledDate) }) };
        planned = { clientMutationId: turnId, operation: "CREATE_TASK", entityType: "TASK", entityId: taskId,
          payload: body, createdAt: Date.now(), retries: 0 };
        return { success: true, syncState: "queued", task: { id: taskId } };
      },
      createTasks: deny, updateTask: deny, updateTasks: deny, createAndUpdateTasks: deny,
      completeTask: deny, uncompleteTask: deny, deleteTask: deny, setHabitOccurrenceSkipped: deny,
    });
    const reply = await runtime.runLocalTaskCommand(binding.account, command);
    if (!stillCurrent()) return { status: "binding_mismatch" };
    if (!planned || reply.taskId !== taskId || !reply.text.trim() || reply.deleteProposal || reply.needsOnlineResolution) return { status: "command_failed" };
    const chat = makeBackgroundChat(turnId, transcript, reply.text);
    if (!chat) return { status: "reply_too_large" };
    const status = await commit(binding.account, stillCurrent, { chat, mutation: planned });
    if (!stillCurrent()) return { status: "binding_mismatch" };
    return status === "saved" ? { status: "create_complete", text: reply.text } : { status };
  } catch { return { status: "command_failed" }; }
}

/** Plan an explicit, unambiguous single-task edit using the same shared engine.
 * No deletion, compound effects, inferred target or confirmation bypass. */
export async function executeWorkerMutation(scope: string, transcript: string, turnId: string,
  storage: Pick<Storage, "getItem">, ports: ReadPorts, commit: Commit, authorization?: NativeAuthorization, confirmedTarget?: CompletionTarget): Promise<CreateResult> {
  try {
    if (!UUID.test(turnId) || !isWorkerMutationCandidate(transcript)) return { status: "unsupported" };
    const { command, explicitKind, durationMet, dateHint, literalTarget } = workerEditCommand(transcript);
    if (!command || (command.kind === "reviewedBatch" && !confirmedTarget)) return { status: "unsupported" };
    const binding = await bindWorkerSnapshot(scope, storage, ports.readSnapshot);
    if (binding.status !== "bound") return binding;
    if (!authorization || authorization.account !== binding.account || !authorization.current()) return { status: "binding_mismatch" };
    const stillCurrent = () => binding.current() && authorization.current();
    const expectedDay = dayKey();
    const current = () => stillCurrent() ? binding.account : null;
    const deny = async (): Promise<never> => { throw new Error("Unsupported worker effect"); };
    let planned: OutboxMutation | undefined;
    const queue = async (account: string, operation: OutboxMutation["operation"], body: Record<string, unknown> & { taskId: string }) => {
      if (account !== current() || planned) throw new Error("Invalid mutation plan");
      const task = binding.snapshot.tasks.find(t => t.id === body.taskId);
      // Do not build on optimistic or conflicting changes. Reopen and sync before
      // another edit to that entity. Version is required even for habit actions.
      if (!task || !Number.isSafeInteger(task.version) || Number(task.version) < 0 || task._pendingLocal === true || task.isSkipped === true ||
          (body.expectedVersion !== undefined && body.expectedVersion !== task.version)) return null;
      const payload: Record<string, unknown> = { ...body, expectedVersion: task.version,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
        ...(Object.hasOwn(body, "scheduledDate") && { scheduledDate: calendarDateInput(body.scheduledDate) }) };
      if (operation === "COMPLETE_TASK" && task.type === "WEEKLY") payload.instanceId = `local_${turnId}`;
      planned = { clientMutationId: turnId, operation, entityType: "TASK", entityId: body.taskId, payload, createdAt: Date.now(), retries: 0 };
      return { success: true, syncState: "queued" as const };
    };
    const runtime = createLocalTaskRuntime({
      activeAccount: current, accountEpoch: () => stillCurrent() ? 0 : 1,
      readSnapshot: async account => { if (account !== current()) throw new Error("Account changed"); return binding.snapshot; },
      readSync: ports.readSync, readOutbox: ports.readOutbox,
      synchronize: deny, isOnline: () => false, confirmDuration: () => durationMet,
      createTask: deny, createTasks: deny, updateTasks: deny, createAndUpdateTasks: deny, deleteTask: deny,
      updateTask: (account, body) => queue(account, "UPDATE_TASK", body),
      updateReviewedTask: (account, body) => queue(account, "UPDATE_TASK", body),
      completeTask: (account, body) => queue(account, "COMPLETE_TASK", body),
      uncompleteTask: (account, taskId, count, expectedVersion) => queue(account, "UNCOMPLETE_TASK", { taskId, count, expectedVersion }),
      setHabitOccurrenceSkipped: (account, body) => queue(account, body.skipped ? "SKIP_HABIT_OCCURRENCE" : "RESTORE_HABIT_OCCURRENCE", {
        taskId: body.taskId, instanceId: body.instanceId, skipped: body.skipped, scheduledDate: dayKey(body.occurrenceDate),
      }),
    });
    // Habit commands address a weekly template, not its same-title occurrences.
    const habitCommand = explicitKind === "habit" || ["repeat", "skipOccurrence", "restoreOccurrence"].includes(command.kind);
    const normalize = (value: string) => value.normalize("NFKC").toLowerCase().trim().replace(/\s+/g, " ");
    const target = "target" in command ? normalize(command.target) : "";
    const typed = habitCommand || explicitKind === "task";
    const completion = command.kind === "complete";
    const dateOf = (t: Record<string, unknown>) => typeof t.scheduledDate === "string" && Number.isFinite(Date.parse(t.scheduledDate)) ? dayKey(new Date(t.scheduledDate)) : null;
    let requestedDate = dateHint;
    if (dateHint && ["today", "tomorrow", "yesterday"].includes(dateHint)) {
      const date = new Date(); date.setDate(date.getDate() + (dateHint === "tomorrow" ? 1 : dateHint === "yesterday" ? -1 : 0)); requestedDate = dayKey(date);
    }
    if (literalTarget && binding.snapshot.tasks.some(t => typeof t.title === "string" && normalize(t.title) === normalize(literalTarget))) {
      return { status: "command_failed", text: "That phrase also matches a literal task title. Select the intended task in Karma. No change was made." };
    }
    const named = command.kind === "complete" ? parseNamedCompletion(normalizeUtterance(transcript).replace(/(?:,?\s+)(i met the required duration|without duration credit)$/i, "")) : null;
    const resolvedNamed = named ? resolveNamedCompletion(named, binding.snapshot.tasks) : null;
    if (resolvedNamed && "text" in resolvedNamed) return { status: "command_failed", text: resolvedNamed.text };
    const guardedPlan = confirmedTarget ? parseNamedAction(transcript) : null;
    const guardedResolution = guardedPlan ? resolveNamedAction(guardedPlan, binding.snapshot.tasks) : null;
    if (confirmedTarget && (!guardedResolution || !("target" in guardedResolution) || !sameCompletionTarget(confirmedTarget, guardedResolution.target))) return { status: "command_failed", text: "The proposed entry changed. Ask for a fresh action proposal. No change was made." };
    const exact = binding.snapshot.tasks.filter(t => typeof t.title === "string" && normalize(t.title) === target);
    // A recurring template and its generated rows are one named habit. Never select a past occurrence merely because it shares a title.
    const candidates = exact.filter(t => habitCommand ? t.type === "WEEKLY" : explicitKind === "task" ? t.type !== "WEEKLY" && !t.templateId : !t.templateId);
    const exactGuard = guardedResolution ?? resolvedNamed;
    const matches = exactGuard && "target" in exactGuard ? candidates.filter(t => t.id === exactGuard.target.taskId && t.version === exactGuard.target.version) : (typed || completion) ? candidates.filter(t => {
      if (!completion) return true;
      if (requestedDate && dateOf(t) !== requestedDate) return false;
      if (t.type === "WEEKLY") {
        const todayRows = binding.snapshot.tasks.filter(row => row.templateId === t.id && dateOf(row) === expectedDay);
        // Preserve duplicate occurrence rejection below. Never ignore an ambiguous habit.
        if (todayRows.length > 1) return true;
        const progress = todayRows[0] ?? t;
        return progress.isCompleted !== true && progress.isSkipped !== true;
      }
      return t.isCompleted !== true && t.isSkipped !== true;
    }) : [];
    if ((typed || completion && exact.length > 0) && matches.length !== 1) return { status: "command_failed", text: matches.length ?
      "More than one matching entry exists (" + matches.length + "): " + matches.slice(0, 5).map(t => String(t.title) + " (" + (t.type === "WEEKLY" ? "habit" : dateOf(t) ?? "unscheduled task") + ")").join("; ") +
      ". Say Complete task followed by its exact title and date (on YYYY-MM-DD), or Complete habit followed by its exact name. Identical entries need selection in Karma. No change was made." :
      "No eligible open matching " + (habitCommand ? "habit" : "task") + " was found for that title and date. Check the exact title or sync in Karma. No change was made." };
    const selected = matches[0];
    if (selected?.type === "WEEKLY" && binding.snapshot.tasks.filter(t => t.templateId === selected.id &&
        typeof t.scheduledDate === "string" && Number.isFinite(Date.parse(t.scheduledDate)) && dayKey(new Date(t.scheduledDate)) === expectedDay).length > 1) {
      return { status: "command_failed", text: "Multiple habit occurrences match today. Open Karma to choose the intended one. No change was made." };
    }
    const choice = selected && typeof selected.id === "string" && typeof selected.title === "string" && typeof selected.version === "number"
      ? { taskId: selected.id, title: selected.title, version: selected.version, label: selected.title } : undefined;
    if ((typed || completion && exact.length > 0) && !choice) return { status: "command_failed", text: "The task's saved version is unavailable. Open Karma to sync before changing it. No change was made." };
    const reply = await runtime.runLocalTaskCommand(binding.account, command, undefined, choice, undefined, command.kind === "reviewedBatch" && guardedPlan && confirmedTarget ? {plan:guardedPlan,target:confirmedTarget} : undefined);
    if (!stillCurrent()) return { status: "binding_mismatch" };
    if (!planned || !reply.text.trim() || reply.deleteProposal || reply.needsOnlineResolution || reply.choices) {
      // The shared engine has not committed anything. Explain its actual rejection,
      // including time-spent confirmation, a missing title or pending local edits.
      const advice = reply.text.includes("Confirm the time spent") && command.kind === "complete" ?
        " Say the same complete command followed by 'I met the required duration' or 'without duration credit'." : "";
      return { status: "command_failed", text: (reply.choices?.length ? "Possible matches: " + reply.choices.map(choice => choice.label).join("; ") + ". Repeat the full exact title and date if needed." : reply.text.trim() || "This command could not be planned.") + advice + " No background change was made." };
    }
    const chat = makeBackgroundChat(turnId, transcript, reply.text);
    if (!chat) return { status: "reply_too_large" };
    const plan = { chat, mutation: planned, expectedTasks: binding.snapshot.tasks, expectedDay };
    const status = await commit(binding.account, stillCurrent, plan);
    if (!stillCurrent()) return { status: "binding_mismatch" };
    return status === "saved" ? { status: "create_complete", text: reply.text } : { status };
  } catch { return { status: "command_failed" }; }
}

export function validWorkerMutationCommit(plan: CreateCommit): boolean {
  const { chat, mutation: m } = plan, p = m.payload;
  const fields = (allowed: string[]) => Object.keys(p).every(key => ["taskId", "expectedVersion", "timeZone", ...allowed].includes(key));
  if (!UUID.test(chat.id) || m.clientMutationId !== chat.id || m.entityType !== "TASK" || m.retries !== 0 ||
    typeof m.entityId !== "string" || !m.entityId || m.entityId !== p.taskId || !Number.isSafeInteger(p.expectedVersion) || Number(p.expectedVersion) < 0 ||
    !Number.isSafeInteger(m.createdAt) || m.createdAt <= 0 || typeof p.timeZone !== "string" || !p.timeZone || p.timeZone.length > 100 ||
    !Array.isArray(plan.expectedTasks) || plan.expectedDay !== dayKey()) return false;
  const task = plan.expectedTasks.find(t => t.id === m.entityId);
  if (!task || task.version !== p.expectedVersion || task._pendingLocal === true) return false;
  const transcript = chat.messages?.[0]?.text;
  if (typeof transcript === "string" && isBatchEnvelope(transcript)) {
    const batch = parseReviewedBatch(transcript), named = parseNamedAction(transcript);
    const resolved = named && resolveNamedAction(named, plan.expectedTasks);
    if (!batch || !resolved || !("target" in resolved) || resolved.target.taskId !== m.entityId || resolved.target.version !== p.expectedVersion || m.operation !== "UPDATE_TASK") return false;
    const expected = batchFields(batch);
    return fields(Object.keys(expected)) && Object.entries(expected).every(([key,value]) => p[key] === value);
  }
  switch (m.operation) {
    case "UPDATE_TASK": return (fields(["title"]) && typeof p.title === "string" && !!p.title.trim() && p.title.length <= 200) ||
      (fields(["tier"]) && ["S", "A", "B", "C"].includes(String(p.tier))) ||
      (fields(["repeatDays"]) && task.type === "WEEKLY" && typeof p.repeatDays === "string" && /^(?:[0-6](?:,[0-6])*)$/.test(p.repeatDays)) ||
      (fields(["type", "scheduledDate"]) && p.type === "DAILY" && typeof p.scheduledDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(p.scheduledDate));
    case "COMPLETE_TASK": return fields(["durationMet", "instanceId"]) && (Number(task.allocatedDuration ?? 0) > 0 ?
      typeof p.durationMet === "boolean" && typeof chat.messages?.[0]?.text === "string" && workerEditCommand(chat.messages[0].text).durationMet === p.durationMet : p.durationMet === false) &&
      task.isCompleted !== true && task.isSkipped !== true && (task.type === "WEEKLY" ? p.instanceId === `local_${chat.id}` : p.instanceId === undefined);
    case "UNCOMPLETE_TASK": return fields(["count"]) && p.count === 1 && Number(task.completedFrequency ?? 0) > 0;
    case "SKIP_HABIT_OCCURRENCE": case "RESTORE_HABIT_OCCURRENCE": return fields(["instanceId", "skipped", "scheduledDate"]) &&
      task.type === "WEEKLY" && typeof p.instanceId === "string" && p.instanceId.startsWith("local_") &&
      p.skipped === (m.operation === "SKIP_HABIT_OCCURRENCE") && typeof p.scheduledDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(p.scheduledDate);
    default: return false;
  }
}

// Revalidate the exact projected task view at the transaction boundary. A sync,
// edit or newly ambiguous title between planning and enqueueing invalidates it.
// The snapshot is used in memory only and never persisted with the receipt.
export function mutationSnapshotMatches(plan: CreateCommit, confirmed: Record<string, unknown>[], pending: OutboxMutation[], account: string): boolean {
  if (!validWorkerMutationCommit(plan)) return false;
  const id = plan.mutation.entityId;
  const related = new Set([id, ...plan.expectedTasks!.filter(t => t.templateId === id || t.id === id).map(t => t.id),
    plan.expectedTasks!.find(t => t.id === id)?.templateId, plan.mutation.payload.instanceId].filter((v): v is string => typeof v === "string"));
  if (pending.some(m => related.has(m.entityId ?? "") || (typeof m.payload.instanceId === "string" && related.has(m.payload.instanceId)))) return false;
  return JSON.stringify(projectTasks(confirmed, [...pending].sort((a,b) => a.createdAt - b.createdAt), account)) === JSON.stringify(plan.expectedTasks);
}

/** Validate a plan before opening a transaction. IDs are bound to the turn. */
export function validCreateCommit(plan: CreateCommit): boolean {
  const { chat, mutation: m } = plan;
  const p = m.payload;
  return UUID.test(chat.id) && m.clientMutationId === chat.id && m.entityId === `local_${chat.id}` &&
    m.operation === "CREATE_TASK" && m.entityType === "TASK" && p.id === m.entityId && m.retries === 0 &&
    Number.isSafeInteger(m.createdAt) && m.createdAt > 0 && typeof p.title === "string" && !!p.title.trim() && p.title.length <= 200 &&
    Object.keys(p).every(key => ["id", "title", "type", "repeatDays", "scheduledDate", "timeZone"].includes(key)) &&
    ["DAILY", "WEEKLY", "BACKLOG"].includes(String(p.type)) && typeof p.timeZone === "string" && p.timeZone.length > 0 && p.timeZone.length <= 100 &&
    (p.type === "WEEKLY" ? typeof p.repeatDays === "string" && /^(?:[0-6](?:,[0-6])*)$/.test(p.repeatDays) : p.repeatDays === undefined) &&
    (p.type === "DAILY" ? typeof p.scheduledDate === "string" && Number.isFinite(Date.parse(p.scheduledDate)) : p.scheduledDate === undefined);
}

/** A receipt survives chat import and outbox draining; never replay an old create.
 * All three writes use the existing account store and outbox ordering contract.
 * No network or sync scheduler runs here. A failed transaction commits nothing.
 */
export async function commitWorkerCreate(account: string, current: () => boolean, plan: CreateCommit): Promise<CreateSaveResult> {
  if (!current()) return "binding_mismatch";
  const isCreate = plan.mutation.operation === "CREATE_TASK";
  if (!(isCreate ? validCreateCommit(plan) : validWorkerMutationCommit(plan))) return "journal_invalid";
  try {
    return await localTransaction<CreateSaveResult>(account, ["meta", "outbox", "tasks"], "readwrite", tx => {
      const meta = tx.objectStore("meta"), outbox = tx.objectStore("outbox");
      const receipt = meta.get(RECEIPT_PREFIX + plan.chat.id);
      const inbox = meta.get(BACKGROUND_CHAT_KEY), sequence = meta.get("lastEnqueuedAt"), offlineSince = meta.get("offlineSince");
      const receiptCount = meta.count(IDBKeyRange.bound(RECEIPT_PREFIX, RECEIPT_PREFIX + "\uffff"));
      const pending = outbox.get(plan.mutation.clientMutationId);
      const task = tx.objectStore("tasks").get(plan.mutation.entityId!);
      const allTasks = isCreate ? null : tx.objectStore("tasks").getAll();
      const allPending = isCreate ? null : outbox.getAll();
      let status: CreateSaveResult = "journal_invalid";
      (allPending ?? task).onsuccess = () => {
        try {
          if (!current()) { status = "binding_mismatch"; return; }
          if (receipt.result !== undefined) { status = "duplicate"; return; }
          // Never prune receipts without a proven replay horizon. Fail closed at capacity.
          if (receiptCount.result >= MAX_RECEIPTS) { status = "receipt_full"; return; }
          // A collision without our receipt is not a replay that can be safely accepted.
          if (pending.result !== undefined) return;
          if (isCreate ? task.result !== undefined : !allTasks || !allPending || !mutationSnapshotMatches(plan, allTasks.result, allPending.result, account)) return;
          const box: BackgroundInbox | null = decodeBackgroundInbox(inbox.result?.value);
          if (!box) return;
          const next = appendBackgroundChat(box, plan.chat);
          if (next.status !== "saved") { status = next.status; return; }
          const last = Number(sequence.result?.value ?? 0);
          if (!Number.isSafeInteger(last) || last < 0 || last >= Number.MAX_SAFE_INTEGER) return;
          const createdAt = Math.max(plan.mutation.createdAt, last + 1);
          if (!current()) { status = "binding_mismatch"; return; }
          outbox.add({ ...plan.mutation, createdAt });
          meta.put({ key: "lastEnqueuedAt", value: createdAt });
          if (!offlineSince.result?.value) meta.put({ key: "offlineSince", value: createdAt });
          meta.put({ key: BACKGROUND_CHAT_KEY, value: next.inbox });
          meta.add({ key: RECEIPT_PREFIX + plan.chat.id, value: true });
          status = "saved";
        } catch { tx.abort(); }
      };
      return () => status;
    });
  } catch { return current() ? "journal_invalid" : "binding_mismatch"; }
}
