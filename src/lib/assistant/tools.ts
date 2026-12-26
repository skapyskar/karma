import { deadlineFor, expandWeeklyOccupancy, planAcrossWindows, validateScheduleSlots,
  type Candidate, type ScheduleSlot, type TimeWindow } from "./schedule";
export { validateScheduleSlots } from "./schedule";
export type { ScheduleSlot } from "./schedule";
import { proposeChanges, proposeTimetable, replayAssistantOperation } from "./approval";
import { Prisma } from "../../../prisma/generated/client";
import { prisma } from "@/lib/db";
import { createReminderForUser, findActiveRemindersForUser } from "./reminderService";
import { validOffsetDateTime } from "./reminderPolicy";
import { dayLogKey } from "@/lib/dates";
import { getMembership, famDailyTotals, famMemberContribution, famHabitDistribution } from "@/lib/fam";
import { levelProgress, rankForLevel } from "@/lib/gamification";
import {
  completeTaskForUser,
  createTaskForUser,
  setHabitOccurrenceSkippedForUser,
  withTaskTransaction,
  type CreateTaskInput,
  type UpdateTaskInput,
} from "@/lib/services/taskService";
import type { AssistantContextDomain } from "./contextPolicy";
import { capabilityAvailableInContext, normalizeCapabilityArguments, registerAssistantCapabilities, validateCapabilityInput, validateTaskScheduleArguments } from "./capabilityRegistry";
import { assistantOperationFingerprint } from "./operationReceipt";
import { expandWeeklyAvailability, type WeeklyAvailabilityProfile } from "./weeklyAvailability";
import { buildTaskSearchQuery, localCalendarDateStart, taskSearchCalendarWindow, type TaskSearchFilters } from "./taskSearch";
import { normalizeRoutineName, routineCapabilities, routinePreview, validateAssistantRoutine } from "./routinePolicy";
import { normalizeUsername, validateUsername } from "../username";
import { bulkMoveSelection, nextLocalDateStart, shiftTimedTaskToDate } from "./bulkTaskMove";
import { jsonObject } from "./providerReply";

export interface SceneContext {
  screen: "overview" | "habits" | "dump" | "fam" | "focus" | string;
  selectedTaskId?: string | null;
  selectedFamId?: string | null;
  activeDate?: string | null;
  pendingSyncCount?: number;
  availability?: TimeWindow;
  availabilityWindows?: TimeWindow[];
  availabilityProfile?: WeeklyAvailabilityProfile;
  timeZone?: string;
  contextDomains?: AssistantContextDomain[];
}

export interface ToolSchema {
  name: string;
  description: string;
  parameters: {
    type: "object";
    properties: Record<string, unknown>;
    required?: string[];
  };
}

