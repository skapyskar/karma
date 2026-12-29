import type { Prisma } from "../../../prisma/generated/client";
import { expandWeeklyAvailability, validateWeeklyAvailabilityProfile } from "./weeklyAvailability";
import { memoryMode } from "./automaticMemory";
import { ASSISTANT_MEMORY_MAX_ITEMS, validateAssistantMemory } from "./memoryPolicy";
import { normalizeRoutineName, routinePreview, validateAssistantRoutine } from "./routinePolicy";
import type { AssistantCapability } from "./capabilityRegistry";
import { ASSISTANT_WORKFLOW_STATES } from "./workflowPolicy";

/** Exact-title detail read; duplicate titles return only disambiguating metadata. */
export async function readTaskDetails(client: Pick<Prisma.TransactionClient, "task">, userId: string,
  title: string, list: "all" | "daily" | "backlog" | "habits" = "all", status: "all" | "open" | "completed" = "all",
    date?: string, signal?: AbortSignal, rewardCursor?: { day: string; id: string }, rewardLimit = 20) {
  if (signal?.aborted) throw new Error("Request cancelled.");
  const exactTitle = title.normalize("NFKC").trim();
  if (!exactTitle || exactTitle.length > 200 || !["all", "daily", "backlog", "habits"].includes(list) ||
      !["all", "open", "completed"].includes(status)) throw new Error("Choose one exact task title and a valid list/status.");
    if (!Number.isSafeInteger(rewardLimit) || rewardLimit < 1 || rewardLimit > 20) {
      throw new Error("Choose between 1 and 20 reward events per page.");
    }
    let rewardWhere: Prisma.TaskRewardWhereInput | undefined;
    if (rewardCursor !== undefined) {
      const cursorDay = new Date(rewardCursor.day);
      if (!Number.isFinite(cursorDay.getTime()) || cursorDay.toISOString() !== rewardCursor.day ||
          !/^[1-9]\d{0,18}$/.test(rewardCursor.id)) {
        throw new Error("Use a valid reward cursor from the previous task-details page.");
      }
      const cursorId = BigInt(rewardCursor.id);
      if (cursorId > BigInt("9223372036854775807")) throw new Error("Use a valid reward cursor from the previous task-details page.");
      rewardWhere = { OR: [{ day: { lt: cursorDay } }, { day: cursorDay, id: { lt: cursorId } }] };
    }
  const dateMatch = date === undefined ? null : /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (date !== undefined && !dateMatch) throw new Error("Use a calendar date in YYYY-MM-DD format.");
  if (dateMatch && list === "habits") throw new Error("A weekly habit is a template; ask for its weekday schedule instead of a dated occurrence.");
  const type = list === "daily" ? "DAILY" : list === "backlog" ? "BACKLOG" : list === "habits" ? "WEEKLY" : undefined;
  let dateStart: Date | null = null, dateEnd: Date | null = null;
  if (dateMatch) {
    dateStart = new Date(`${date}T00:00:00.000Z`);
    if (!Number.isFinite(dateStart.getTime()) || dateStart.toISOString().slice(0, 10) !== date) {
      throw new Error("That calendar date is invalid.");
    }
    dateEnd = new Date(dateStart.getTime() + 86_400_000);
  }
  const dateWhere = dateStart && dateEnd ? list === "daily"
    ? { scheduledDate: { gte: dateStart, lt: dateEnd } }
    : list === "backlog" ? { plannedDate: { gte: dateStart, lt: dateEnd } }
      : { OR: [{ scheduledDate: { gte: dateStart, lt: dateEnd } }, { plannedDate: { gte: dateStart, lt: dateEnd } }] }
    : {};
  const rows = await client.task.findMany({
    where: { userId, title: { equals: exactTitle, mode: "insensitive" }, ...(type ? { type } : {}),
      ...(status === "open" ? { isCompleted: false } : status === "completed" ? { isCompleted: true } : {}), ...dateWhere },
    orderBy: [{ plannedDate: "desc" }, { id: "asc" }], take: 2,
    select: { title: true, description: true, venue: true, type: true, tier: true, category: true,
      plannedDate: true, plannedStartTime: true, plannedEndTime: true, scheduledDate: true, deadline: true,
      deadlineTime: true, repeatDays: true, allocatedDuration: true, frequency: true, completedFrequency: true,
      isCompleted: true, isSkipped: true, version: true,
        rewards: { ...(rewardWhere && { where: rewardWhere }), orderBy: [{ day: "desc" }, { id: "desc" }], take: rewardLimit + 1,
          select: { id: true, day: true, tier: true, ticks: true, xp: true, coins: true, finished: true } },
      _count: { select: { rewards: true } } },
  });
  if (signal?.aborted) throw new Error("Request cancelled.");
  if (!rows.length) return { found: false, message: "No exact saved task matched that title and filter." };
  if (rows.length > 1) return { found: false, ambiguous: true, matches: rows.map(row => ({ type: row.type,
    scheduledDate: row.scheduledDate?.toISOString() ?? null, plannedDate: row.plannedDate.toISOString(),
    deadline: row.deadline?.toISOString() ?? null, isCompleted: row.isCompleted })),
    message: "More than one saved task has that exact title. Ask the user to choose a list or date; no task details were disclosed." };
  const row = rows[0];
    const { rewards, _count, ...task } = row;
    const hasMoreRewards = rewards.length > rewardLimit;
    const rewardEvents = rewards.slice(0, rewardLimit);
    const lastReward = rewardEvents.at(-1);
  return { found: true, task: { ...task, description: task.description?.slice(0, 2000) ?? null,
    descriptionTruncated: (task.description?.length ?? 0) > 2000,
    venue: task.venue?.slice(0, 200) ?? null, venueTruncated: (task.venue?.length ?? 0) > 200,
    plannedDate: task.plannedDate.toISOString(),
    plannedStartTime: task.plannedStartTime?.toISOString() ?? null, plannedEndTime: task.plannedEndTime?.toISOString() ?? null,
    scheduledDate: task.scheduledDate?.toISOString() ?? null, deadline: task.deadline?.toISOString() ?? null,
    deadlineTime: task.deadlineTime?.toISOString() ?? null },
      rewardHistory: { events: rewardEvents.map(reward => ({ ...reward, id: String(reward.id), day: reward.day.toISOString() })),
        totalEvents: _count.rewards, hasMore: hasMoreRewards,
        ...(hasMoreRewards && lastReward && { nextCursor: { day: lastReward.day.toISOString(), id: String(lastReward.id) } }) },
      message: "Exact account-scoped saved task details and one bounded page of recorded XP/coin reward events; no data was changed." };
}

