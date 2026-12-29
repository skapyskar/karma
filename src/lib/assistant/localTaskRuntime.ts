import { batchFields, describeBatch } from "./compoundEdit";
import { sameCompletionTarget, type CompletionTarget } from "./namedCompletion";
import { actionLocalCommand, resolveNamedAction, type NamedAction } from "./namedAction";
import { COMMAND_HELP, resolveLocalTaskMetadataUpdates, resolveWeekdayDate, taskReference, type LocalCommand, type TaskCommand } from "./localCommands";
import { dayKey, dayStart, daysBetween } from "../dates";
import { selectOpenAgendaTasks } from "./agenda";
import { formatProgressSummary } from "../gamification";
import { formatWorkflowStatus, type WorkflowStatus } from "../offline/workflowReceipts";
import { formatPendingSyncSummary } from "./syncStatus";
import { findOfflineTaskTitleCandidates, formatOfflineTaskDetails, formatTaskScheduleDetails, recommendNextOfflineTask, searchOfflineTasks } from "./localTaskSearch";
import { describeLocalMutation } from "./mutationOutcome";
import { taskCopyForDestination } from "./taskDuplication";
import type { TaskCopySource } from "../taskClipboard";
import { pasteScheduleConflict } from "../taskClipboard";
import type { LocalMutationOutcome } from "./mutationOutcome";

// Storage and mutation contracts are intentionally independent of IndexedDB and React.
// The adapter must bind every effect to the supplied account; it must never route
// an in-flight command to whichever account happens to be active later.
type MutationResult = Exclude<LocalMutationOutcome, undefined>;
type TaskPayload = Record<string, unknown> & { taskId: string };
type SyncView = { state: string; pendingCount: number; conflicts: readonly unknown[];
  lastSyncAt: string | null; lastFailureCode: string | null };
export interface LocalTaskPorts {
  activeAccount(): string | null;
  /** Changes on every account transition, including sign-out followed by sign-in. */
  accountEpoch(): number;
  readSnapshot(account: string): Promise<{ tasks: Record<string, unknown>[]; userProfile?: Record<string, unknown> }>;
  readSync(account: string): Promise<SyncView>;
  readWorkflowStatus?(account:string):Promise<WorkflowStatus|null>;
  readOutbox(account: string): Promise<Array<{ operation: string; entityId?: string; payload: Record<string, unknown>; rejected?: boolean; conflictServerTask?: unknown }>>;
  synchronize(account: string): Promise<unknown>;
  isOnline(): boolean;
  // null means no confirmation UI is available, not a negative answer.
  confirmDuration(account: string, prompt: string): boolean | null | Promise<boolean | null>;
  createTask(account: string, payload: Record<string, unknown>): Promise<(NonNullable<MutationResult> & { task: { id: string } }) | null>;
  createTasks(account: string, payloads: Record<string, unknown>[]): Promise<MutationResult>;
  updateTask(account: string, payload: TaskPayload): Promise<MutationResult>;
  updateReviewedTask?(account: string, payload: TaskPayload, guard: {plan: NamedAction; target: CompletionTarget}, current: () => boolean): Promise<MutationResult>;
  updateTasks(account: string, payloads: TaskPayload[]): Promise<MutationResult>;
  createAndUpdateTasks(account: string, creates: Record<string, unknown>[], updates: TaskPayload[]): Promise<MutationResult>;
  completeTask(account: string, payload: { taskId: string; durationMet: boolean; expectedVersion: number }): Promise<MutationResult>;
  uncompleteTask(account: string, taskId: string, count: number, expectedVersion: number): Promise<MutationResult>;
  deleteTask(account: string, taskId: string, expectedVersion: number): Promise<MutationResult>;
  setHabitOccurrenceSkipped(account: string, payload: { taskId: string; instanceId: string; skipped: boolean; occurrenceDate: Date }): Promise<MutationResult>;
}
class LocalAccountChanged extends Error {}
const accountChangedReply = "The active account changed. Check the current account and sync status before trying again.";


export type DeleteProposal = { taskId: string; title: string; version: number; expiresAt: number };
export type TaskChoice = { taskId: string; title: string; label: string; version: number };
export type LocalReferences = { userId: string; expiresAt: number; results: Array<{ taskId: string; title: string; version: number }> };
export type FollowUpOffer = { label: string; command: LocalCommand };
type Reply = { text: string; deleteProposal?: DeleteProposal; taskId?: string; taskIds?: string[]; choices?: TaskChoice[]; command?: TaskCommand;
  references?: LocalReferences;
  needsOnlineResolution?: boolean;
  offer?: FollowUpOffer; reason?: string };
type TaskRecord = Record<string, unknown> & { id: string; title: string; version: number; venue?: unknown; plannedStartTime?: unknown; plannedEndTime?: unknown };
type LocalEditUpdates = Extract<LocalCommand, { kind: "editFields" }>["updates"];

function isTask(row: Record<string, unknown>): row is TaskRecord {
  return typeof row.id === "string" && typeof row.title === "string" && typeof row.version === "number";
}