export const ASSISTANT_TOOLS: ToolSchema[] = [
  {
    name: "preview_routine_run",
    description: "Find an exact saved Skar routine and return its current version and step preview. This is read-only. Never run it yourself; show the preview and wait for the user to confirm with the on-screen Run routine button.",
    parameters: { type: "object", required: ["name"], properties: { name: { type: "string", minLength: 2, maxLength: 50 } } },
  },
  {
    name: "draft_routine",
    description: "Draft a reusable, bounded Skar routine for the user to review and save. This only returns a proposal; it never saves or runs it. Use context/productivity reads, task creation and priority resolution, on-device Focus start/control/status, music playback/navigation/volume/seek/shuffle/repeat/status, supported ambience controls/status, and a focus-end break cue. Device actions execute only after run confirmation and return a device receipt.",
    parameters: { type: "object", required: ["name", "steps"], properties: {
      name: { type: "string", minLength: 2, maxLength: 50 },
      steps: { type: "array", minItems: 1, maxItems: 8, items: {
        type: "object", additionalProperties: false, required: ["capabilityId", "input"], properties: {
          capabilityId: { type: "string", enum: ["context.application.read", "productivity.history.read", "tasks.create", "tasks.priority.resolve", "focus.start", "audio.music.control", "focus.break-reminder"] },
          input: { type: "object", properties: {
            days: { type: "integer", minimum: 1, maximum: 30 },
            title: { type: "string", maxLength: 120 }, venue: { type: "string", maxLength: 120 },
            type: { type: "string", enum: ["DAILY", "WEEKLY", "BACKLOG"] },
            tier: { type: "string", enum: ["S", "A", "B", "C"] },
            category: { type: "string", enum: ["DEV", "ACADEMICS", "HEALTH", "LIFE"] },
            allocatedDuration: { type: "number", minimum: 1, maximum: 1440 },
            frequency: { type: "integer", minimum: 1, maximum: 50 },
            scheduledDate: { type: "string", maxLength: 40 }, deadline: { type: "string", maxLength: 40 },
            repeatDays: { type: "string", maxLength: 13 },
            minutes: { type: "integer", minimum: 1, maximum: 180 }, taskSelection: { type: "string", enum: ["none", "highest_priority"] },
            channel: { type: "string", enum: ["focus", "music", "ambience"] },
            action: { type: "string", enum: ["status", "search", "select", "pause", "resume", "stop", "adjust", "play", "next", "previous", "volume", "volumeAdjust", "seek", "shuffle", "repeat", "ambience_on", "ambience_off"] },
            query: { type: "string", minLength: 1, maxLength: 80 }, trackName: { type: "string", minLength: 1, maxLength: 120 },
            seconds: { type: "integer", minimum: -10800, maximum: 10800 }, value: { type: "integer", minimum: -100, maximum: 86400 },
            enabled: { type: "boolean" }, mode: { type: "string", enum: ["off", "one", "all"] },
            key: { type: "string", enum: ["rain", "fire", "wind", "ocean"] },
          } },
        },
      } },
    } },
  },
  {
    name: "preview_vellore_timetable",
    description: "Preview importing parsed VTOP Vellore course sessions using deterministic slot calculations. Preserve venues and class weekdays.",
    parameters: { type: "object", required: ["destination", "tier"], properties: {
      destination: { type: "string", enum: ["DAILY", "WEEKLY", "BACKLOG"] },
      tier: { type: "string", enum: ["S", "A", "B", "C"] },
      courseCodes: { type: "array", maxItems: 100, items: { type: "string", maxLength: 30 } },
      priorities: { type: "array", maxItems: 100, items: { type: "object", required: ["code", "tier"], properties: {
        code: { type: "string", maxLength: 30 }, tier: { type: "string", enum: ["S", "A", "B", "C"] },
      } } },
    } },
  },
  {
    name: "preview_timetable",
    description: "Preview adding a timetable. Use one entry per period and preserve its venue. DAILY goes to a dated task, WEEKLY repeats on that weekday, BACKLOG goes to Dump.",
    parameters: { type: "object", required: ["items"], properties: { items: { type: "array", items: {
      type: "object", required: ["title", "destination", "tier", "start", "end"], properties: {
        title: { type: "string" }, venue: { type: "string" },
        destination: { type: "string", enum: ["DAILY", "WEEKLY", "BACKLOG"] },
        tier: { type: "string", enum: ["S", "A", "B", "C"] },
        start: { type: "string", description: "ISO timestamp with UTC offset, using the timetable's local date and time." },
        end: { type: "string", description: "ISO timestamp with UTC offset on the same local date." },
      },
    } } } },
  },
  {
    name: "get_scene",
    description: "Get current user stats, tasks, habits, and active screen context.",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "search_tasks",
    description: "Search the signed-in user's tasks. Filter by today, tomorrow, habits, backlog, overdue, or all; optionally search title, notes, and venue, filter by status, priority tier, or category, and sort the matches. Use this for explicit list/search/filter/sort requests. Today and tomorrow include due recurring habits without duplicating materialized occurrences. A virtualHabitOccurrence is a read-only projection of the underlying WEEKLY template, not a materialized daily task ID. Do not use that template ID to imply completion or edit of a future occurrence. Returns at most 20 matching tasks; when hasMore is true, request the next page with offset equal to nextOffset (maximum offset 1000).",
    parameters: { type: "object", properties: {
      query: { type: "string", maxLength: 120, description: "Words to match in task title, notes, or venue." },
      list: { type: "string", enum: ["today", "tomorrow", "habits", "backlog", "overdue", "all"] },
      status: { type: "string", enum: ["open", "completed", "all"] },
      tier: { type: "string", enum: ["S", "A", "B", "C"] },
      category: { type: "string", enum: ["DEV", "ACADEMICS", "HEALTH", "LIFE"] },
      sortBy: { type: "string", enum: ["priority", "deadline", "schedule", "title", "newest"] },
      limit: { type: "integer", minimum: 1, maximum: 20 },
      offset: { type: "integer", minimum: 0, maximum: 1000 },
    } },
  },
  {
    name: "get_productivity",
    description: "Read XP, completed tasks, and streak history for the last 1 to 30 days.",
    parameters: { type: "object", properties: { days: { type: "integer", minimum: 1, maximum: 30 } }, required: ["days"] },
  },
  {
    name: "list_reminders",
    description: "Read the signed-in user's active reminder records and recorded device scheduling/action states. A scheduled record or receipt does not prove that Android displayed or delivered a notification. This is read-only.",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "create_reminder",
    description: "Save an explicitly timed reminder for the signed-in account. scheduledAt must be an ISO date-time with an explicit UTC offset. Use the selected account timezone when known; repeatDays is a sorted Sunday-zero list such as 1,3,5. The server saves the reminder for device reconciliation; this does not prove that Android or another OS scheduled or displayed it. Cancellation remains tied to a recorded device schedule and its device-local handler.",
    parameters: { type: "object", required: ["title", "scheduledAt"], properties: {
      title: { type: "string", minLength: 1, maxLength: 200 },
      scheduledAt: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}T.*(?:Z|[+-]\\d{2}:\\d{2})$" },
      timeZone: { type: "string", maxLength: 100, description: "IANA account timezone; defaults to the current account/device timezone supplied by the app." },
      taskId: { type: "string", maxLength: 100 },
      repeatDays: { type: "string", pattern: "^[0-6](?:,[0-6]){0,6}$" },
    } },
  },
  {
    name: "create_task",
    description: "Create a new task in Dump (BACKLOG), Today's Ops (DAILY), or Habits (WEEKLY).",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", minLength: 1, maxLength: 200, description: "Task title" },
        description: { type: "string", minLength: 0, maxLength: 2000, description: "Optional task notes" },
        venue: { type: "string", minLength: 0, maxLength: 200, description: "Optional location or venue; use an empty string to clear" },
        type: { type: "string", enum: ["DAILY", "BACKLOG", "WEEKLY"], description: "Use WEEKLY (with repeatDays) for habits or any recurrence, including every day. DAILY is a one-off scheduled occurrence." },
        tier: { type: "string", enum: ["S", "A", "B", "C"] },
        category: { type: "string", enum: ["DEV", "ACADEMICS", "HEALTH", "LIFE"] },
        allocatedDuration: { type: "integer", minimum: 1, maximum: 1440, description: "Duration in minutes" },
        frequency: { type: "integer", minimum: 1, maximum: 50, description: "Required repetitions, between 1 and 50" },
        plannedStartTime: { type: "string", minLength: 0, maxLength: 40, description: "ISO timestamp with explicit timezone offset; supply with plannedEndTime" },
        plannedEndTime: { type: "string", minLength: 0, maxLength: 40, description: "ISO timestamp with explicit timezone offset; supply with plannedStartTime" },
        scheduledDate: { type: "string", minLength: 0, maxLength: 40, description: "ISO date or date-time for a daily task. Defaults to today." },
        plannedDate: { type: "string", minLength: 0, maxLength: 40, description: "Planned date; use an empty string to clear" },
        deadline: { type: "string", minLength: 0, maxLength: 40, description: "ISO date or date-time; use an empty string to clear" },
        deadlineTime: { type: "string", minLength: 0, maxLength: 40, description: "ISO time deadline; use an empty string to clear" },
        repeatDays: { type: "string", minLength: 0, maxLength: 13, pattern: "^(?:[0-6](?:,[0-6]){0,6})?$", description: "Required for weekly habits. Unique comma-separated weekdays numbered 0 (Sunday) through 6; use an empty string to clear." },
      },
      required: ["title"],
    },
  },
  {
    name: "update_task",
    description: "Propose edits to task details, category, venue, priority, duration, deadline, repeat days or schedule. Timed start and end must be changed or cleared together; the user reviews and approves changes.",
    parameters: {
      type: "object",
      properties: {
        taskId: { anyOf: [
          { type: "string", minLength: 1, maxLength: 100 },
          { type: "object", required: ["$result"], properties: { $result: { type: "object", required: ["stepId", "path"],
            properties: { stepId: { type: "string", minLength: 1, maxLength: 64 }, path: { type: "string", minLength: 1, maxLength: 120 } }, additionalProperties: false } }, additionalProperties: false },
        ] },
        title: { type: "string", minLength: 1, maxLength: 200 },
        description: { type: "string", minLength: 0, maxLength: 2000, description: "Task notes; use an empty string to clear" },
        venue: { type: "string", minLength: 0, maxLength: 200, description: "Location or venue; use an empty string to clear" },
        type: { type: "string", enum: ["DAILY", "BACKLOG", "WEEKLY"], description: "Use WEEKLY (with repeatDays) for habits or any recurrence, including every day. DAILY is a one-off scheduled occurrence." },
        tier: { type: "string", enum: ["S", "A", "B", "C"] },
        category: { type: "string", enum: ["DEV", "ACADEMICS", "HEALTH", "LIFE"] },
        plannedDate: { type: "string", minLength: 0, maxLength: 40, description: "Planned date; use an empty string to clear" },
        scheduledDate: { type: "string", minLength: 0, maxLength: 40, description: "ISO date string; use an empty string to unschedule" },
        plannedStartTime: { type: "string", minLength: 0, maxLength: 40, description: "ISO timestamp with timezone offset; must be supplied together with plannedEndTime, or both cleared" },
        plannedEndTime: { type: "string", minLength: 0, maxLength: 40, description: "ISO timestamp with timezone offset; must be supplied together with plannedStartTime, or both cleared" },
        deadline: { type: "string", minLength: 0, maxLength: 40, description: "ISO date or date-time; use an empty string to clear" },
        deadlineTime: { type: "string", minLength: 0, maxLength: 40, description: "ISO time deadline; use an empty string to clear" },
        frequency: { type: "integer", minimum: 1, maximum: 50, description: "Required repetitions, between 1 and 50" },
        repeatDays: { type: "string", minLength: 0, maxLength: 13, pattern: "^(?:[0-6](?:,[0-6]){0,6})?$", description: "Unique comma-separated weekdays numbered 0 (Sunday) through 6; use an empty string to clear" },
        allocatedDuration: { type: "integer", minimum: 0, maximum: 1440, description: "Duration in minutes; 0 clears the limit" },
      },
      required: ["taskId"],
    },
  },
  {
    name: "preview_bulk_move",
    description: "Preview one atomic batch that moves all open DAILY tasks to tomorrow. Use only for a broad request to move unfinished assignments/tasks, and include every explicit title exclusion plus excludeDueToday=true when the user says to leave anything due today/tonight. Habits and backlog items are never included. Server code selects the exact eligible tasks; this tool only creates a single reviewable approval and does not mutate tasks.",
    parameters: { type: "object", required: ["excludeTitleTerms", "excludeDueToday"], properties: {
      excludeTitleTerms: { type: "array", minItems: 1, maxItems: 10, items: { type: "string", minLength: 1, maxLength: 80 } },
      excludeDueToday: { type: "boolean" },
    } },
  },
  {
    name: "delete_task",
    description: "Request user approval to delete a task.",
    parameters: {
      type: "object",
      properties: {
        taskId: { type: "string" },
      },
      required: ["taskId"],
    },
  },
  {
    name: "complete_task",
    description: "Mark a task completed and award XP/coins.",
    parameters: {
      type: "object",
      properties: {
        taskId: { type: "string", minLength: 1, maxLength: 100 },
        durationMet: { type: "boolean" },
        count: { type: "integer", minimum: 1, maximum: 50 },
      },
      required: ["taskId"],
    },
  },
  {
    name: "uncomplete_task",
    description: "Undo task completion.",
    parameters: {
      type: "object",
      properties: {
        taskId: { type: "string", minLength: 1, maxLength: 100 },
        count: { type: "integer", minimum: 1, maximum: 50 },
      },
      required: ["taskId"],
    },
  },
  {
    name: "set_habit_occurrence",
    description: "Skip or restore exactly one occurrence of a WEEKLY habit. Search for the exact habit first and use its current taskId and version. scheduledDate must be the explicit YYYY-MM-DD occurrence date. skipped=true skips only that date; skipped=false restores that date. Never change the recurring habit template.",
    parameters: { type: "object", required: ["taskId", "expectedVersion", "scheduledDate", "skipped"], properties: {
      taskId: { type: "string", minLength: 1, maxLength: 100 },
      expectedVersion: { type: "integer", minimum: 1 },
      scheduledDate: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" },
      skipped: { type: "boolean" },
    } },
  },
  {
    name: "plan_schedule",
    description: "Preview a deterministic, non-overlapping schedule plan for remaining incomplete tasks across the requested number of upcoming days (1 to 14). Uses daily availability windows and existing daily and recurring commitments. A preferred time of day is a soft preference: it is used when a task fits there, and otherwise the planner falls back to any hard-available slot before the deadline. Does not change tasks.",
    parameters: { type: "object", properties: {
      days: { type: "integer", minimum: 1, maximum: 14, description: "Number of upcoming days to plan; defaults to 1." },
      preferredTimeOfDay: { type: "string", enum: ["morning", "afternoon", "evening"], description: "Optional user-stated or clearly saved time-of-day preference. Never infer this preference." },
    } },
  },
  {
    name: "apply_schedule_plan",
    description: "Apply a previously previewed schedule plan.",
    parameters: {
      type: "object",
      properties: {
        items: {
          type: "array", maxItems: 30,
          items: {
            type: "object",
            properties: {
              taskId: { type: "string" },
              start: { type: "string" },
              end: { type: "string" },
            },
            required: ["taskId", "start", "end"],
          },
        },
      },
      required: ["items"],
    },
  },
  {
    name: "get_fam_info",
    description: "Get user's Fam memberships, roles, and XP.",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "get_fam_analytics",
    description: "Read the existing 7-day and 30-day momentum, member XP contributions, and completed-task category breakdown for one of the user's Fams. Supply its exact name unless the current screen already identifies the selected Fam. This is read-only.",
    parameters: { type: "object", properties: {
      famName: { type: "string", minLength: 1, maxLength: 80 },
    } },
  },
  {
    name: "propose_fam_invite",
    description: "Prepare an invite proposal for a specific existing Fam and exact Karma username. This never sends an invite; show the Fam and username and wait for the user to confirm with the button.",
    parameters: { type: "object", required: ["famId", "username"], properties: {
      famId: { type: "string", minLength: 1, maxLength: 100 },
      username: { type: "string", minLength: 3, maxLength: 20, pattern: "^[A-Za-z][A-Za-z0-9_]{2,19}$" },
    } },
  },
  {
    name: "propose_fam_goal",
    description: "Prepare a shared goal proposal for a specific Fam. This never creates the proposal; show the Fam, description and target, and wait for the user's explicit confirmation button.",
    parameters: { type: "object", required: ["famId", "description", "targetValue"], properties: {
      famId: { type: "string", minLength: 1, maxLength: 100 },
      description: { type: "string", minLength: 1, maxLength: 160 },
      targetValue: { type: "integer", minimum: 1, maximum: 1000000000 },
    } },
  },
  {
    name: "propose_fam_goal_vote",
    description: "Prepare an explicit approve or oppose vote on a specific proposed Fam goal. Show the exact Fam, goal, and vote, then wait for the user's confirmation button.",
    parameters: { type: "object", required: ["goalId", "approve"], properties: {
      goalId: { type: "string", minLength: 1, maxLength: 100 },
      approve: { type: "boolean" },
    } },
  },
  {
    name: "propose_fam_goal_contribution",
    description: "Prepare a contribution to an exact active Fam goal. Use get_fam_info to identify its current progress, cap the amount at the remaining target, and wait for the user to confirm the exact amount. Never contribute directly.",
    parameters: { type: "object", required: ["goalId", "amount"], properties: {
      goalId: { type: "string", minLength: 1, maxLength: 100 },
      amount: { type: "integer", minimum: 1, maximum: 1000000000 },
    } },
  },
  {
    name: "propose_fam_challenge",
    description: "Prepare a challenge proposal between two existing Fam members using an exact Fam and opponent ID, a short metric, and an integer target. This never sends the challenge; wait for user confirmation.",
    parameters: { type: "object", required: ["famId", "opponentId", "metric", "target"], properties: {
      famId: { type: "string", minLength: 1, maxLength: 100 },
      opponentId: { type: "string", minLength: 1, maxLength: 100 },
      metric: { type: "string", minLength: 1, maxLength: 60 },
      target: { type: "integer", minimum: 1, maximum: 1000000000 },
    } },
  },
  {
    name: "propose_fam_challenge_response",
    description: "Prepare to accept or decline an exact pending challenge addressed to the signed-in user. Use get_fam_info to obtain an incoming challenge ID, show its Fam, challenger, metric, target and chosen response, then wait for explicit confirmation.",
    parameters: { type: "object", required: ["challengeId", "action"], properties: {
      challengeId: { type: "string", minLength: 1, maxLength: 100 },
      action: { type: "string", enum: ["accept", "decline"] },
    } },
  },
  {
    name: "propose_fam_challenge_contribution",
    description: "Prepare a contribution to an exact active Fam challenge the signed-in user participates in. Use get_fam_info to identify the current user's side and progress, cap the amount at the remaining target, and wait for the user to confirm. State that completing the target can resolve the challenge and award the configured reward.",
    parameters: { type: "object", required: ["challengeId", "amount"], properties: {
      challengeId: { type: "string", minLength: 1, maxLength: 100 },
      amount: { type: "integer", minimum: 1, maximum: 1000000000 },
    } },
  },
  {
    name: "undo_last_action",
    description: "Preview undoing the most recent reversible assistant action. When the user explicitly asks to undo their latest timetable import, pass target timetable_import so other actions cannot be selected.",
    parameters: { type: "object", properties: { target: { type: "string", enum: ["timetable_import"] } } },
  },
];