/** Minimal account-scoped projection; no routine steps, run payloads or member IDs. */
export async function readSavedRoutines(client: Pick<Prisma.TransactionClient, "assistantRoutine">,
  userId: string, limit: number, offset: number, signal?: AbortSignal) {
  if (signal?.aborted) throw new Error("Request cancelled.");
  if (!Number.isInteger(limit) || limit < 1 || limit > 20 || !Number.isInteger(offset) || offset < 0 || offset > 1000) {
    throw new Error("Invalid routine page.");
  }
  const rows = await client.assistantRoutine.findMany({
    where: { userId, deletedAt: null },
    orderBy: [{ normalizedName: "asc" }, { id: "asc" }],
    skip: offset, take: limit + 1,
    select: { name: true, enabled: true, version: true },
  });
  if (signal?.aborted) throw new Error("Request cancelled.");
  const routines = rows.slice(0, limit).map(({ name, enabled, version }) => ({ name, enabled, version }));
  const hasMore = rows.length > limit;
  return { routines, hasMore, ...(hasMore && offset + limit <= 1000 ? { nextOffset: offset + limit } : {}),
    mayBeTruncated: hasMore, message: "These are saved routine definitions, not execution receipts. Use the exact name to preview a run; only the user can authorize execution." };
}

/** Read the same stored profile as AssistantAvailabilitySettings. Never equate
 * configured study windows with actual free time (calendar commitments are separate). */
export async function readSavedAvailability(client: Pick<Prisma.TransactionClient, "assistantSettings">,
  userId: string, days: number, now: Date, signal?: AbortSignal) {
  if (signal?.aborted) throw new Error("Request cancelled.");
  if (!Number.isInteger(days) || days < 1 || days > 14 || !Number.isFinite(now.getTime())) {
    throw new Error("Choose a horizon between 1 and 14 days.");
  }
  const settings = await client.assistantSettings.findUnique({ where: { userId }, select: { availabilityProfile: true } });
  if (signal?.aborted) throw new Error("Request cancelled.");
  const raw = settings?.availabilityProfile;
  if (raw == null) return { configured: false, message: "No saved weekly availability profile. This does not mean the calendar is free." };
  const profile = validateWeeklyAvailabilityProfile(raw);
  if (!profile) throw new Error("Saved availability settings are invalid. Review them in Assistant settings.");
  const windows = expandWeeklyAvailability(profile, now, days);
  return { configured: true, timeZone: profile.timeZone, days, weeklyWindows: profile.weeklyWindows,
    windows: windows.slice(0, 60), mayBeTruncated: windows.length > 60,
    message: "Configured study windows, including date overrides in the requested horizon. These do not subtract tasks or calendar commitments; use schedule planning to check occupancy." };
}