function prepareLocalFieldUpdate(task: TaskRecord, updates: LocalEditUpdates):
  { ok: true; fields: Record<string, unknown>; changed: boolean } | { ok: false; error: string } {
  const allowed = ["venue", "allocatedDuration", "frequency", "scheduledDate", "deadlineTime"];
  if (!Object.keys(updates).length || Object.keys(updates).some(key => !allowed.includes(key))) {
    return { ok: false, error: "Choose at least one supported task field." };
  }
  const hasVenue = Object.hasOwn(updates, "venue");
  const hasDuration = Object.hasOwn(updates, "allocatedDuration");
  const hasFrequency = Object.hasOwn(updates, "frequency");
  const hasScheduledDate = Object.hasOwn(updates, "scheduledDate");
  const hasDeadlineTime = Object.hasOwn(updates, "deadlineTime");
  const venue = updates.venue === null || (typeof updates.venue === "string" && !updates.venue.trim())
    ? null : typeof updates.venue === "string" ? updates.venue.trim() : undefined;
  const validDate = (value: unknown) => value === null || typeof value === "string" && Number.isFinite(Date.parse(value));
  if ((hasVenue && (venue === undefined || venue !== null && venue.length > 200)) ||
      (hasDuration && updates.allocatedDuration !== null && (!Number.isSafeInteger(updates.allocatedDuration) ||
        Number(updates.allocatedDuration) < 1 || Number(updates.allocatedDuration) > 1440)) ||
      (hasFrequency && (!Number.isSafeInteger(updates.frequency) || Number(updates.frequency) < 1 || Number(updates.frequency) > 50)) ||
      (hasScheduledDate && !validDate(updates.scheduledDate)) || (hasDeadlineTime && !validDate(updates.deadlineTime))) {
    return { ok: false, error: "Choose a valid venue, duration, repetition count, scheduled day, or deadline." };
  }
  if (hasScheduledDate && task.type !== "DAILY") return { ok: false, error: "Only daily tasks have an editable scheduled day." };
  const fields = {
    ...(hasVenue && { venue }),
    ...(hasDuration && { allocatedDuration: updates.allocatedDuration }),
    ...(hasFrequency && { frequency: updates.frequency }),
    ...(hasScheduledDate && { scheduledDate: updates.scheduledDate }),
    ...(hasDeadlineTime && { deadlineTime: updates.deadlineTime }),
  };
  const changed = (hasVenue && venue !== (typeof task.venue === "string" ? task.venue : null)) ||
    (hasDuration && updates.allocatedDuration !== (typeof task.allocatedDuration === "number" ? task.allocatedDuration : null)) ||
    (hasFrequency && updates.frequency !== (typeof task.frequency === "number" ? task.frequency : 1)) ||
    (hasScheduledDate && dateKey(updates.scheduledDate) !== dateKey(task.scheduledDate)) ||
    (hasDeadlineTime && (updates.deadlineTime === null ? task.deadlineTime != null :
      Date.parse(String(updates.deadlineTime)) !== Date.parse(String(task.deadlineTime))));
  return { ok: true, fields, changed: Boolean(changed) };
}

const taskCopyDateFields = ["plannedDate", "scheduledDate", "deadline", "deadlineTime", "plannedStartTime", "plannedEndTime"] as const;

function localCopySource(task: TaskRecord): (TaskCopySource & { version: number }) | null {
  const asDate = (value: unknown) => {
    if (value == null) return null;
    const date = value instanceof Date ? new Date(value) : typeof value === "string" || typeof value === "number" ? new Date(value) : null;
    return date && Number.isFinite(date.getTime()) ? date : undefined;
  };
  const dates = Object.fromEntries(taskCopyDateFields.map(field => [field, asDate(task[field])])) as Record<typeof taskCopyDateFields[number], Date | null | undefined>;
  if (taskCopyDateFields.some(field => dates[field] === undefined) || !dates.plannedDate) return null;
  if (typeof task.type !== "string" || typeof task.tier !== "string" || typeof task.category !== "string" ||
      typeof task.frequency !== "number" || !Number.isSafeInteger(task.frequency) || task.frequency < 1) return null;
  return {
    version: task.version, title: task.title,
    description: typeof task.description === "string" ? task.description : null,
    venue: typeof task.venue === "string" ? task.venue : null,
    type: task.type as TaskCopySource["type"], tier: task.tier as TaskCopySource["tier"],
    category: task.category as TaskCopySource["category"],
    repeatDays: typeof task.repeatDays === "string" ? task.repeatDays : null,
    allocatedDuration: typeof task.allocatedDuration === "number" ? task.allocatedDuration : null,
    frequency: task.frequency,
    plannedDate: dates.plannedDate, scheduledDate: dates.scheduledDate ?? null,
    deadline: dates.deadline ?? null, deadlineTime: dates.deadlineTime ?? null,
    plannedStartTime: dates.plannedStartTime ?? null, plannedEndTime: dates.plannedEndTime ?? null,
  };
}

function normalized(value: string) {
  return value.normalize("NFKC").toLowerCase().trim().replace(/\s+/g, " ");
}

function dateKey(value: unknown) {
  const date = new Date(String(value ?? ""));
  return Number.isNaN(date.getTime()) ? null : dayKey(date);
}

function dueTime(value: unknown) {
  const time = new Date(String(value ?? "")).getTime();
  return Number.isFinite(time) ? time : Infinity;
}

const reviewSync = "The change needs attention. Open the sync indicator to review it.";

function syncFailureExplanation(code: string | null) {
  switch (code) {
    case "NETWORK": return "Karma could not reach the server.";
    case "AUTHENTICATION": return "Your sign-in may need to be refreshed.";
    case "ACCESS_DENIED": return "The server denied this account’s sync request.";
    case "TEMPORARY_SERVER": return "The server is temporarily unavailable.";
    case "SERVER_REJECTED": return "The server rejected the sync request.";
    case "INVALID_RESPONSE": return "The server returned invalid sync data.";
    case "LOCAL_STORAGE": return "This device could not read or write its offline sync data.";
    case "UNKNOWN": return "Karma could not determine why sync failed.";
    default: return null;
  }
}

function referencesFor(userId: string, tasks: TaskRecord[]): LocalReferences {
  return { userId, expiresAt: Date.now() + 5 * 60_000,
    results: tasks.slice(0, 8).map(task => ({ taskId: task.id, title: task.title, version: task.version })) };
}