export const ASSISTANT_CAPABILITIES = registerAssistantCapabilities(ASSISTANT_TOOLS);

async function executeLoggedMutation<T>(
  userId: string,
  toolName: string,
  args: Record<string, unknown>,
  operation: (tx: Prisma.TransactionClient) => Promise<{ result: T; undoJson: Record<string, unknown> | null }>,
  operationId?: string,
  requestId?: string,
  workflowId?: string,
) {
  return withTaskTransaction(userId, async tx => {
    const fingerprint = assistantOperationFingerprint(toolName, args);
    if (operationId) {
      const existing = await tx.assistantActionLog.findUnique({ where: { userId_operationId: { userId, operationId } } });
      if (existing) {
        if (existing.toolName !== toolName || existing.operationFingerprint !== fingerprint) {
          throw new Error("Assistant operation ID was reused with different arguments");
        }
        return { result: existing.resultJson as T, undoJson: existing.undoJson as Record<string, unknown> | null, logId: existing.id };
      }
    }
    if (workflowId) {
      const locked = await tx.assistantWorkflow.updateMany({ where: { id: workflowId, userId, status: "EXECUTING" },
        data: { updatedAt: new Date() } });
      if (!locked.count) {
        const workflow = await tx.assistantWorkflow.findFirst({ where: { id: workflowId, userId }, select: { status: true } });
        if (workflow?.status === "CANCEL_REQUESTED" || workflow?.status === "CANCELLED") {
          return { cancelled: true as const, result: { error: "Request cancelled before the change was committed." } };
        }
        throw new Error("Assistant workflow is no longer executable");
      }
    }
    const outcome = await operation(tx);
    const log = await tx.assistantActionLog.create({ data: {
      userId,
      requestId,
      workflowId,
      operationId,
      operationFingerprint: operationId ? fingerprint : undefined,
      toolName,
      argsJson: JSON.parse(JSON.stringify(args)),
      resultJson: JSON.parse(JSON.stringify(outcome.result ?? {})),
      undoJson: outcome.undoJson === null ? Prisma.DbNull : JSON.parse(JSON.stringify(outcome.undoJson)),
    } });
    return { ...outcome, logId: log.id };
  });
}