/** Only safe status fields; never provider credentials, consent/version tokens or raw settings JSON. */
export async function readAssistantSettings(client: Pick<Prisma.TransactionClient, "assistantSettings">,
  userId: string, signal?: AbortSignal) {
  if (signal?.aborted) throw new Error("Request cancelled.");
  const row = await client.assistantSettings.findUnique({ where: { userId }, select: {
    aiChatProvider: true, onlineEnabled: true, autoPlayAssistantReplies: true,
    memoryEnabled: true, memoryAutoVersion: true, sessionSyncEnabled: true,
  } });
  if (signal?.aborted) throw new Error("Request cancelled.");
  return { aiChatProvider: row?.aiChatProvider === "sarvam" ? "sarvam" : "openrouter",
    onlineEnabled: row?.onlineEnabled ?? false, autoPlayAssistantReplies: row?.autoPlayAssistantReplies ?? false,
    memoryMode: memoryMode(row), sessionSyncEnabled: row?.sessionSyncEnabled ?? false,
    message: "Saved assistant settings, not device runtime or connection health. Protected settings remain user-controlled." };
}

/** Explicit memory inspection only, with current consent and validated bounded content. */
export async function readSavedPreferences(client: Pick<Prisma.TransactionClient, "assistantSettings" | "assistantMemory">,
  userId: string, signal?: AbortSignal) {
  if (signal?.aborted) throw new Error("Request cancelled.");
  const consent = () => client.assistantSettings.findUnique({ where: { userId }, select: { memoryEnabled: true, updatedAt: true } });
  const before = await consent();
  if (signal?.aborted) throw new Error("Request cancelled.");
  if (!before?.memoryEnabled) return { enabled: false, preferences: [], mayBeTruncated: false };
  const rows = await client.assistantMemory.findMany({ where: { userId, kind: "preference",
    OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] }, orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
    take: ASSISTANT_MEMORY_MAX_ITEMS + 1, select: { content: true, scope: true } });
  if (signal?.aborted) throw new Error("Request cancelled.");
  const after = await consent();
  if (signal?.aborted || !after?.memoryEnabled || after.updatedAt.getTime() !== before.updatedAt.getTime()) {
    throw new Error("Memory consent changed. Try again.");
  }
  const preferences = rows.slice(0, ASSISTANT_MEMORY_MAX_ITEMS).flatMap(row => {
    const item = validateAssistantMemory(row.content);
    return item.valid && ["general", "schedule", "focus", "communication"].includes(row.scope)
      ? [{ content: item.content, scope: row.scope }] : [];
  });
  return { enabled: true, preferences, mayBeTruncated: rows.length > ASSISTANT_MEMORY_MAX_ITEMS || preferences.length < rows.length };
}

/** Inspect disabled and enabled definitions without creating a run proposal. */
export async function readRoutineDetails(client: Pick<Prisma.TransactionClient, "assistantRoutine">,
  userId: string, name: string, capabilities: AssistantCapability[], signal?: AbortSignal) {
  if (signal?.aborted) throw new Error("Request cancelled.");
  const normalizedName = normalizeRoutineName(name);
  if (!normalizedName) throw new Error("Choose the exact routine name.");
  const row = await client.assistantRoutine.findFirst({ where: { userId, normalizedName, deletedAt: null },
    select: { name: true, enabled: true, version: true, stepsJson: true } });
  if (signal?.aborted) throw new Error("Request cancelled.");
  if (!row) throw new Error("No exact saved routine matched.");
  const checked = validateAssistantRoutine({ name: row.name, steps: row.stepsJson }, capabilities);
  return { name: row.name, enabled: row.enabled, version: row.version, definitionValid: checked.valid,
    ...(checked.valid ? { steps: routinePreview(checked.definition.steps, capabilities) } : {}),
    message: "Read-only saved definition. It was not run or changed." };
}