export function referencesFromTaskSearchResults(userId: string, toolResults: unknown[], now = Date.now()): LocalReferences | undefined {
  type SearchResult = { rows: unknown[] } | { invalid: true };
  const searches: SearchResult[] = toolResults.flatMap<SearchResult>(value => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return [];
    const entry = value as Record<string, unknown>;
    if (entry.tool !== "search_tasks" || entry.ok !== true || !entry.result || typeof entry.result !== "object" || Array.isArray(entry.result)) return [];
    const rows = (entry.result as Record<string, unknown>).tasks;
    return Array.isArray(rows) ? [{ rows }] : [{ invalid: true }];
  });
  if (!searches.length || searches.some(search => "invalid" in search)) return undefined;
  const byId = new Map<string, LocalReferences["results"][number]>();
  for (const search of searches) {
    if (!("rows" in search)) continue;
    for (const value of search.rows) {
      if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
      const row = value as Record<string, unknown>;
      if (typeof row.id !== "string" || !row.id.trim() || typeof row.title !== "string" || !row.title.trim() ||
        !Number.isSafeInteger(row.version) || Number(row.version) < 0) return undefined;
      const task = { taskId: row.id, title: row.title, version: Number(row.version) };
      const existing = byId.get(task.taskId);
      if (existing && (existing.title !== task.title || existing.version !== task.version)) return undefined;
      byId.set(task.taskId, task);
    }
  }
  const results = [...byId.values()].slice(0, 8);
  return results.length ? { userId, expiresAt: now + 5 * 60_000, results } : undefined;
}

/** The local command engine is reusable without a mounted dashboard or browser UI.
 * No provider request, storage instance, or sync scheduler is created here. */