export async function executeAssistantTool(
  userId: string,
  toolName: string,
  args: Record<string, unknown>,
  scene: SceneContext,
  signal?: AbortSignal,
  operationId?: string,
  requestId?: string,
  workflowId?: string,
): Promise<{ ok: boolean; result: unknown; logId?: string }> {
  if (signal?.aborted) return { ok: false, result: { error: "Request cancelled before the action began" } };
  args = normalizeCapabilityArguments(toolName, args);
  let result: unknown = null;
  let logId: string | undefined;

  const capability = ASSISTANT_CAPABILITIES.find(item => item.tool.name === toolName);
  if (!capabilityAvailableInContext(capability, scene.contextDomains)) {
    return { ok: false, result: { error: "That action is outside the data context selected for this request." } };
  }
  const validation = validateCapabilityInput(capability, args);
  if (!validation.valid) return { ok: false, result: { error: validation.error } };
  const taskInputError = validateTaskScheduleArguments(toolName, args);
  if (taskInputError) return { ok: false, result: { error: taskInputError } };
  if (operationId && ["create_task", "complete_task", "update_task", "preview_bulk_move", "delete_task", "uncomplete_task",
    "preview_timetable", "apply_schedule_plan", "undo_last_action"].includes(toolName)) {
    const replay = await replayAssistantOperation(userId, toolName, args, operationId);
    if (replay) return replay;
  }
  switch (toolName) {
    case "preview_routine_run": {
      if (!scene.contextDomains?.includes("routines")) return { ok: false, result: { error: "Routine lookup is unavailable for this request context." } };
      const normalizedName = normalizeRoutineName(args.name);
      if (!normalizedName) return { ok: false, result: { error: "Enter the saved routine name." } };
      const routine = await prisma.assistantRoutine.findFirst({ where: { userId, deletedAt: null, normalizedName },
        select: { id: true, name: true, version: true, enabled: true, stepsJson: true } });
      if (!routine) {
        const candidates = await prisma.assistantRoutine.findMany({ where: { userId, deletedAt: null, normalizedName: { contains: normalizedName } },
          orderBy: [{ updatedAt: "desc" }, { id: "asc" }], take: 6,
          select: { name: true, enabled: true } });
        return { ok: true, result: { routineCandidates: candidates.slice(0, 5),
          ...(candidates.length > 5 ? { moreCandidates: true } : {}), message: "No exact saved routine name matched; ask the user to choose a saved routine." } };
      }
      if (!routine.enabled) return { ok: true, result: { disabledRoutine: { name: routine.name }, message: "This routine is disabled. Ask the user to enable it in Skar routine settings." } };
      const routineCapabilitySet = routineCapabilities(ASSISTANT_CAPABILITIES);
      const validated = validateAssistantRoutine({ name: routine.name, steps: routine.stepsJson }, routineCapabilitySet);
      if (!validated.valid) return { ok: false, result: { error: "The saved routine is no longer valid. Review it in routine settings before running it." } };
      result = { routineRunProposal: { id: routine.id, name: routine.name, version: routine.version,
        preview: routinePreview(validated.definition.steps, routineCapabilitySet) } };
      break;
    }
    case "preview_timetable":
      return { ok: true, result: await proposeTimetable(userId, args.items,
        { operationId, requestId, workflowId, toolName, arguments: args, timeZone: scene.timeZone }) };
    case "get_scene": {
      const domains = new Set(scene.contextDomains ?? []);
      const today = localCalendarDateStart(new Date(scene.activeDate ?? Date.now()), scene.timeZone ?? "UTC");
      const around = new Date(scene.activeDate ?? today);
      const windowStart = Number.isFinite(+around) ? new Date(+around - 86_400_000) : today;
      const windowEnd = new Date(+windowStart + 15 * 86_400_000);
      const [user, pendingTasks, selectedTask, scheduledCommitments] = await Promise.all([
        domains.has("productivity") ? prisma.user.findUnique({
          where: { id: userId },
          select: { xp: true, level: true, coins: true, streakDays: true },
        }) : Promise.resolve(null),
        domains.has("tasks") ? prisma.task.findMany({
          where: { userId, isCompleted: false, isSkipped: false },
          orderBy: [{ plannedDate: "asc" }, { id: "asc" }],
          select: { id: true, title: true, description: true, venue: true, category: true, tier: true, type: true, deadline: true,
            scheduledDate: true, plannedStartTime: true, plannedEndTime: true, deadlineTime: true, allocatedDuration: true,
            frequency: true, completedFrequency: true },
          take: 41,
        }) : Promise.resolve([]),
        domains.has("tasks") && scene.selectedTaskId ? prisma.task.findFirst({
          where: { userId, id: scene.selectedTaskId },
          select: { id: true, title: true, description: true, venue: true, category: true, type: true, tier: true, isCompleted: true, isSkipped: true,
            scheduledDate: true, plannedStartTime: true, plannedEndTime: true, deadline: true, deadlineTime: true,
            allocatedDuration: true, frequency: true, completedFrequency: true },
        }) : Promise.resolve(null),
        domains.has("schedule") ? prisma.task.findMany({
          where: { userId, isCompleted: false, isSkipped: false, OR: [
            { type: "WEEKLY", plannedStartTime: { not: null }, plannedEndTime: { not: null } },
            { type: "DAILY", plannedStartTime: { lt: windowEnd }, plannedEndTime: { gt: windowStart } },
          ] },
          select: { title: true, description: true, venue: true, type: true, repeatDays: true, plannedStartTime: true, plannedEndTime: true },
          orderBy: { plannedStartTime: "asc" }, take: 121,
        }) : Promise.resolve([]),
      ]);
      const progress = levelProgress(user?.xp ?? 0);
      const rank = rankForLevel(progress.level);
      result = {
        screen: scene.screen,
        activeDate: scene.activeDate ?? today.toISOString(),
        today: today.toISOString(),
        timeZone: scene.timeZone,
        ...(domains.has("tasks") && { selectedTask, pendingTasks: pendingTasks.slice(0, 40),
          pendingTasksMayBeTruncated: pendingTasks.length > 40 }),
        ...(domains.has("schedule") && { scheduledCommitments: scheduledCommitments.slice(0, 120),
          scheduledCommitmentsMayBeTruncated: scheduledCommitments.length > 120, availability: scene.availability }),
        ...(domains.has("productivity") && { user: { ...user, rank: rank.title, levelProgress: progress } }),
        ...(domains.has("tasks") && domains.has("schedule") && { pendingSyncCount: scene.pendingSyncCount ?? 0 }),
      };
      break;
    }

    case "search_tasks": {
      if (!scene.contextDomains?.includes("tasks")) {
        return { ok: false, result: { error: "Task search is unavailable for this request context." } };
      }
      const referenceDate = scene.activeDate && Number.isFinite(Date.parse(scene.activeDate))
        ? new Date(scene.activeDate) : new Date();
      const filters = args as TaskSearchFilters;
      const timeZone = scene.timeZone ?? "UTC";
      const calendar = taskSearchCalendarWindow(filters.list, referenceDate, timeZone);
      const readMatches = async (db: Prisma.TransactionClient) => {
        // Suppression must be independent of the search filters. A completed,
        // skipped or renamed instance must not resurrect its underlying template.
        const instances = calendar && filters.status !== "completed" ? await db.task.findMany({
          where: { userId, type: "DAILY", templateId: { not: null },
            scheduledDate: { gte: calendar.start, lt: calendar.end } },
          select: { templateId: true }, distinct: ["templateId"],
        }) : [];
        const ids = instances.flatMap(row => row.templateId === null ? [] : [row.templateId]);
        const query = buildTaskSearchQuery(userId, filters, referenceDate, timeZone, ids);
        const matches = await db.task.findMany({
          where: query.where as Prisma.TaskWhereInput,
          orderBy: query.orderBy as Prisma.TaskOrderByWithRelationInput[],
          take: query.take, skip: query.skip,
          select: { id: true, title: true, description: true, venue: true, tier: true, category: true, type: true,
            templateId: true, scheduledDate: true, plannedStartTime: true, plannedEndTime: true, deadline: true,
            completedAt: true, allocatedDuration: true, repeatDays: true, frequency: true, completedFrequency: true, isCompleted: true, version: true },
        });
        return { query, matches };
      };
      // Both reads must share a snapshot so an occurrence created during search
      // cannot appear beside its virtual template in the same result.
      const { query, matches } = calendar && filters.status !== "completed"
        ? await prisma.$transaction(readMatches, { isolationLevel: "RepeatableRead" })
        : await readMatches(prisma);
      const tasks = matches.slice(0, query.take - 1).map(task => ({
        ...task,
        ...(calendar && { occurrenceDate: calendar.start.toISOString().slice(0, 10), virtualHabitOccurrence: task.type === "WEEKLY" }),
        title: task.title.slice(0, 200), titleTruncated: task.title.length > 200,
        description: task.description?.slice(0, 500) ?? null,
        descriptionTruncated: (task.description?.length ?? 0) > 500,
        venue: task.venue?.slice(0, 120) ?? null, venueTruncated: (task.venue?.length ?? 0) > 120,
      }));
      const hasMore = matches.length === query.take;
      result = { tasks, hasMore, offset: query.skip,
        ...(hasMore && { nextOffset: query.skip + query.take - 1 }),
        returned: Math.min(matches.length, query.take - 1) };
      break;
    }

    case "get_productivity": {
      const days = Number(args.days);
      if (days > 30) return { ok: false, result: { error: "Choose between 1 and 30 days" } };
      const now = new Date();
      const timeZone = scene.timeZone ?? "UTC";
      const today = localCalendarDateStart(now, timeZone);
      const firstDay = localCalendarDateStart(now, timeZone, -days + 1);
      const logs = await prisma.dayLog.findMany({
        where: { userId, date: { gte: firstDay, lte: today } },
        select: { date: true, totalXP: true, tasksDone: true, streakAtEnd: true },
        orderBy: { date: "asc" },
        take: days,
      });
      result = { days, activity: logs.map(({ date, ...log }) => ({ date: dayLogKey(date), ...log })),
        xp: logs.reduce((total, log) => total + log.totalXP, 0),
        completedTasks: logs.reduce((total, log) => total + log.tasksDone, 0) };
      break;
    }

    case "list_reminders": {
      const reminders = await findActiveRemindersForUser(userId);
      result = {
        reminders: reminders.map(reminder => ({
          title: reminder.title,
          scheduledAt: reminder.scheduledAt.toISOString(),
          timeZone: reminder.timeZone,
          status: reminder.status,
          repeatDays: reminder.repeatDays,
          deviceSchedules: reminder.deliveries.map(delivery => ({
            status: delivery.status,
            scheduledAt: delivery.scheduledAt?.toISOString() ?? null,
            lastAction: delivery.lastAction,
            lastActionAt: delivery.lastActionAt?.toISOString() ?? null,
            snoozedUntil: delivery.snoozedUntil?.toISOString() ?? null,
          })),
        })),
        mayBeTruncated: reminders.length === 100,
        deliveryDisclaimer: "These are saved reminder and device receipt states. They do not verify that the operating system displayed or delivered a notification.",
      };
      break;
    }

    case "create_reminder": {
      if (!scene.contextDomains?.includes("reminders")) return { ok: false, result: { error: "Reminder creation is unavailable for this request context." } };
      if (signal?.aborted) return { ok: false, result: { error: "Request cancelled before the reminder was saved." } };
      const scheduledAt = typeof args.scheduledAt === "string" ? args.scheduledAt : "";
      if (!validOffsetDateTime(scheduledAt)) {
        return { ok: false, result: { error: "Choose an exact reminder time with a timezone offset." } };
      }
      const timeZone = typeof args.timeZone === "string" ? args.timeZone : scene.timeZone ?? "UTC";
      const requestFingerprint = assistantOperationFingerprint(toolName, { ...args, operationId: operationId ?? requestId ?? "single-turn" });
      const clientRequestId = requestFingerprint.slice(0, 64);
      const reminderOperationId = operationId ?? clientRequestId;
      try {
        const saved = await executeLoggedMutation(userId, toolName, args, async tx => {
          const created = await createReminderForUser(userId, { ...args, scheduledAt, timeZone, clientRequestId }, tx);
          const reminder = created.reminder;
          return { result: { saved: true, reused: created.reused, title: reminder.title,
            scheduledAt: reminder.scheduledAt.toISOString(), timeZone: reminder.timeZone, repeatDays: reminder.repeatDays,
            scheduleState: reminder.status === "SCHEDULED" ? "scheduled-recorded" : "saved-pending-device-reconciliation",
            deliveryDisclaimer: "Saved reminder state does not confirm operating-system scheduling or delivery." },
          undoJson: null };
        }, reminderOperationId, requestId, workflowId);
        if ("cancelled" in saved && saved.cancelled) return { ok: false, result: saved.result };
        result = saved.result;
        logId = saved.logId;
      } catch (error) {
        return { ok: false, result: { error: error instanceof Error ? error.message : "Could not save the reminder." } };
      }
      break;
    }

    case "create_task": {
      if (typeof args.title !== "string" || !args.title.trim()) {
        return { ok: false, result: { error: "Invalid argument: title is required" } };
      }
      const input = args as unknown as CreateTaskInput;
      const type = input.type ?? "DAILY";
      if (type === "WEEKLY" && !input.repeatDays) return { ok: false, result: { error: "Choose repeat days for this habit" } };
      if (signal?.aborted) return { ok: false, result: { error: "Request cancelled before the task was created" } };
      const created = await executeLoggedMutation(userId, toolName, args, async tx => {
        const task = await createTaskForUser(userId, {
          ...input, type, ...(type === "DAILY" && !input.scheduledDate && { scheduledDate: localCalendarDateStart(new Date(scene.activeDate ?? Date.now()), scene.timeZone ?? "UTC") }),
        }, tx, scene.timeZone);
        return { result: task, undoJson: { operation: "DELETE_TASK", taskId: task.id } };
      }, operationId, requestId, workflowId);
      if ("cancelled" in created && created.cancelled) return { ok: false, result: created.result };
      logId = created.logId;
      result = created.result;
      break;
    }

    case "update_task": {
      if (typeof args.taskId !== "string" || !args.taskId) {
        return { ok: false, result: { error: "Invalid argument: taskId is required" } };
      }
      const before = await prisma.task.findFirst({ where: { id: args.taskId, userId } });
      if (!before) return { ok: false, result: { error: "Task not found" } };
      result = await proposeChanges(userId, [{ kind: "update", taskId: before.id,
        input: { ...args, timeZone: scene.timeZone } as unknown as UpdateTaskInput }], undefined, undefined,
        { operationId, requestId, workflowId, toolName, arguments: args });
      break;
    }

    case "preview_bulk_move": {
      const terms = args.excludeTitleTerms as string[];
      const timeZone = scene.timeZone ?? "UTC";
      let targetStart: Date | null;
      let targetEnd: Date | null;
      try {
        targetStart = nextLocalDateStart(new Date(), timeZone);
        targetEnd = targetStart ? nextLocalDateStart(targetStart, timeZone) : null;
      } catch {
        return { ok: false, result: { error: "The account timezone is invalid. Update timezone settings before planning this move." } };
      }
      if (!targetStart || !targetEnd) return { ok: false, result: { error: "Could not resolve tomorrow in the account timezone." } };
      const rows = await prisma.task.findMany({ where: { userId, type: "DAILY", isCompleted: false, isSkipped: false },
        orderBy: [{ scheduledDate: "asc" }, { id: "asc" }], take: 501,
        select: { id: true, title: true, tier: true, type: true, version: true, isCompleted: true, isSkipped: true,
          deadline: true, deadlineTime: true, allocatedDuration: true, scheduledDate: true, plannedStartTime: true, plannedEndTime: true } });
      if (rows.length > 500) return { ok: false, result: { error: "There are more than 500 open daily tasks. Narrow the request so Skar can preview every item safely." } };
      const selection = bulkMoveSelection({ tasks: rows, excludeTitleTerms: terms, excludeDueToday: args.excludeDueToday as boolean,
        now: new Date(), timeZone });
      if (selection.included.length > 30) return { ok: false, result: { error: "This change is limited to 30 tasks per approval. Add exclusions and preview again so every change fits one reviewable batch." } };
      if (!selection.included.length) return { ok: true, result: { message: "No open daily tasks match those move rules.",
        bulkMoveSummary: { included: [], excluded: selection.excluded, targetDate: targetStart.toISOString() } } };
      const changes = selection.included.map(task => {
        const timed = shiftTimedTaskToDate(task, targetStart!, timeZone);
        return { kind: "update" as const, taskId: task.id, input: { taskId: task.id, type: "DAILY" as const,
          scheduledDate: targetStart!.toISOString(), ...(timed ?? {}) } };
      });
      const proposal = await proposeChanges(userId, changes, undefined, {
        timeZone, windows: [{ start: targetStart.toISOString(), end: targetEnd.toISOString() }],
      }, { operationId, requestId, workflowId, toolName, arguments: args });
      result = { ...(jsonObject(proposal) ?? {}), bulkMoveSummary: {
        included: selection.included.map(task => ({ id: task.id, title: task.title })),
        excluded: selection.excluded, targetDate: targetStart.toISOString(),
      } };
      break;
    }

    case "delete_task": {
      if (typeof args.taskId !== "string" || !args.taskId) {
        return { ok: false, result: { error: "Invalid argument: taskId is required" } };
      }
      const target = await prisma.task.findFirst({ where: { id: args.taskId, userId } });
      if (!target) return { ok: false, result: { error: "Task not found" } };
      result = await proposeChanges(userId, [{ kind: "delete", taskId: target.id, timeZone: scene.timeZone }], undefined, undefined,
        { operationId, requestId, workflowId, toolName, arguments: args });
      break;
    }

    case "complete_task": {
      if (typeof args.taskId !== "string" || !args.taskId) {
        return { ok: false, result: { error: "Invalid argument: taskId is required" } };
      }
      if (signal?.aborted) return { ok: false, result: { error: "Request cancelled before task progress changed" } };
      const completed = await executeLoggedMutation(userId, toolName, args, async tx => {
        const completion = await completeTaskForUser(userId, args.taskId as string, {
          durationMet: typeof args.durationMet === "boolean" ? args.durationMet : undefined,
          count: typeof args.count === "number" ? args.count : undefined,
          timeZone: scene.timeZone,
        }, tx);
        return { result: completion, undoJson: { operation: "UNCOMPLETE_TASK", taskId: completion.task.id, count: args.count ?? 1 } };
      }, operationId, requestId, workflowId);
      if ("cancelled" in completed && completed.cancelled) return { ok: false, result: completed.result };
      logId = completed.logId;
      result = completed.result;
      break;
    }

    case "uncomplete_task": {
      if (typeof args.taskId !== "string" || !args.taskId) {
        return { ok: false, result: { error: "Invalid argument: taskId is required" } };
      }
      result = await proposeChanges(userId, [{ kind: "undo_progress", taskId: args.taskId, count: Number(args.count ?? 1) }], undefined, undefined,
        { operationId, requestId, workflowId, toolName, arguments: args });
      break;
    }

    case "set_habit_occurrence": {
      const taskId = typeof args.taskId === "string" ? args.taskId : "";
      const expectedVersion = Number(args.expectedVersion);
      const scheduledDate = typeof args.scheduledDate === "string" ? args.scheduledDate : "";
      const match = scheduledDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
      if (!taskId || !Number.isSafeInteger(expectedVersion) || expectedVersion < 1 || !match || typeof args.skipped !== "boolean") {
        return { ok: false, result: { error: "Choose an exact habit, current version, calendar date, and skip or restore action." } };
      }
      const [, year, month, day] = match;
      const occurrenceDate = new Date(Number(year), Number(month) - 1, Number(day));
      if (occurrenceDate.getFullYear() !== Number(year) || occurrenceDate.getMonth() !== Number(month) - 1 || occurrenceDate.getDate() !== Number(day)) {
        return { ok: false, result: { error: "The occurrence date is not a valid calendar date." } };
      }
      if (!scene.contextDomains?.includes("tasks")) return { ok: false, result: { error: "Habit changes are unavailable for this request context." } };
      if (signal?.aborted) return { ok: false, result: { error: "Request cancelled before the habit occurrence changed." } };
      const stableInstanceId = `local_${assistantOperationFingerprint(toolName, args).slice(0, 32)}`;
      const changed = await executeLoggedMutation(userId, toolName, args, async tx => {
        const outcome = await setHabitOccurrenceSkippedForUser(userId, taskId, args.skipped as boolean,
          stableInstanceId, expectedVersion, occurrenceDate, tx, scene.timeZone);
        return { result: { success: outcome.success, alreadyApplied: outcome.alreadyApplied,
          task: { id: outcome.task.id, title: outcome.task.title, scheduledDate: outcome.task.scheduledDate,
            isSkipped: outcome.task.isSkipped, version: outcome.task.version } }, undoJson: null };
      }, operationId, requestId, workflowId);
      if ("cancelled" in changed && changed.cancelled) return { ok: false, result: changed.result };
      logId = changed.logId;
      result = changed.result;
      break;
    }

    case "plan_schedule": {
      const days = args.days === undefined ? 1 : Number(args.days);
      if (!Number.isInteger(days) || days < 1 || days > 14) return { ok: false, result: { error: "Choose between one and fourteen days" } };
      const preferredTimeOfDay = args.preferredTimeOfDay;
      if (preferredTimeOfDay !== undefined && !["morning", "afternoon", "evening"].includes(String(preferredTimeOfDay))) {
        return { ok: false, result: { error: "Choose morning, afternoon, or evening as the optional time preference" } };
      }
      const windows = scene.availabilityProfile
        ? expandWeeklyAvailability(scene.availabilityProfile, new Date(), days)
        : scene.availabilityWindows?.slice(0, days) ?? (scene.availability ? [scene.availability] : []);
      if (!windows.length || (!scene.availabilityProfile && windows.length < days)) {
        return { ok: false, result: { error: scene.availabilityProfile
          ? "No available study windows fall in that planning range. Adjust weekly availability in Assistant settings."
          : "Select available hours for each day in the planning range" } };
      }
      const rangeStart = new Date(windows[0].start);
      const rangeEnd = new Date(windows[windows.length - 1].end);
      const [candidateTasks, busy] = await Promise.all([
        prisma.task.findMany({ where: { userId, isCompleted: false, plannedStartTime: null,
          type: { in: ["DAILY", "BACKLOG"] } }, orderBy: [{ deadline: "asc" }, { tier: "asc" }, { id: "asc" }], take: 101 }),
        prisma.task.findMany({ where: { userId, plannedStartTime: { lt: rangeEnd },
          plannedEndTime: { gt: rangeStart } }, select: { plannedStartTime: true, plannedEndTime: true } }),
      ]);
      const recurring = await prisma.task.findMany({ where: { userId, type: "WEEKLY", plannedStartTime: { not: null }, plannedEndTime: { not: null } },
        select: { plannedStartTime: true, plannedEndTime: true, repeatDays: true }, take: 121 });
      if (recurring.length > 120) return { ok: false, result: { error: "There are too many recurring commitments to validate this plan safely. Narrow the planning range or review your weekly schedule first." } };
      const occupied = [...busy.map(b => ({ start: b.plannedStartTime!.toISOString(), end: b.plannedEndTime!.toISOString() })),
        ...expandWeeklyOccupancy(recurring as Array<{ plannedStartTime: Date; plannedEndTime: Date; repeatDays: string | null }>, windows, scene.timeZone ?? "UTC")];
      const tasks = candidateTasks.slice(0, 100);
      result = { previewOnly: true, ...planAcrossWindows(tasks, occupied, windows, Date.now(), scene.timeZone ?? "UTC", preferredTimeOfDay as "morning" | "afternoon" | "evening" | undefined),
        days, timeZone: scene.timeZone ?? "UTC", additionalTasksMayExist: candidateTasks.length > tasks.length };
      break;
    }

    case "apply_schedule_plan": {
      const items = Array.isArray(args.items) ? (args.items as ScheduleSlot[]) : [];
      if (!items.length || items.length > 30 || items.some(i => !i || typeof i.taskId !== "string" || typeof i.start !== "string" || typeof i.end !== "string")) {
        return { ok: false, result: { error: "No schedule items provided" } };
      }
      const earliestStart = Math.min(...items.map(item => Date.parse(item.start)));
      const latestEnd = Math.max(...items.map(item => Date.parse(item.end)));
      const planningDays = Math.ceil((latestEnd - earliestStart) / 86_400_000) + 3;
      if (!Number.isFinite(earliestStart) || !Number.isFinite(latestEnd) || earliestStart < Date.now() ||
          planningDays > 31) return { ok: false, result: { error: "This schedule preview has expired or exceeds the supported planning horizon. Refresh it." } };
      const windows = scene.availabilityProfile
        ? expandWeeklyAvailability(scene.availabilityProfile, new Date(earliestStart), Math.max(1, planningDays))
        : scene.availabilityWindows?.length ? scene.availabilityWindows : scene.availability ? [scene.availability] : [];
      if (!windows.length || items.some(item => !windows.some(window => Date.parse(item.start) >= Date.parse(window.start) &&
          Date.parse(item.end) <= Date.parse(window.end)))) {
        return { ok: false, result: { error: "Plan exceeds selected availability" } };
      }
      const check = validateScheduleSlots(items);
      if (!check.valid) {
        return { ok: false, result: { error: check.reason } };
      }
      if (new Set(items.map(item => item.taskId)).size !== items.length) {
        return { ok: false, result: { error: "A task can only appear once in a schedule plan" } };
      }
      const plannedTasks = await prisma.task.findMany({ where: { userId, id: { in: items.map(item => item.taskId) } },
        select: { id: true, title: true, tier: true, deadline: true, deadlineTime: true, allocatedDuration: true,
          isCompleted: true, plannedStartTime: true } });
      if (plannedTasks.length !== items.length || plannedTasks.some(task => task.isCompleted || task.plannedStartTime)) {
        return { ok: false, result: { error: "One or more tasks changed since the plan preview. Refresh the plan." } };
      }
      const taskById = new Map(plannedTasks.map(task => [task.id, task]));
      const invalidSlot = items.find(item => {
        const task = taskById.get(item.taskId)!;
        const duration = (task.allocatedDuration ?? 30) * 60_000;
        const start = Date.parse(item.start);
        const end = Date.parse(item.end);
        return end - start !== duration || end > deadlineFor(task as Candidate, scene.timeZone ?? "UTC");
      });
      if (invalidSlot) return { ok: false, result: { error: "A proposed slot no longer matches its task duration or deadline. Refresh the plan." } };
      const slotStart = new Date(Math.min(...items.map(item => Date.parse(item.start))));
      const slotEnd = new Date(Math.max(...items.map(item => Date.parse(item.end))));
      const [existing, recurring] = await Promise.all([
        prisma.task.findMany({ where: { userId, plannedStartTime: { lt: slotEnd }, plannedEndTime: { gt: slotStart } },
          select: { id: true, plannedStartTime: true, plannedEndTime: true } }),
        prisma.task.findMany({ where: { userId, type: "WEEKLY", plannedStartTime: { not: null }, plannedEndTime: { not: null } },
          select: { id: true, plannedStartTime: true, plannedEndTime: true, repeatDays: true }, take: 121 }),
      ]);
      if (recurring.length > 120) return { ok: false, result: { error: "There are too many recurring commitments to revalidate this plan safely." } };
      const recurringSlots = expandWeeklyOccupancy(recurring as Array<{ plannedStartTime: Date; plannedEndTime: Date; repeatDays: string | null }>, windows, scene.timeZone ?? "UTC");
      const collision = items.find(item => existing.some(task => task.id !== item.taskId &&
        Date.parse(item.start) < task.plannedEndTime!.getTime() && Date.parse(item.end) > task.plannedStartTime!.getTime()) ||
        recurringSlots.some(slot => Date.parse(item.start) < Date.parse(slot.end) && Date.parse(item.end) > Date.parse(slot.start)));
      if (collision) return { ok: false, result: { error: "The schedule changed since the preview. Refresh the plan before approving." } };
      result = await proposeChanges(userId, items.map(item => ({ kind: "update", taskId: item.taskId,
        input: { taskId: item.taskId, type: "DAILY", scheduledDate: item.start,
          plannedStartTime: item.start, plannedEndTime: item.end } })), undefined,
        { timeZone: scene.timeZone ?? "UTC", windows }, { operationId, requestId, workflowId, toolName, arguments: args });
      break;
    }

    case "get_fam_info": {
      const memberships = await prisma.famMembership.findMany({
        where: { userId },
        select: { role: true, fam: { select: { id: true, name: true, xp: true, level: true,
          memberships: { select: { user: { select: { id: true, username: true, name: true } } }, take: 41 },
          goals: { where: { status: { in: ["PROPOSED", "ACTIVE"] } }, orderBy: { createdAt: "desc" }, take: 20,
            select: { id: true, description: true, targetValue: true, currentValue: true, status: true,
              votes: { where: { userId }, select: { approve: true }, take: 1 } } },
          challenges: { where: { opponentId: userId, status: "PENDING" }, orderBy: { createdAt: "desc" }, take: 20,
            select: { id: true, metric: true, target: true, status: true, challenger: { select: { id: true, username: true, name: true } } } },
        } } },
      });
      const activeChallenges = memberships.length ? await prisma.famChallenge.findMany({
        where: { famId: { in: memberships.map(({ fam }) => fam.id) }, status: "ACTIVE",
          OR: [{ challengerId: userId }, { opponentId: userId }] },
        orderBy: { createdAt: "desc" }, take: 40,
        select: { id: true, famId: true, metric: true, target: true, challengerId: true, challengerProgress: true,
          opponentId: true, opponentProgress: true, fam: { select: { name: true } },
          challenger: { select: { id: true, username: true, name: true } },
          opponent: { select: { id: true, username: true, name: true } } },
      }) : [];
      result = { memberships: memberships.map(({ role, fam }) => ({ ...fam, role,
        members: fam.memberships.slice(0, 40).map(({ user }) => ({ ...user, isCurrentUser: user.id === userId })),
        membersMayBeTruncated: fam.memberships.length > 40,
        memberships: undefined,
        goals: fam.goals.map(({ votes, ...goal }) => ({ ...goal, myVote: votes[0]?.approve ?? null })),
        incomingChallenges: fam.challenges.map(challenge => ({ ...challenge,
          challengerName: challenge.challenger.username ? `@${challenge.challenger.username}` : challenge.challenger.name ?? "Fam member",
          challengerId: challenge.challenger.id,
        })),
        activeChallenges: activeChallenges.filter(challenge => challenge.famId === fam.id).map(challenge => ({ ...challenge,
          challengerName: challenge.challenger.username ? `@${challenge.challenger.username}` : challenge.challenger.name ?? "Fam member",
          opponentName: challenge.opponent.username ? `@${challenge.opponent.username}` : challenge.opponent.name ?? "Fam member",
          userProgress: challenge.challengerId === userId ? challenge.challengerProgress : challenge.opponentProgress,
          otherProgress: challenge.challengerId === userId ? challenge.opponentProgress : challenge.challengerProgress,
        })),
      })) };
      break;
    }

    case "get_fam_analytics": {
      const requestedName = typeof args.famName === "string" ? args.famName.trim() : "";
      const memberships = await prisma.famMembership.findMany({
        where: { userId },
        select: { famId: true, fam: { select: { name: true } } },
        orderBy: { fam: { name: "asc" } },
      });
      const selected = requestedName
        ? memberships.filter(item => item.fam.name.trim().toLocaleLowerCase() === requestedName.toLocaleLowerCase())
        : memberships.filter(item => item.famId === scene.selectedFamId);

      if (selected.length !== 1) {
        result = selected.length > 1
          ? { needsClarification: true, message: "More than one Fam has that name. Ask the user to select the Fam from their memberships." }
          : requestedName
            ? { error: "No Fam with that exact name is available in the user's memberships." }
            : { needsClarification: true, famOptions: memberships.map(item => item.fam.name), message: "Ask which Fam the user means." };
        break;
      }

      const { famId } = selected[0];
      // Recheck membership at the read boundary, matching the authenticated Fam analytics route.
      if (!await getMembership(userId, famId)) {
        result = { error: "Fam membership is no longer available." };
        break;
      }
      const [weekly, monthly, contributions, habitDistribution] = await Promise.all([
        famDailyTotals(famId, 7), famDailyTotals(famId, 30),
        famMemberContribution(famId, 30), famHabitDistribution(famId),
      ]);
      result = {
        famName: selected[0].fam.name,
        weeklyMomentum: weekly.dailyTotals,
        monthlyMomentum: monthly.dailyTotals,
        memberContribution: contributions.map(({ label, total }) => ({ label, total })),
        habitDistribution,
      };
      break;
    }

    case "propose_fam_invite": {
      const famId = String(args.famId);
      const username = normalizeUsername(String(args.username));
      const usernameError = validateUsername(username);
      if (usernameError) { result = { error: usernameError }; break; }
      const membership = await prisma.famMembership.findFirst({
        where: { userId, famId }, select: { role: true, fam: { select: { id: true, name: true } } },
      });
      if (!membership || !["OWNER", "ADMIN"].includes(membership.role)) {
        result = { error: "You need an owner or admin role in that Fam to invite someone." };
        break;
      }
      result = { famInviteProposal: { famId: membership.fam.id, famName: membership.fam.name, username } };
      break;
    }

    case "propose_fam_goal": {
      const famId = String(args.famId);
      const description = String(args.description).trim();
      const targetValue = Number(args.targetValue);
      if (!description || description.length > 160 || !Number.isFinite(targetValue) || targetValue <= 0) {
        result = { error: "A Fam goal needs a description of 1–160 characters and a positive numeric target." };
        break;
      }
      const membership = await prisma.famMembership.findFirst({
        where: { userId, famId }, select: { fam: { select: { id: true, name: true } } },
      });
      if (!membership) {
        result = { error: "You must be a member of that Fam to propose a shared goal." };
        break;
      }
      result = { famGoalProposal: { famId: membership.fam.id, famName: membership.fam.name, description, targetValue } };
      break;
    }

    case "propose_fam_goal_vote": {
      const goalId = String(args.goalId);
      const approve = args.approve === true;
      const goal = await prisma.famGoal.findFirst({
        where: { id: goalId, status: "PROPOSED", fam: { memberships: { some: { userId } } } },
        select: { id: true, description: true, targetValue: true, fam: { select: { id: true, name: true } } },
      });
      if (!goal) {
        result = { error: "That goal is not open for voting in one of your Fams. Refresh Fam info and select an open goal." };
        break;
      }
      result = { famGoalVoteProposal: { goalId: goal.id, famId: goal.fam.id, famName: goal.fam.name,
        description: goal.description, targetValue: goal.targetValue, approve } };
      break;
    }

    case "propose_fam_goal_contribution": {
      const goalId = String(args.goalId);
      const amount = Number(args.amount);
      const goal = await prisma.famGoal.findFirst({
        where: { id: goalId, status: "ACTIVE", fam: { memberships: { some: { userId } } } },
        select: { id: true, description: true, targetValue: true, currentValue: true, fam: { select: { id: true, name: true } } },
      });
      if (!goal || !Number.isSafeInteger(amount) || amount <= 0 || amount > 1000000000) {
        result = { error: "Choose an exact active goal in one of your Fams and a positive contribution amount." };
        break;
      }
      const boundedAmount = Math.min(amount, goal.targetValue - goal.currentValue);
      if (boundedAmount <= 0) { result = { error: "That goal has no remaining progress to contribute." }; break; }
      result = { famGoalContributionProposal: { goalId: goal.id, famId: goal.fam.id, famName: goal.fam.name,
        description: goal.description, currentValue: goal.currentValue, targetValue: goal.targetValue,
        amount: boundedAmount, projectedValue: Math.min(goal.targetValue, goal.currentValue + boundedAmount) } };
      break;
    }

    case "propose_fam_challenge": {
      const famId = String(args.famId);
      const opponentId = String(args.opponentId);
      const metric = String(args.metric).trim();
      const target = Number(args.target);
      if (!metric || metric.length > 60 || !Number.isSafeInteger(target) || target <= 0 || target > 1000000000) {
        result = { error: "A challenge needs a metric of 1–60 characters and a positive whole-number target." };
        break;
      }
      const [membership, opponent] = await Promise.all([
        prisma.famMembership.findFirst({ where: { userId, famId }, select: { fam: { select: { id: true, name: true } } } }),
        prisma.famMembership.findFirst({ where: { userId: opponentId, famId }, select: { user: { select: { id: true, username: true, name: true } } } }),
      ]);
      if (!membership || !opponent || opponentId === userId) {
        result = { error: "Choose another member of one of your Fams as the challenge opponent." };
        break;
      }
      result = { famChallengeProposal: { famId: membership.fam.id, famName: membership.fam.name,
        opponentId: opponent.user.id, opponentName: opponent.user.username ? `@${opponent.user.username}` : opponent.user.name ?? "Fam member", metric, target } };
      break;
    }

    case "propose_fam_challenge_response": {
      const challengeId = String(args.challengeId);
      const action = args.action === "accept" || args.action === "decline" ? args.action : null;
      const challenge = await prisma.famChallenge.findFirst({
        where: { id: challengeId, opponentId: userId, status: "PENDING" },
        select: { id: true, metric: true, target: true, famId: true,
          fam: { select: { name: true } }, challenger: { select: { username: true, name: true } } },
      });
      if (!challenge || !action) {
        result = { error: "Choose an exact incoming pending challenge from your Fam info and select accept or decline." };
        break;
      }
      result = { famChallengeResponseProposal: { challengeId: challenge.id, famName: challenge.fam.name,
        challengerName: challenge.challenger.username ? `@${challenge.challenger.username}` : challenge.challenger.name ?? "Fam member",
        metric: challenge.metric, target: challenge.target, action } };
      break;
    }

    case "propose_fam_challenge_contribution": {
      const challengeId = String(args.challengeId);
      const amount = Number(args.amount);
      const challenge = await prisma.famChallenge.findFirst({
        where: { id: challengeId, status: "ACTIVE", OR: [{ challengerId: userId }, { opponentId: userId }] },
        select: { id: true, famId: true, metric: true, target: true, challengerId: true, challengerProgress: true,
          opponentId: true, opponentProgress: true, fam: { select: { name: true } },
          challenger: { select: { username: true, name: true } }, opponent: { select: { username: true, name: true } } },
      });
      if (!challenge || !Number.isSafeInteger(amount) || amount <= 0 || amount > 1000000000) {
        result = { error: "Choose an exact active challenge you participate in and a positive contribution amount." };
        break;
      }
      const userIsChallenger = challenge.challengerId === userId;
      const currentValue = userIsChallenger ? challenge.challengerProgress : challenge.opponentProgress;
      const otherValue = userIsChallenger ? challenge.opponentProgress : challenge.challengerProgress;
      const boundedAmount = Math.min(amount, challenge.target - currentValue);
      if (boundedAmount <= 0) { result = { error: "Your side has already reached this challenge target." }; break; }
      result = { famChallengeContributionProposal: { challengeId: challenge.id, famId: challenge.famId,
        famName: challenge.fam.name, metric: challenge.metric, target: challenge.target, currentValue,
        otherValue, amount: boundedAmount, projectedValue: Math.min(challenge.target, currentValue + boundedAmount),
        userIsChallenger,
        userName: userIsChallenger
          ? (challenge.challenger.username ? `@${challenge.challenger.username}` : challenge.challenger.name ?? "You")
          : (challenge.opponent.username ? `@${challenge.opponent.username}` : challenge.opponent.name ?? "You"),
      } };
      break;
    }

    case "undo_last_action": {
      const timetableOnly = args.target === "timetable_import";
      const last = await prisma.assistantActionLog.findFirst({
        where: timetableOnly ? { userId, toolName: "approved_timetable" }
          : { userId, undone: false, undoJson: { not: Prisma.DbNull } },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      });
      if (!last || !last.undoJson) {
        result = { undone: false, reason: timetableOnly ? "The latest timetable import has no rollback receipt." : "No reversible action found" };
        break;
      }
      if (last.undone) {
        result = { undone: false, reason: "The latest timetable import was already undone." };
        break;
      }
      const undo = last.undoJson as Record<string, unknown>;
      if (undo.operation === "DELETE_TIMETABLE") {
        const tasks = Array.isArray(undo.tasks) ? undo.tasks : [];
        if (tasks.length === 0 || tasks.some(task => typeof task?.id !== "string" || !Number.isSafeInteger(task.version))) {
          return { ok: false, result: { error: "This timetable has no valid rollback receipt." } };
        }
        result = await proposeChanges(userId, tasks.map(({ id, version }) => ({ kind: "delete", taskId: id, importVersion: version, timeZone: scene.timeZone })),
          last.id, undefined, { operationId, requestId, workflowId, toolName, arguments: args });
      } else if (undo.operation === "DELETE_TASK") {
        result = await proposeChanges(userId, [{ kind: "delete", taskId: String(undo.taskId), timeZone: scene.timeZone }], last.id, undefined,
          { operationId, requestId, workflowId, toolName, arguments: args });
      } else if (undo.operation === "UNCOMPLETE_TASK") {
        result = await proposeChanges(userId, [{ kind: "undo_progress", taskId: String(undo.taskId), count: Number(undo.count ?? 1) }], last.id, undefined,
          { operationId, requestId, workflowId, toolName, arguments: args });
      } else if (undo.operation === "UPDATE_TASK") {
        result = await proposeChanges(userId, [{ kind: "update", taskId: String(undo.taskId), input: undo as unknown as UpdateTaskInput }], last.id, undefined,
          { operationId, requestId, workflowId, toolName, arguments: args });
      } else if (undo.operation === "UPDATE_TASKS") {
        const tasks = Array.isArray(undo.tasks) ? undo.tasks as Array<{ taskId?: unknown; expectedVersion?: unknown; input?: unknown }> : [];
        if (!tasks.length || tasks.length > 30 || tasks.some(task => typeof task.taskId !== "string" ||
            !Number.isSafeInteger(task.expectedVersion) || !task.input || typeof task.input !== "object")) {
          return { ok: false, result: { error: "This batch has no valid rollback receipt." } };
        }
        const current = await prisma.task.findMany({ where: { userId, id: { in: tasks.map(task => task.taskId as string) } },
          select: { id: true, version: true } });
        if (current.length !== tasks.length || tasks.some(task => current.find(row => row.id === task.taskId)?.version !== task.expectedVersion)) {
          return { ok: false, result: { error: "One or more tasks changed after the batch. Undo was stopped to protect newer edits." } };
        }
        result = await proposeChanges(userId, tasks.map(task => ({ kind: "update" as const, taskId: task.taskId as string,
          input: task.input as UpdateTaskInput })), last.id, undefined, { operationId, requestId, workflowId, toolName, arguments: args });
      } else return { ok: false, result: { error: "Unsupported undo operation" } };
      break;
    }

    default:
      return { ok: false, result: { error: `Unknown tool: ${toolName}` } };
  }

  return { ok: true, result, ...(logId && { logId }) };
}