/** Recent run evidence, not unbounded tool outputs, private payloads or executable tickets. */
export async function readRoutineHistory(client: Pick<Prisma.TransactionClient, "assistantRoutineRun">,
  userId: string, name: string | undefined, limit: number, signal?: AbortSignal) {
  if (signal?.aborted) throw new Error("Request cancelled.");
  if (!Number.isInteger(limit) || limit < 1 || limit > 20) throw new Error("Invalid history limit.");
  const normalizedName = name === undefined ? null : normalizeRoutineName(name);
  if (name !== undefined && !normalizedName) throw new Error("Choose a valid routine name.");
  const rows = await client.assistantRoutineRun.findMany({ where: { userId,
    ...(normalizedName ? { routineName: { equals: name!.trim().replace(/\s+/g, " "), mode: "insensitive" as const } } : {}) },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: limit + 1,
    select: { routineName: true, routineVersion: true, status: true, createdAt: true, completedAt: true } });
  if (signal?.aborted) throw new Error("Request cancelled.");
  return { runs: rows.slice(0, limit).map(row => ({ name: row.routineName, version: row.routineVersion,
    status: row.status, createdAt: row.createdAt.toISOString(), completedAt: row.completedAt?.toISOString() ?? null })),
    mayBeTruncated: rows.length > limit, message: "Recorded run status, including failures or incomplete runs; no run was started." };
}

const SAFE_WORKFLOW_STATES = new Set<string>(ASSISTANT_WORKFLOW_STATES);

/** Account-scoped durable workflow status. Deliberately excludes prompts, inputs,
 * operation arguments, raw results, error details and event payloads. */
export async function readAssistantWorkflowStatus(client: Pick<Prisma.TransactionClient, "assistantWorkflow">,
  userId: string, limit = 5, requestId?: string, signal?: AbortSignal) {
  if (signal?.aborted) throw new Error("Request cancelled.");
  if (!Number.isInteger(limit) || limit < 1 || limit > 10 || requestId !== undefined &&
      !/^[a-zA-Z0-9_-]{8,100}$/.test(requestId)) throw new Error("Choose a valid workflow request and limit.");
  const rows = await client.assistantWorkflow.findMany({ where: { userId, ...(requestId ? { requestId } : {}) },
    orderBy: [{ updatedAt: "desc" }, { id: "desc" }], take: limit + 1,
    select: { id: true, requestId: true, status: true, createdAt: true, updatedAt: true,
      steps: { orderBy: { ordinal: "asc" }, take: 8, select: { capabilityId: true, state: true } } } });
  if (signal?.aborted) throw new Error("Request cancelled.");
  const workflows = rows.slice(0, limit).map(row => ({ workflowId: row.id, requestId: row.requestId,
    status: SAFE_WORKFLOW_STATES.has(row.status) ? row.status : "UNKNOWN",
    createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString(),
    steps: row.steps.map(step => ({
      capabilityId: /^[a-z0-9._-]{1,100}$/i.test(step.capabilityId) ? step.capabilityId : "unknown",
      state: /^[A-Z_]{2,40}$/.test(step.state) ? step.state : "UNKNOWN",
    })) }));
  return { workflows, mayBeTruncated: rows.length > limit,
    message: "Recorded workflow status only. Step inputs and results are hidden; waiting or uncertain device outcomes are not evidence of completion. Nothing was resumed or cancelled." };
}

/** Account-owned saved rule definitions, not notification-delivery evidence. */
export async function readProactiveRules(client: Pick<Prisma.TransactionClient, "assistantRule">, userId: string, signal?: AbortSignal) {
  if (signal?.aborted) throw new Error("Request cancelled.");
  const rows = await client.assistantRule.findMany({ where: { userId, deletedAt: null },
    orderBy: [{ name: "asc" }, { id: "asc" }], take: 21,
    select: { name: true, enabled: true, triggerType: true, actionType: true, timeZone: true, triggerTime: true,
      weekdays: true, quietHoursStart: true, quietHoursEnd: true, maxPerDay: true, expiresAt: true, version: true } });
  if (signal?.aborted) throw new Error("Request cancelled.");
  return { rules: rows.slice(0, 20).map(row => ({ name: row.name, enabled: row.enabled,
    triggerType: row.triggerType, actionType: row.actionType, timeZone: row.timeZone, triggerTime: row.triggerTime,
    weekdays: row.weekdays ? row.weekdays.split(",").map(Number) : [], quietHoursStart: row.quietHoursStart,
    quietHoursEnd: row.quietHoursEnd, maxPerDay: row.maxPerDay, expiresAt: row.expiresAt?.toISOString() ?? null,
    version: row.version })), mayBeTruncated: rows.length > 20,
    message: "Saved rule definitions only. Enabled status does not prove device scheduling or notification delivery." };
}