export function createLocalTaskRuntime(ports: LocalTaskPorts) {
  function matchesAccount(account: string, epoch: number): boolean {
    return Boolean(account) && ports.activeAccount() === account && ports.accountEpoch() === epoch;
  }

  async function fenced<T>(account: string, epoch: number, effect: () => T | Promise<T>): Promise<T> {
    if (!matchesAccount(account, epoch)) throw new LocalAccountChanged();
    try {
      const result = await effect();
      if (!matchesAccount(account, epoch)) throw new LocalAccountChanged();
      return result;
    } catch (error) {
      if (!matchesAccount(account, epoch)) throw new LocalAccountChanged();
      throw error;
    }
  }

  async function scopedReply(account: string, run: (epoch: number) => Promise<Reply>): Promise<Reply> {
    const epoch = ports.accountEpoch();
    const wasActive = ports.activeAccount() === account;
    try {
      const reply = await run(epoch);
      if (wasActive && !matchesAccount(account, epoch)) throw new LocalAccountChanged();
      return reply;
    }
    catch (error) { if (error instanceof LocalAccountChanged) return { text: accountChangedReply }; throw error; }
  }

  async function executeTaskCommand(userId: string, epoch: number, command: LocalCommand, selectedId?: string, choice?: TaskChoice,
    references?: LocalReferences, namedGuard?: { plan: NamedAction; target: CompletionTarget; current?: () => boolean }): Promise<Reply> {
    if (command.kind === "clarifyInventory") return { text: command.prompt };
    if (command.kind === "greet") return { text: "Hey! Want to see what’s on your plate today?",
      offer: { label: "Show tasks for today", command: { kind: "list", list: "today" } } };
    if (command.kind === "thanks") return { text: "Anytime. I’m here if you want to tackle the next thing." };
    if (command.kind === "help") return { text: COMMAND_HELP };
    const snapshot = await fenced(userId, epoch, () => ports.readSnapshot(userId));
    if (ports.activeAccount() !== userId || snapshot.userProfile?.id !== userId) {
      return { text: "Open your synced Karma account to use task commands." };
    }
    if (command.kind === "workflowStatus") {
      if (!ports.readWorkflowStatus) return {text:"Workflow status is unavailable in this runtime."};
      const status=await fenced(userId,epoch,()=>ports.readWorkflowStatus!(userId));
      return {text:formatWorkflowStatus(status)};
    }
    const now = new Date();
    const today = dayKey(now);
    const tomorrow = dayStart(now);
    tomorrow.setDate(tomorrow.getDate() + 1);
    const tasks = snapshot.tasks.filter(isTask);
    if (namedGuard) {
      const resolved = resolveNamedAction(namedGuard.plan, tasks, now);
      if (JSON.stringify(command) !== JSON.stringify(actionLocalCommand(namedGuard.plan)) || !("target" in resolved) || !sameCompletionTarget(namedGuard.target, resolved.target)) {
        return { text: "The proposed entry changed. Ask for a fresh action proposal. No change was made." };
      }
      choice = resolved.target;
    }
    if (command.kind === "reviewedBatch") {
      if (!namedGuard || !ports.updateReviewedTask) return { text: "Review and confirm the complete set of edits first. Nothing changed." };
      const guard = namedGuard;
      const result = await fenced(userId, epoch, () => ports.updateReviewedTask!(userId, {taskId: guard.target.taskId, expectedVersion: guard.target.version, ...batchFields(command, now)}, guard, () => matchesAccount(userId, epoch) && (!guard.current || guard.current())));
      return {text: describeLocalMutation(result, `Updated “${guard.target.title}” together: ${describeBatch(command)}.`, "The reviewed changes could not be queued. Check the task and request a fresh proposal."), taskId: guard.target.taskId};
    }
    const templateInstances = new Set(tasks.filter(task => dateKey(task.scheduledDate) === today).map(task => task.templateId));
    const activeTasks = tasks.filter(task => task.type !== "WEEKLY" || !templateInstances.has(task.id));
    if (command.kind === "syncStatus") {
      const [status, outbox] = await Promise.all([fenced(userId, epoch, () => ports.readSync(userId)), fenced(userId, epoch, () => ports.readOutbox(userId))]);
      const text = formatPendingSyncSummary(outbox, tasks);
      const failure = syncFailureExplanation(status.lastFailureCode);
      if (failure) return { text: `${outbox.length ? text : "There are no queued task changes."} ${failure} Tap the sync indicator to retry.` };
      return { text: outbox.length === 0 && status.state !== "synced" ?
        `There are no queued task changes. Sync status: ${status.state.replaceAll("_", " ")}.` : text };
    }
    if (command.kind === "retrySync") {
      if (!ports.isOnline()) return { text: "This device is offline. Your changes remain saved here; reconnect, then ask me to sync again." };
      const before = await fenced(userId, epoch, () => ports.readSync(userId));
      if (before.conflicts.length) return { text: `${before.conflicts.length} queued change${before.conflicts.length === 1 ? " needs" : "s need"} review in the sync panel. I left conflicted or rejected changes untouched.` };
      if (before.pendingCount === 0) return { text: "There are no queued changes to sync; this device is up to date." };
      try {
        await fenced(userId, epoch, () => ports.synchronize(userId));
        if (ports.activeAccount() !== userId) return { text: "The active account changed before sync finished. Open the sync panel to check the current account." };
        const after = await fenced(userId, epoch, () => ports.readSync(userId));
        if (after.state === "synced") return { text: "Your queued changes have synced." };
        if (after.conflicts.length) return { text: `${after.conflicts.length} queued change${after.conflicts.length === 1 ? " needs" : "s need"} review in the sync panel. I did not retry those conflicts.` };
        return { text: `${after.pendingCount} change${after.pendingCount === 1 ? " is" : "s are"} still waiting to sync. Check the sync panel for its current status.` };
      } catch (error) {
        if (error instanceof LocalAccountChanged) throw error;
        return { text: "I couldn’t finish syncing. Your local changes are still saved; check the sync panel before trying again." };
      }
    }
    if (command.kind === "progress") {
      const sync = await fenced(userId, epoch, () => ports.readSync(userId));
      return { text: formatProgressSummary({
        xp: Number(snapshot.userProfile.xp ?? 0), coins: Number(snapshot.userProfile.coins ?? 0),
        streakDays: Number(snapshot.userProfile.streakDays ?? 0), synced: sync.state === "synced",
      }) };
    }
    if (command.kind === "next") {
      const recommendation = recommendNextOfflineTask(activeTasks, now);
      if (!recommendation) return { text: "Nothing is scheduled for today or overdue. Want to check upcoming tasks or your backlog?",
        offer: { label: "Show my backlog", command: { kind: "list", list: "backlog" } } };
      const { task, reason: reasonCode } = recommendation;
      const reason = reasonCode === "overdue" ? "It’s overdue" : reasonCode === "scheduled-today" ? "It’s scheduled for today" :
        reasonCode === "upcoming" ? "It’s your next scheduled task" : "Your next task is in the backlog";
      return { text: `I’d start with “${task.title}”. ${reason}.`, taskId: task.id, references: referencesFor(userId, [task]),
        reason: `I considered its schedule, deadline and priority. “${task.title}” came out on top.` };
    }
    if (command.kind === "list") {
      const date = command.list === "tomorrow" ? tomorrow : new Date(now);
      if (command.list === "weekday") {
        date.setTime(resolveWeekdayDate(date, command.weekday, command.nextWeek).getTime());
      }
      const status = await fenced(userId, epoch, () => ports.readSync(userId));
      if (ports.activeAccount() !== userId) return { text: "Your account changed. Ask again in the active account." };
      const note = status.conflicts.length ? "Local view includes unresolved sync conflicts." :
        status.pendingCount ? "Includes local changes waiting to sync." :
        !status.lastSyncAt || status.state !== "synced" || Date.now() - Date.parse(status.lastSyncAt) > 60_000
          ? "Showing cached data. Recent changes may be missing." : "";
      const pending = activeTasks.filter(task => task.isSkipped !== true && task.isCompleted !== true);
      const calendarList = command.list === "today" || command.list === "tomorrow" || command.list === "weekday";
      const matches = calendarList ? selectOpenAgendaTasks(tasks, date) : command.list === "habits" ? tasks.filter(task => task.type === "WEEKLY" && task.isCompleted !== true) : pending.filter(task => {
        if (command.list === "all") return true;
        if (command.list === "backlog") return task.type === "BACKLOG";
        const scheduled = dateKey(task.scheduledDate);
        if (command.list === "overdue") {
          return task.type !== "WEEKLY" && (Math.min(dueTime(task.deadline), dueTime(task.deadlineTime)) < now.getTime() ||
            (scheduled !== null && scheduled < today));
        }
        return false;
      });
      const dayLabel = command.list === "weekday" ?
        `${["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][command.weekday]}${command.nextWeek ? " next week" : ""}` :
        command.list === "tomorrow" ? "tomorrow" : command.list === "today" ? "today" : null;
      if (!matches.length && note) return { text: `No open entries found locally${dayLabel ? ` for ${dayLabel}` : ""}. ${note}` };
      if (!matches.length) return { text: dayLabel ? `No open entries for ${dayLabel} in this device’s task list. Want to check another day or your backlog?` : "You’re clear here. Want to check another day or your backlog?" };
      const isHabitList = command.list === "habits";
      const visibleMatches = matches.slice(0, 8);
      const names = visibleMatches.map(task => {
        const progress = Number(task.frequency ?? 1) > 1 ? ` (${Number(task.completedFrequency ?? 0)}/${task.frequency})` : "";
        const details = formatTaskScheduleDetails(task);
        return `• ${task.title}${progress}${details ? ` · ${details}` : ""}`;
      });
      if (matches.length > names.length) names.push(`Plus ${matches.length - names.length} more in ${isHabitList ? "Habits" : "Tasks"}.`);
      const intro = isHabitList
        ? `You have ${matches.length} recurring habit${matches.length === 1 ? "" : "s"}.`
        : dayLabel ? `You have ${matches.length} open ${matches.length === 1 ? "task" : "tasks"} for ${dayLabel}.` :
        matches.length === 1 ? "There’s one open task." : `You have ${matches.length} open tasks.`;
      return { text: [intro, ...names, note].filter(Boolean).join("\n"), taskIds: visibleMatches.map(task => task.id), references: referencesFor(userId, visibleMatches),
        ...(matches.length === 1 && { taskId: matches[0].id }) };
    }
    if (command.kind === "search") {
      const result = searchOfflineTasks(tasks, command.query, command.list, {
        status: command.status, tier: command.tier, category: command.category, sortBy: command.sortBy, referenceDate: now,
        limit: command.titlesOnly ? 50 : undefined,
      });
      if (!result.total) return { text: command.query ?
        `I couldn't find an open task matching “${command.query}” in ${command.list === "all" ? "your tasks" : `your ${command.list}`}.` :
        `No tasks match those filters in ${command.list === "all" ? "your tasks" : `your ${command.list}`}.` };
      const rows = result.matches.map(task => {
        if (command.titlesOnly) return `• ${task.title}`;
        const details = [task.type === "BACKLOG" ? "Backlog" : task.type === "WEEKLY" ? "Habit" : null,
          typeof task.tier === "string" ? `Tier ${task.tier}` : null,
          typeof task.venue === "string" && task.venue.trim() ? task.venue.trim() : null].filter(Boolean);
        return `• ${task.title}${details.length ? ` · ${details.join(" · ")}` : ""}`;
      });
      if (result.total > rows.length) rows.push(`Plus ${result.total - rows.length} more. Narrow your search to see fewer matches.`);
      const statusLabel = command.status === "completed" ? "completed" : command.status === "all" ? "total" : "open";
      return { text: [`Found ${result.total} ${statusLabel} ${result.total === 1 ? "task" : "tasks"}${command.sortBy ? `, sorted by ${command.sortBy}` : ""}.`, ...rows].join("\n"),
        taskIds: result.matches.flatMap(task => typeof task.id === "string" ? [task.id] : []).slice(0, 20),
        references: referencesFor(userId, result.matches) };
    }
    if (command.kind === "create") {
      const fields = command.list === "backlog" ? { type: "BACKLOG" } :
        command.list === "daily habit" || command.list === "weekly habit" ?
          { type: "WEEKLY", repeatDays: command.repeatDays ?? "0,1,2,3,4,5,6" } :
        { type: "DAILY", scheduledDate: (command.list === "tomorrow" ? tomorrow : dayStart(now)).toISOString() };
      const weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
      const destination = command.list === "backlog" ? "to Backlog" :
        command.list === "daily habit" ? "as a daily habit" : command.list === "weekly habit" ?
          `as a habit on ${String(command.repeatDays ?? "").split(",").map(Number).map(day => weekdays[day]).filter(Boolean).join(", ")}` :
          `for ${command.list}`;
      const result = await fenced(userId, epoch, () => ports.createTask(userId, { title: command.title, ...fields }));
      return { text: describeLocalMutation(result, `Saved “${command.title}” ${destination}.`, reviewSync), taskId: result?.task.id };
    }
    const offlineCreationActions = command.kind === "duplicate" ? [command] :
      command.kind === "compound" && command.actions.length > 0 && command.actions.every(action => action.kind === "create" || action.kind === "duplicate")
        ? command.actions : null;
    if (offlineCreationActions) {
      const payloads: Record<string, unknown>[] = [];
      const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
      for (const action of offlineCreationActions) {
        if (action.kind === "create") {
          const fields = action.list === "backlog" ? { type: "BACKLOG" } :
            action.list === "daily habit" || action.list === "weekly habit" ?
              { type: "WEEKLY", repeatDays: action.repeatDays ?? "0,1,2,3,4,5,6" } :
              { type: "DAILY", scheduledDate: (action.list === "tomorrow" ? tomorrow : dayStart(now)).toISOString() };
          payloads.push({ title: action.title, ...fields });
          continue;
        }
        const matches = tasks.filter(task => normalized(task.title) === normalized(action.title));
        if (matches.length !== 1) {
          return { text: matches.length
            ? `I found more than one task called “${action.title}”. No copies were queued; use a more specific title or resolve the duplicate tasks first.`
            : `I couldn’t find “${action.title}” in this account’s offline task list. No copies were queued; sync or open the task list first.` };
        }
        const source = matches[0];
        const copySource = localCopySource(source);
        if (!copySource) return { text: `“${source.title}” has task details that can’t be copied safely from this offline cache. No copies were queued.` };
        const copied = taskCopyForDestination(copySource, source.version, action.destination, timezone, now);
        if (!copied.ok) return { text: `${copied.error} No copies were queued.` };
        const candidate = { ...copied.input, ...(copied.pasteTimeZone && { pasteTimeZone: copied.pasteTimeZone }) };
        if (candidate.plannedStartTime || candidate.plannedEndTime) {
          const conflict = pasteScheduleConflict(candidate, [...tasks, ...payloads]);
          if (conflict) return { text: `${conflict} No copies were queued.` };
        }
        payloads.push({ ...copied.input });
      }
      const result = await fenced(userId, epoch, () => ports.createTasks(userId, payloads));
      if (!result) return { text: "I couldn’t queue the complete set of requested tasks on this account, so no task was added." };
      const copyCount = offlineCreationActions.filter(action => action.kind === "duplicate").length;
      const createCount = offlineCreationActions.length - copyCount;
      const summary = [createCount ? `${createCount} new item${createCount === 1 ? "" : "s"}` : "",
        copyCount ? `${copyCount} cop${copyCount === 1 ? "y" : "ies"}` : ""].filter(Boolean).join(" and ");
      const lines = offlineCreationActions.map(action => action.kind === "duplicate"
        ? `• Copy of “${action.title}” → ${action.destination === "BACKLOG" ? "Dump" : action.destination === "DAILY" ? "Today" : "Habits"}`
        : `• “${action.title}” (${action.list === "backlog" ? "Dump" : action.list === "daily habit" || action.list === "weekly habit" ? "habit" : action.list})`);
      return { text: `Queued ${summary} on this device. It will sync when the connection is available; check sync status for server confirmation.\n${lines.join("\n")}` };
    }
    if (command.kind === "compound") {
      if (command.actions.every(action => action.kind === "rename" || action.kind === "prioritize")) {
        const resolution = resolveLocalTaskMetadataUpdates(command.actions, tasks);
        if ("error" in resolution) {
          if (resolution.error === "missing_or_ambiguous") return { text: `I couldn’t uniquely match “${resolution.target}”. No changes were queued.`, needsOnlineResolution: true };
          if (resolution.error === "conflicting") return { text: `I heard conflicting changes for “${resolution.target}”. Nothing was changed.` };
          return { text: "I couldn’t safely interpret every change, so nothing was queued." };
        }
        const result = await fenced(userId, epoch, () => ports.updateTasks(userId, resolution.updates));
        if (!result) return { text: "I couldn’t queue all of those changes against the latest task versions, so nothing was changed." };
        const lines = resolution.updates.map(update => {
          const task = tasks.find(row => row.id === update.taskId)!;
          return `• “${task.title}”${update.title ? ` → “${update.title}”` : ""}${update.tier ? ` · tier ${update.tier}` : ""}`;
        });
        return { text: `${describeLocalMutation(result, `Queued updates for ${resolution.updates.length} tasks.`, reviewSync)}\n${lines.join("\n")}` };
      }
      if (command.actions.some(action => action.kind === "create") &&
        command.actions.some(action => action.kind === "rename" || action.kind === "prioritize")) {
        const resolution = resolveLocalTaskMetadataUpdates(command.actions.filter((action): action is Extract<LocalCommand, { kind: "rename" | "prioritize" }> =>
          action.kind === "rename" || action.kind === "prioritize"), tasks);
        if ("error" in resolution) {
          if (resolution.error === "missing_or_ambiguous") return { text: `I couldn’t uniquely match “${resolution.target}”. No changes were queued.`, needsOnlineResolution: true };
          if (resolution.error === "conflicting") return { text: `I heard conflicting changes for “${resolution.target}”. Nothing was changed.` };
          return { text: "I couldn’t safely interpret every change, so nothing was queued." };
        }
        const payloads = command.actions.filter((action): action is Extract<LocalCommand, { kind: "create" }> => action.kind === "create")
          .map(action => action.list === "backlog" ? { title: action.title, type: "BACKLOG" } :
            action.list === "daily habit" || action.list === "weekly habit" ?
              { title: action.title, type: "WEEKLY", repeatDays: action.repeatDays ?? "0,1,2,3,4,5,6" } :
              { title: action.title, type: "DAILY", scheduledDate: (action.list === "tomorrow" ? tomorrow : dayStart(now)).toISOString() });
        const result = await fenced(userId, epoch, () => ports.createAndUpdateTasks(userId, payloads, resolution.updates));
        if (!result) return { text: "I couldn’t queue that entire request against the latest task versions, so no changes were queued." };
        return { text: describeLocalMutation(result,
          `Queued ${payloads.length} new item${payloads.length === 1 ? "" : "s"} and ${resolution.updates.length} task update${resolution.updates.length === 1 ? "" : "s"}.`, reviewSync) };
      }
      return { text: "I couldn’t safely interpret every part of that request, so I made no changes." };
    }
    if (!("target" in command)) return { text: COMMAND_HELP };
    const target = normalized(command.target);
    const reference = taskReference(target);
    const useSelection = reference === "current" || reference === "previous" || typeof reference === "number";
    let referencedTaskId: string | undefined;
    if (reference !== null && !choice) {
      if (references && (references.userId !== userId || Date.now() >= references.expiresAt)) {
        return { text: "That task reference expired. Ask me to list the tasks again before changing anything." };
      }
      if (reference === "previous" && references?.results.length !== 1) {
        return { text: "Which previous task do you mean? Ask me to list the tasks again, then choose one." };
      }
      const referenced = typeof reference === "number" ? references?.results[reference] :
        (reference === "current" || reference === "previous") && references?.results.length === 1 ? references.results[0] : undefined;
      if (referenced) {
        const current = tasks.find(task => task.id === referenced.taskId);
        if (!current) return { text: "That task isn’t in the current offline cache. I’ll check the latest server task before changing anything.",
          needsOnlineResolution: true };
        if (current.version !== referenced.version || current.title !== referenced.title) {
          return { text: "That task changed since it was last checked. I’ll verify the latest version before changing anything.",
            needsOnlineResolution: true };
        }
        referencedTaskId = current.id;
      } else if (typeof reference === "number" || reference === "previous" || !selectedId) {
        return { text: "Which task do you mean? Ask me to list the tasks again, then choose one." };
      }
    }
    const progressCommand = command.kind === "complete" || command.kind === "undo";
    const eligible = progressCommand ? activeTasks : tasks;
    // Completed/skipped historical duplicates must not obscure an open exact match.
    const openExact = command.kind === "complete" ? eligible.filter(task => normalized(task.title) === target && task.isCompleted !== true && task.isSkipped !== true &&
      (!task.templateId || dateKey(task.scheduledDate) === today)) : [];
    const completionMatches = openExact.length ? openExact : eligible.filter(task => normalized(task.title) === target);
    const matches = choice ? tasks.filter(task => task.id === choice.taskId && task.version === choice.version) :
      useSelection ? tasks.filter(task => task.id === (referencedTaskId ?? selectedId)) : completionMatches;
    if (choice && matches.length === 0) return { text: "That task changed while we were talking. Ask me again and I’ll check the latest version." };
    if (!useSelection && !choice && matches.length !== 1) {
      const candidates = matches.length ? matches : findOfflineTaskTitleCandidates(eligible, target);
      if (candidates.length > 5) return { text: "I found several possible matches. Tell me a few more words from the task’s title." };
      if (candidates.length) return {
        text: candidates.length === 1 ? `Did you mean “${candidates[0].title}”?` : "Which task did you mean? Pick one below or say its number.",
        command,
        choices: candidates.map((task, index) => ({
          taskId: task.id, title: task.title, version: task.version,
          label: `${index + 1}. ${task.title} · ${dateKey(task.scheduledDate) ?? String(task.type ?? "Task")} · Tier ${String(task.tier ?? "C")}`,
        })),
      };
    }
    if (!matches.length) {
      return { text: useSelection ? "Open the intended task and tap Ask assistant first." :
        "I couldn't find that task in the current offline list.",
        needsOnlineResolution: !useSelection };
    }
    let task = matches[0];
    if (progressCommand && task.type === "WEEKLY") {
      task = tasks.find(row => row.templateId === task.id && dateKey(row.scheduledDate) === today) ?? task;
    }
    if (command.kind === "details") return { text: formatOfflineTaskDetails(task), taskId: task.id, references: referencesFor(userId, [task]) };
    if (command.kind === "delete") {
      return { text: `Delete “${task.title}”? Completed progress and its rewards may be removed.`, deleteProposal: {
        taskId: task.id, title: task.title, version: task.version, expiresAt: Date.now() + 5 * 60_000,
      } };
    }
    if (command.kind === "move") {
      if (task.type === "WEEKLY" || task.templateId) return { text: "Change repeat days in the habit editor." };
      if (task.isCompleted === true) return { text: "This task is already complete." };
      if (task.plannedStartTime || task.plannedEndTime) return { text: "This task has a timed slot. Use the scheduler to move it." };
      const result = await fenced(userId, epoch, () => ports.updateTask(userId, { taskId: task.id, expectedVersion: task.version, type: "DAILY",
        scheduledDate: command.day === "tomorrow" ? tomorrow : dayStart(now) }));
      return { text: describeLocalMutation(result, `Moved “${task.title}” to ${command.day}.`, reviewSync), taskId: task.id };
    }
    if (command.kind === "repeat") {
      if (task.type !== "WEEKLY") return { text: `“${task.title}” is not a recurring habit, so I left it unchanged.` };
      const result = await fenced(userId, epoch, () => ports.updateTask(userId, { taskId: task.id, expectedVersion: task.version, repeatDays: command.repeatDays }));
      const names = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
      const days = command.repeatDays.split(",").map(Number).map(day => names[day]).filter(Boolean).join(", ");
      return { text: describeLocalMutation(result, `Updated “${task.title}” to repeat on ${days}.`, reviewSync), taskId: task.id };
    }
    if (command.kind === "skipOccurrence" || command.kind === "restoreOccurrence") {
      if (task.type !== "WEEKLY") return { text: `“${task.title}” is not a recurring habit, so I left it unchanged.` };
      const occurrenceDate = command.occurrenceDate ? new Date(command.occurrenceDate) : dayStart(now);
      const occurrenceDay = dayStart(occurrenceDate);
      const occurrenceOffset = daysBetween(dayStart(now), occurrenceDay);
      if (!Number.isFinite(occurrenceDate.getTime()) || occurrenceOffset < 0 || occurrenceOffset > 90) {
        return { text: `Choose a scheduled occurrence within the next 90 days.` };
      }
      if (!String(task.repeatDays ?? "").split(",").includes(String(occurrenceDay.getDay()))) {
        return { text: `“${task.title}” is not scheduled for that date.` };
      }
      const occurrenceKey = dayKey(occurrenceDay);
      const occurrence = tasks.find(row => row.templateId === task.id && dateKey(row.scheduledDate) === occurrenceKey);
      const skipping = command.kind === "skipOccurrence";
      const occurrenceLabel = occurrenceDay.toLocaleDateString();
      if (skipping && occurrence?.isCompleted === true) return { text: `“${task.title}” is already completed on ${occurrenceLabel}.` };
      if (skipping && Number(occurrence?.completedFrequency ?? 0) > 0) return { text: `“${task.title}” has progress on ${occurrenceLabel}, so I left it unchanged.` };
      if (!skipping && occurrence?.isSkipped !== true) return { text: `“${task.title}” has no skipped occurrence to restore on ${occurrenceLabel}.` };
      const instanceId = skipping ? `local_${crypto.randomUUID()}` : String(occurrence!.id);
      const result = await fenced(userId, epoch, () => ports.setHabitOccurrenceSkipped(userId, { taskId: task.id, instanceId, skipped: skipping, occurrenceDate: occurrenceDay }));
      return { text: describeLocalMutation(result, skipping ?
        `Skipped “${task.title}” for ${occurrenceDay.toLocaleDateString()}. The weekly habit itself is unchanged.` :
        `Restored “${task.title}” for ${occurrenceDay.toLocaleDateString()}.`, reviewSync), taskId: skipping ? instanceId : occurrence!.id };
    }
    if (command.kind === "rename" || command.kind === "prioritize") {
      if (command.kind === "rename" && (!command.title || command.title.length > 200)) {
        return { text: "Choose a title of 1 to 200 characters." };
      }
      const fields = command.kind === "rename" ? { title: command.title } : { tier: command.tier };
      const result = await fenced(userId, epoch, () => ports.updateTask(userId, { taskId: task.id, expectedVersion: task.version, ...fields }));
      const text = command.kind === "rename" ? `Renamed “${task.title}” to “${command.title}”.` :
        `Set “${task.title}” to tier ${command.tier}.`;
      return { text: describeLocalMutation(result, text, reviewSync), taskId: task.id };
    }
    if (command.kind === "editFields") {
      const edit = prepareLocalFieldUpdate(task, command.updates);
      if (!edit.ok) return { text: `${edit.error} No changes were queued.` };
      if (!edit.changed) return { text: "This task already has those details. No changes were queued." };
      const result = await fenced(userId, epoch, () => ports.updateTask(userId, { taskId: task.id, expectedVersion: task.version, ...edit.fields }));
      return { text: describeLocalMutation(result, `Updated “${task.title}” details.`, reviewSync), taskId: task.id };
    }
    if (command.kind === "undo") {
      if (Number(task.completedFrequency ?? 0) < 1) return { text: "This task has no logged progress to undo." };
      const result = await fenced(userId, epoch, () => ports.uncompleteTask(userId, task.id, 1, task.version));
      return { text: describeLocalMutation(result, `Undid one completion for “${task.title}”.`, reviewSync), taskId: task.id };
    }
    if (task.isCompleted === true) return { text: "This task is already complete." };
    if (task.isSkipped === true) return { text: "This task or habit occurrence is skipped. No progress was changed." };
    if (task.type === "WEEKLY" && !String(task.repeatDays ?? "").split(",").includes(String(now.getDay()))) {
      return { text: "This habit isn’t scheduled for today." };
    }
    const durationMet = Number(task.allocatedDuration ?? 0) > 0
      ? await fenced(userId, epoch, () => ports.confirmDuration(userId, `Did you spend at least ${task.allocatedDuration} minutes on “${task.title}”?`))
      : false;
    if (durationMet === null) return { text: "Confirm the time spent before logging this completion. No progress was changed." };
    if (namedGuard) {
      const fresh = await fenced(userId, epoch, () => ports.readSnapshot(userId));
      const resolved = resolveNamedAction(namedGuard.plan, fresh.tasks);
      if (fresh.userProfile?.id !== userId || !("target" in resolved) || !sameCompletionTarget(namedGuard.target, resolved.target)) {
        return { text: "The proposed entry changed before completion. No change was made." };
      }
    }
    const result = await fenced(userId, epoch, () => ports.completeTask(userId, { taskId: task.id, durationMet, expectedVersion: task.version }));
    return { text: describeLocalMutation(result, `Logged one completion for “${task.title}”.`, reviewSync), taskId: task.id };
  }

  /** Answer a referential title query only from IDs returned in the prior task result. */
  async function executeTitleFollowUp(userId: string, epoch: number, taskIds: string[]): Promise<Reply> {
    const snapshot = await fenced(userId, epoch, () => ports.readSnapshot(userId));
    if (ports.activeAccount() !== userId || snapshot.userProfile?.id !== userId) {
      return { text: "Open your synced Karma account to check those tasks." };
    }
    const requestedIds = new Set(taskIds.filter(id => typeof id === "string").slice(0, 20));
    const tasks = snapshot.tasks.filter(isTask).filter(task => requestedIds.has(task.id));
    if (!tasks.length) return { text: "Those tasks aren’t in the current task list. Sync your tasks and ask again." };
    return { text: `Their titles are:\n${tasks.map(task => `• ${task.title}`).join("\n")}`, taskIds: tasks.map(task => task.id),
      references: referencesFor(userId, tasks) };
  }

  async function executeDeleteApproval(userId: string, epoch: number, proposal: DeleteProposal): Promise<string> {
    const snapshot = await fenced(userId, epoch, () => ports.readSnapshot(userId));
    if (ports.activeAccount() !== userId || snapshot.userProfile?.id !== userId || Date.now() >= proposal.expiresAt) {
      return "This approval expired. Ask again.";
    }
    const task = snapshot.tasks.find(row => row.id === proposal.taskId);
    if (!task || task.version !== proposal.version || task.title !== proposal.title) return "That task changed. Ask again.";
    const result = await fenced(userId, epoch, () => ports.deleteTask(userId, proposal.taskId, proposal.version));
    return describeLocalMutation(result, `Deleted “${proposal.title}”.`, reviewSync);
  }

  return {
    runLocalTaskCommand: (userId: string, command: LocalCommand, selectedId?: string, choice?: TaskChoice, references?: LocalReferences, namedGuard?: { plan: NamedAction; target: CompletionTarget; current?: () => boolean }) =>
      scopedReply(userId, epoch => executeTaskCommand(userId, epoch, command, selectedId, choice, references, namedGuard)),
    runLocalTaskTitleFollowUp: (userId: string, taskIds: string[]) => scopedReply(userId, epoch => executeTitleFollowUp(userId, epoch, taskIds)),
    approveLocalDelete: async (userId: string, proposal: DeleteProposal) => {
      const epoch = ports.accountEpoch();
      try {
        const reply = await executeDeleteApproval(userId, epoch, proposal);
        if (!matchesAccount(userId, epoch)) throw new LocalAccountChanged();
        return reply;
      }
      catch (error) { if (error instanceof LocalAccountChanged) return accountChangedReply; throw error; }
    },
  };
}
