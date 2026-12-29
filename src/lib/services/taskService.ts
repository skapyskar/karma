import { prisma } from "@/lib/db";
import { activeDeviceEnforced, lockActiveDeviceProof, readActiveDeviceProof } from "@/lib/activeDeviceRequest";
import { calendarDateKeyInTimeZone, calendarDaysBetween, dayKey, dayLogKey, dayStart, daysBetween, todayAt, todayDayIndex } from "@/lib/dates";
import {
  coinsForXP,
  computeTaskReward,
  levelFromXP,
  possibleXPForTask,
  rankForLevel,
  streakMultiplier,
  tierBaseXP,
} from "@/lib/gamification";
import type { Prisma, Category, Task, TaskTier, TaskType } from "../../../prisma/generated/client";

export interface CreateTaskInput {
  id?: string;
  title: string;
  description?: string | null;
  venue?: string | null;
  type?: TaskType;
  tier?: TaskTier;
  category?: Category;
  plannedDate?: string | Date;
  plannedStartTime?: string | Date | null;
  plannedEndTime?: string | Date | null;
  deadline?: string | Date | null;
  scheduledDate?: string | Date | null;
  deadlineTime?: string | Date | null;
  repeatDays?: string | null;
  templateId?: string | null;
  allocatedDuration?: number | null;
  frequency?: number;
}

export interface UpdateTaskInput {
  taskId: string;
  expectedVersion?: number;
  title?: string;
  description?: string | null;
  venue?: string | null;
  type?: TaskType;
  tier?: TaskTier;
  category?: Category;
  plannedDate?: string | Date | null;
  plannedStartTime?: string | Date | null;
  plannedEndTime?: string | Date | null;
  deadline?: string | Date | null;
  scheduledDate?: string | Date | null;
  deadlineTime?: string | Date | null;
  repeatDays?: string | null;
  allocatedDuration?: number | null;
  frequency?: number;
  timeZone?: string;
}

export class VersionConflictError extends Error {
  serverTask: Task;
  constructor(serverTask: Task) {
    super(`Version conflict on task ${serverTask.id}`);
    this.name = "VersionConflictError";
    this.serverTask = serverTask;
  }
}

export class TaskNotFoundError extends Error {
  constructor(taskId: string) {
    super(`Task not found: ${taskId}`);
    this.name = "TaskNotFoundError";
  }
}

export class TaskDomainError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status = 400, code?: string) {
    super(message);
    this.name = "TaskDomainError";
    this.status = status;
    this.code = code;
  }
}

type TaskTransaction = Prisma.TransactionClient;

function dateForCalendarKey(key: string): Date {
  const match = key.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) throw new TaskDomainError("Invalid calendar date");
  const [year, month, day] = match.slice(1).map(Number);
  const date = new Date(0);
  date.setFullYear(year, month - 1, day);
  date.setHours(0, 0, 0, 0);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    throw new TaskDomainError("Invalid calendar date");
  }
  return date;
}

function dayLogDateForCalendarKey(key: string): Date {
  const match = key.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) throw new TaskDomainError("Invalid calendar date");
  const [year, month, day] = match.slice(1).map(Number);
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(0, 0, 0, 0);
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    throw new TaskDomainError("Invalid calendar date");
  }
  return date;
}

function weekdayForCalendarKey(key: string): number {
  const [year, month, day] = key.split("-").map(Number);
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(0, 0, 0, 0);
  return date.getUTCDay();
}

function assertValidTimeZone(timeZone?: string): void {
  if (timeZone === undefined) return;
  try {
    new Intl.DateTimeFormat("en", { timeZone }).format(new Date(0));
  } catch {
    throw new TaskDomainError("Enter a valid IANA time zone before changing task data.", 400, "INVALID_TIME_ZONE");
  }
}

// Task progress, rewards and daily counters share the same account. Acquire
// this lock before reading any of them, including when processing receipts.
export function withTaskTransaction<T>(
  userId: string,
  run: (tx: TaskTransaction) => Promise<T>,
  transaction?: TaskTransaction,
  timeout?: number
): Promise<T> {
  if (transaction) return run(transaction);
  const enforce = activeDeviceEnforced();
  return (async () => {
    const proof = enforce ? await readActiveDeviceProof() : null;
    return prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
      if (enforce && !await lockActiveDeviceProof(tx, userId, proof)) {
        throw new TaskDomainError("Active device ownership expired or changed.", 409, "LEASE_LOST");
      }
      return run(tx);
    }, { isolationLevel: "ReadCommitted", timeout });
  })();
}

export function seedTodayLog(userId: string, transaction?: TaskTransaction, targetDate: Date = dayStart()) {
  return withTaskTransaction(userId, async tx => {
    const calendarKey = dayLogKey(targetDate);
    const date = dayLogDateForCalendarKey(calendarKey);
    const taskDate = dayStart(targetDate);
    const key = { userId_date: { userId, date } };
    if ((await tx.dayLog.findUnique({ where: key }))?.weeklySeeded) return;
    const templates = await tx.task.findMany({ where: { userId, type: "WEEKLY" },
      select: { id: true, tier: true, repeatDays: true, allocatedDuration: true } });
    const skipped = await tx.task.findMany({ where: { userId, type: "DAILY", isSkipped: true,
      scheduledDate: { gte: taskDate, lt: new Date(taskDate.getTime() + 86_400_000) } }, select: { templateId: true } });
    const skippedTemplates = new Set(skipped.map(task => task.templateId));
    const possibleXP = templates.filter(t => t.repeatDays?.split(",").map(Number).includes(weekdayForCalendarKey(calendarKey)))
      .filter(t => !skippedTemplates.has(t.id))
      .reduce((total, t) => total + possibleXPForTask(t.tier, !!t.allocatedDuration), 0);
    await tx.dayLog.upsert({ where: key,
      create: { userId, date, possibleXP, weeklySeeded: true },
      update: { possibleXP: { increment: possibleXP }, weeklySeeded: true } });
  }, transaction);
}

function taskCreationData(userId: string, input: CreateTaskInput) {
  if (input.venue != null && (typeof input.venue !== "string" || input.venue.trim().length > 200)) {
    throw new TaskDomainError("Venue must be 200 characters or fewer");
  }
  const title = input.title?.trim().slice(0, 200);
  if (!title) {
    throw new TaskDomainError("Title is required", 400);
  }
  const tier: TaskTier = input.tier ?? "C";
  const type: TaskType = input.type ?? "DAILY";
  const category: Category = input.category ?? "LIFE";
  const frequency = Math.min(50, Math.max(1, Number(input.frequency) || 1));
  const scheduledDate = input.scheduledDate ? new Date(input.scheduledDate) : null;
  const plannedDate = input.plannedDate
    ? new Date(input.plannedDate)
    : scheduledDate ?? new Date();
  const basePoints = tierBaseXP(tier);

  return {
    ...(input.id ? { id: input.id } : {}),
    userId,
    title,
    description: input.description ?? null,
    venue: input.venue?.trim() || null,
    type,
    tier,
    category,
    plannedDate,
    plannedStartTime: input.plannedStartTime ? new Date(input.plannedStartTime) : null,
    plannedEndTime: input.plannedEndTime ? new Date(input.plannedEndTime) : null,
    deadline: input.deadline ? new Date(input.deadline) : null,
    scheduledDate,
    deadlineTime: input.deadlineTime ? new Date(input.deadlineTime) : null,
    repeatDays: input.repeatDays ?? null,
    templateId: input.templateId ?? null,
    allocatedDuration: input.allocatedDuration ?? null,
    frequency,
    completedFrequency: 0,
    basePoints,
    xpWorth: basePoints,
    version: 1,
  } satisfies Prisma.TaskCreateManyInput;
}

export async function createTaskForUser(
  userId: string,
  input: CreateTaskInput,
  transaction?: TaskTransaction,
  timeZone?: string,
  now: Date = new Date(),
): Promise<Task> {
  const [task] = await createTasksForUser(userId, [input], transaction, timeZone, now);
  return task;
}

export function createTasksForUser(
  userId: string,
  inputs: CreateTaskInput[],
  transaction?: TaskTransaction,
  timeZone?: string,
  now: Date = new Date(),
) {
  assertValidTimeZone(timeZone);
  const data = inputs.map(input => taskCreationData(userId, input));
  const todayKey = timeZone ? calendarDateKeyInTimeZone(now, timeZone) : dayKey(now);
  const today = dateForCalendarKey(todayKey);
  return withTaskTransaction(userId, async tx => {
    if (data.some(task => task.type === "WEEKLY")) await seedTodayLog(userId, tx, today);
    const tasks = data.length === 1 ? [await tx.task.create({ data: data[0] })] : await tx.task.createManyAndReturn({ data });
    const increments = new Map<number, number>();
    for (const task of data) {
      const dueToday = task.type === "WEEKLY" && task.repeatDays?.split(",").includes(String(weekdayForCalendarKey(todayKey)));
      const scheduledKey = task.scheduledDate
        ? (timeZone ? calendarDateKeyInTimeZone(task.scheduledDate, timeZone) : dayLogKey(dayStart(task.scheduledDate)))
        : null;
      const date = task.type === "DAILY" && scheduledKey
        ? dayLogDateForCalendarKey(scheduledKey)
        : dueToday ? dayLogDateForCalendarKey(todayKey) : null;
      if (!date) continue;
      const key = date.getTime();
      increments.set(key, (increments.get(key) ?? 0) + possibleXPForTask(task.tier, !!task.allocatedDuration));
    }
    for (const [timestamp, possibleXP] of increments) {
      const date = new Date(timestamp);
      await tx.dayLog.upsert({
        where: { userId_date: { userId, date } },
        update: { possibleXP: { increment: possibleXP } },
        create: { userId, date, possibleXP },
      });
    }
    return tasks;
  }, transaction);
}

async function possibleXPDate(tx: TaskTransaction, task: Task, timeZone?: string, now: Date = new Date()): Promise<Date | null> {
  const todayKey = timeZone ? calendarDateKeyInTimeZone(now, timeZone) : dayKey(now);
  const weekday = weekdayForCalendarKey(todayKey);
  if (task.type === "DAILY" && task.scheduledDate) {
    const scheduledKey = timeZone
      ? calendarDateKeyInTimeZone(task.scheduledDate, timeZone)
      : dayLogKey(dayStart(task.scheduledDate));
    return dayLogDateForCalendarKey(scheduledKey);
  }
  if (task.type !== "WEEKLY" || !task.repeatDays?.split(",").map(Number).includes(weekday)) return null;
  const today = dateForCalendarKey(todayKey);
  const tomorrow = new Date(today);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const instance = await tx.task.findFirst({ where: { userId: task.userId, templateId: task.id,
    scheduledDate: { gte: today, lt: tomorrow } }, select: { id: true } });
  return instance ? null : dayLogDateForCalendarKey(todayKey);
}

async function adjustPossibleXP(tx: TaskTransaction, userId: string, date: Date, delta: number) {
  if (!delta) return;
  const where = { userId_date: { userId, date } };
  if (delta > 0) {
    await tx.dayLog.upsert({ where, create: { userId, date, possibleXP: delta },
      update: { possibleXP: { increment: delta } } });
  } else {
    const log = await tx.dayLog.findUnique({ where });
    if (log) await tx.dayLog.update({ where, data: { possibleXP: Math.max(0, log.possibleXP + delta) } });
  }
}

export async function updateTaskForUser(
  userId: string,
  input: UpdateTaskInput,
  transaction?: TaskTransaction,
  now: Date = new Date(),
): Promise<Task> {
  assertValidTimeZone(input.timeZone);
  if (input.venue != null && (typeof input.venue !== "string" || input.venue.trim().length > 200)) {
    throw new TaskDomainError("Venue must be 200 characters or fewer");
  }
  return withTaskTransaction(userId, async (tx) => {
    const existing = await tx.task.findFirst({
      where: { id: input.taskId, userId },
    });
    if (!existing) {
      throw new TaskNotFoundError(input.taskId);
    }
    if (input.expectedVersion !== undefined && existing.version !== input.expectedVersion) {
      throw new VersionConflictError(existing);
    }

    const adjustsPossible = !existing.isCompleted &&
      [input.type, input.tier, input.allocatedDuration, input.plannedDate, input.scheduledDate, input.repeatDays]
        .some(value => value !== undefined);
    const todayKey = input.timeZone ? calendarDateKeyInTimeZone(now, input.timeZone) : dayKey(now);
    const today = dateForCalendarKey(todayKey);
    if (adjustsPossible && (existing.type === "WEEKLY" || input.type === "WEEKLY")) await seedTodayLog(userId, tx, today);

    const nextTier = input.tier ?? existing.tier;
    const basePoints = tierBaseXP(nextTier);

    let nextPlannedDate: Date | undefined;
    let nextScheduledDate: Date | null | undefined;
    if (input.plannedDate !== undefined) {
      const dateValue = input.plannedDate ? new Date(input.plannedDate) : null;
      nextPlannedDate = dateValue ?? new Date();
      nextScheduledDate = dateValue;
    } else if (input.scheduledDate !== undefined) {
      const dateValue = input.scheduledDate ? new Date(input.scheduledDate) : null;
      nextScheduledDate = dateValue;
      nextPlannedDate = dateValue ?? new Date();
    }

    // Atomic CAS on version to prevent lost updates under concurrent writes
    const whereClause =
      input.expectedVersion !== undefined
        ? { id: existing.id, userId, version: input.expectedVersion }
        : { id: existing.id, userId };

    const updatedCount = await tx.task.updateMany({
      where: whereClause,
      data: {
        ...(input.title !== undefined && input.title.trim() ? { title: input.title.trim().slice(0, 200) } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.venue !== undefined ? { venue: input.venue?.trim() || null } : {}),
        ...(input.type !== undefined ? { type: input.type } : {}),
        ...(input.tier !== undefined ? { tier: input.tier, basePoints, xpWorth: basePoints } : {}),
        ...(input.category !== undefined ? { category: input.category } : {}),
        ...(nextPlannedDate !== undefined ? { plannedDate: nextPlannedDate } : {}),
        ...(nextScheduledDate !== undefined ? { scheduledDate: nextScheduledDate } : {}),
        ...(input.plannedStartTime !== undefined
          ? { plannedStartTime: input.plannedStartTime ? new Date(input.plannedStartTime) : null }
          : {}),
        ...(input.plannedEndTime !== undefined
          ? { plannedEndTime: input.plannedEndTime ? new Date(input.plannedEndTime) : null }
          : {}),
        ...(input.deadline !== undefined ? { deadline: input.deadline ? new Date(input.deadline) : null } : {}),
        ...(input.deadlineTime !== undefined
          ? { deadlineTime: input.deadlineTime ? new Date(input.deadlineTime) : null }
          : {}),
        ...(input.repeatDays !== undefined ? { repeatDays: input.repeatDays } : {}),
        ...(input.allocatedDuration !== undefined ? { allocatedDuration: input.allocatedDuration } : {}),
        ...(input.frequency !== undefined
          ? { frequency: Math.min(50, Math.max(1, Number(input.frequency) || 1)) }
          : {}),
        version: { increment: 1 },
      },
    });

    if (updatedCount.count === 0) {
      const latest = await tx.task.findFirst({ where: { id: existing.id, userId } });
      if (!latest) throw new TaskNotFoundError(input.taskId);
      throw new VersionConflictError(latest);
    }

    const task = await tx.task.findUniqueOrThrow({ where: { id: existing.id } });

    if (adjustsPossible) {
      const oldDate = await possibleXPDate(tx, existing, input.timeZone, now);
      const newDate = await possibleXPDate(tx, task, input.timeZone, now);
      const oldXP = possibleXPForTask(existing.tier, !!existing.allocatedDuration);
      const newXP = possibleXPForTask(task.tier, !!task.allocatedDuration);
      if (oldDate && newDate && oldDate.getTime() === newDate.getTime()) {
        await adjustPossibleXP(tx, userId, oldDate, newXP - oldXP);
      } else {
        if (oldDate) await adjustPossibleXP(tx, userId, oldDate, -oldXP);
        if (newDate) await adjustPossibleXP(tx, userId, newDate, newXP);
      }
    }

    return task;
  }, transaction);
}

async function reverseTaskRewards(tx: TaskTransaction, task: Task, count: number) {
  const recorded = await tx.taskReward.findMany({ where: { taskId: task.id }, orderBy: { id: "desc" } });
  let remaining = count;
  let xpRemoved = 0;
  let coinsRemoved = 0;
  async function debit(day: Date, xp: number, coins: number, tier: TaskTier, finished: boolean) {
    xpRemoved += xp;
    coinsRemoved += coins;
    const dayLogDate = dayLogDateForCalendarKey(dayLogKey(dayStart(day)));
    const key = { userId_date: { userId: task.userId, date: dayLogDate } };
    const log = await tx.dayLog.findUnique({ where: key });
    if (log) await tx.dayLog.update({ where: key, data: {
      totalXP: Math.max(0, log.totalXP - xp),
      tasksDone: Math.max(0, log.tasksDone - Number(finished)),
      cTierCount: Math.max(0, log.cTierCount - Number(finished && tier === "C")),
      sTierCount: Math.max(0, log.sTierCount - Number(finished && tier === "S")),
    } });
  }
  for (const entry of recorded) {
    if (remaining <= 0) break;
    const ticks = Math.min(remaining, entry.ticks);
    const xp = Math.round(entry.xp * ticks / entry.ticks);
    const coins = Math.round(entry.coins * ticks / entry.ticks);
    await debit(entry.day, xp, coins, entry.tier, entry.finished);
    if (ticks === entry.ticks) await tx.taskReward.delete({ where: { id: entry.id } });
    else await tx.taskReward.update({ where: { id: entry.id }, data: {
      ticks: entry.ticks - ticks, xp: entry.xp - xp, coins: entry.coins - coins, finished: false,
    } });
    remaining -= ticks;
  }
  // Older tasks stored only aggregate XP. Preserve their proportional refund.
  if (remaining > 0) {
    const oldCount = task.completedFrequency - recorded.reduce((n, r) => n + r.ticks, 0);
    const oldXP = task.finalPoints - recorded.reduce((n, r) => n + r.xp, 0);
    const xp = Math.round(oldXP * remaining / Math.max(1, oldCount));
    await debit(dayStart(task.completedAt ?? task.scheduledDate ?? new Date()), xp, coinsForXP(xp),
      task.tier, task.isCompleted && !recorded.some(r => r.finished));
  }
  const user = await tx.user.findUniqueOrThrow({ where: { id: task.userId } });
  const nextXP = Math.max(0, user.xp - xpRemoved);
  await tx.user.update({ where: { id: task.userId }, data: {
    xp: nextXP, coins: Math.max(0, user.coins - coinsRemoved), level: levelFromXP(nextXP),
  } });
  return { xpRemoved, coinsRemoved };
}

export async function deleteTaskForUser(
  userId: string,
  taskId: string,
  transaction?: TaskTransaction,
  timeZone?: string,
  now: Date = new Date(),
): Promise<{ deleted: boolean; taskId: string }> {
  assertValidTimeZone(timeZone);
  return withTaskTransaction(userId, async (tx) => {
    const task = await tx.task.findFirst({
      where: { id: taskId, userId },
    });
    if (!task) {
      return { deleted: false, taskId };
    }

    const todayKey = timeZone ? calendarDateKeyInTimeZone(now, timeZone) : dayKey(now);
    const today = dateForCalendarKey(todayKey);
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);
    const todayLogDate = dayLogDateForCalendarKey(todayKey);
    const possible = possibleXPForTask(task.tier, !!task.allocatedDuration);

    // Removing a pending DAILY task removes its potential XP from that day.
    if (task.type === "DAILY" && !task.isCompleted && task.scheduledDate) {
      const scheduledKey = timeZone
        ? calendarDateKeyInTimeZone(task.scheduledDate, timeZone)
        : dayLogKey(dayStart(new Date(task.scheduledDate)));
      const logDate = dayLogDateForCalendarKey(scheduledKey);
      const log = await tx.dayLog.findUnique({
        where: { userId_date: { userId, date: logDate } },
      });
      if (log) {
        await tx.dayLog.update({
          where: { userId_date: { userId, date: logDate } },
          data: { possibleXP: Math.max(0, log.possibleXP - possible) },
        });
      }
    }

    // Removing a WEEKLY template active today removes today's potential unless a spawned instance carries it.
    if (task.type === "WEEKLY" && task.repeatDays) {
      const weekday = timeZone ? weekdayForCalendarKey(todayKey) : todayDayIndex();
      const activeToday = task.repeatDays.split(",").map(Number).includes(weekday);
      if (activeToday) {
        const instanceToday = await tx.task.findFirst({
          where: {
            userId,
            templateId: task.id,
            scheduledDate: { gte: today, lt: tomorrow },
          },
        });
        if (!instanceToday) {
          const log = await tx.dayLog.findUnique({
            where: { userId_date: { userId, date: todayLogDate } },
          });
          if (log) {
            await tx.dayLog.update({
              where: { userId_date: { userId, date: todayLogDate } },
              data: { possibleXP: Math.max(0, log.possibleXP - possible) },
            });
          }
        }
      }
    }

    // Deleting a task with banked points claws back XP, coins, and DayLog stats.
    if (task.completedFrequency > 0) await reverseTaskRewards(tx, task, task.completedFrequency);

    await tx.task.delete({ where: { id: taskId } });
    await tx.taskTombstone.upsert({
      where: { userId_taskId: { userId, taskId } },
      update: { deletedAt: new Date() },
      create: { userId, taskId },
    });

    return { deleted: true, taskId };
  }, transaction);
}

export async function completeTaskForUser(
  userId: string,
  taskId: string,
  opts: { durationMet?: boolean; count?: number; instanceId?: string; timeZone?: string; now?: Date } = {},
  transaction?: TaskTransaction
) {
  assertValidTimeZone(opts.timeZone);
  return withTaskTransaction(userId, async (tx) => {
    const source = await tx.task.findFirst({ where: { id: taskId, userId } });
    if (!source) throw new TaskNotFoundError(taskId);
    if (source.isSkipped) throw new TaskDomainError("This habit occurrence was skipped", 409, "OCCURRENCE_SKIPPED");

    const now = opts.now ?? new Date();
    const todayKey = opts.timeZone ? calendarDateKeyInTimeZone(now, opts.timeZone) : dayKey(now);
    const today = dateForCalendarKey(todayKey);
    const todayLogDate = dayLogDateForCalendarKey(todayKey);
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);

    let task: Task | null = source;
    let spawnFromTemplate = false;

    if (source.type === "WEEKLY") {
      task = await tx.task.findFirst({
        where: {
          userId,
          templateId: source.id,
          scheduledDate: { gte: today, lt: tomorrow },
        },
      });
      spawnFromTemplate = !task;
      if (task?.isSkipped) throw new TaskDomainError("This habit occurrence was skipped", 409, "OCCURRENCE_SKIPPED");
      if (opts.instanceId && task && task.id !== opts.instanceId) {
        throw new VersionConflictError(task);
      }
    }

    if (task?.isCompleted) {
      throw new TaskDomainError("Task already completed", 400, "ALREADY_COMPLETED");
    }

    const user = await tx.user.findUnique({ where: { id: userId } });
    if (!user) throw new TaskDomainError("User not found", 404);

    const isWeekly = source.type === "WEEKLY" || !!source.templateId;
    const frequency = (task ?? source).frequency || 1;
    const completedFrequency = task?.completedFrequency ?? 0;
    const remaining = Math.max(1, frequency - completedFrequency);
    const count = Math.min(Math.max(1, opts.count ?? 1), remaining);
    const newCompletedFrequency = completedFrequency + count;
    const isFullyCompleted = newCompletedFrequency >= frequency;

    if (isWeekly) await seedTodayLog(userId, tx, today);
    const todayLog = await tx.dayLog.findUnique({
      where: { userId_date: { userId, date: todayLogDate } },
    });
    const tier = source.tier;
    const tierCountToday =
      tier === "C" ? todayLog?.cTierCount ?? 0 : tier === "S" ? todayLog?.sTierCount ?? 0 : 0;

    // Streak: consecutive days increment, gaps > 1 day reset to 1.
    let newStreakDays = user.streakDays;
    if (!user.lastTaskDate) {
      newStreakDays = 1;
    } else {
      const diff = opts.timeZone
        ? calendarDaysBetween(dayKey(new Date(user.lastTaskDate)), todayKey)
        : daysBetween(new Date(user.lastTaskDate), today);
      if (diff === 1) newStreakDays = user.streakDays + 1;
      else if (diff > 1) newStreakDays = 1;
    }

    const reward = computeTaskReward({
      tier,
      tierCountToday,
      streakDays: newStreakDays,
      fraction: count / frequency,
      durationMet: !!opts.durationMet,
      isWeekly,
    });

    const newXP = user.xp + reward.totalXP;
    const levelBefore = levelFromXP(user.xp);
    const levelAfter = levelFromXP(newXP);

    const savedTask = spawnFromTemplate
      ? await tx.task.create({
          data: {
            userId,
            id: opts.instanceId,
            templateId: source.id,
            title: source.title,
            description: source.description,
            venue: source.venue,
            type: "DAILY",
            tier: source.tier,
            category: source.category,
            plannedDate: today,
            scheduledDate: today,
            deadlineTime: source.deadlineTime
              ? todayAt(
                  `${new Date(source.deadlineTime).getHours()}:${new Date(
                    source.deadlineTime
                  ).getMinutes()}`
                )
              : null,
            allocatedDuration: source.allocatedDuration,
            frequency,
            completedFrequency: newCompletedFrequency,
            isCompleted: isFullyCompleted,
            completedAt: isFullyCompleted ? now : null,
            isBonus: true,
            finalPoints: reward.totalXP,
            durationMet: !!opts.durationMet,
            version: 1,
          },
        })
      : await tx.task.update({
          where: { id: (task ?? source).id },
          data: {
            isCompleted: isFullyCompleted,
            completedFrequency: newCompletedFrequency,
            completedAt: isFullyCompleted ? now : null,
            isBonus: isWeekly,
            finalPoints: { increment: reward.totalXP },
            durationMet: !!opts.durationMet,
            version: { increment: 1 },
          },
        });

    await tx.taskReward.create({ data: { taskId: savedTask.id, day: today, tier,
      ticks: count, xp: reward.totalXP, coins: reward.coins, finished: isFullyCompleted } });

    await tx.user.update({
      where: { id: userId },
      data: {
        xp: newXP,
        coins: { increment: reward.coins },
        level: levelAfter,
        streakDays: newStreakDays,
        multiplier: streakMultiplier(newStreakDays),
        lastTaskDate: today,
      },
    });

    await tx.dayLog.upsert({
      where: { userId_date: { userId, date: todayLogDate } },
      update: {
        totalXP: { increment: reward.totalXP },
        tasksDone: { increment: isFullyCompleted ? 1 : 0 },
        cTierCount: { increment: tier === "C" && isFullyCompleted ? 1 : 0 },
        sTierCount: { increment: tier === "S" && isFullyCompleted ? 1 : 0 },
        streakAtEnd: newStreakDays,
      },
      create: {
        userId,
        date: todayLogDate,
        totalXP: reward.totalXP,
        tasksDone: isFullyCompleted ? 1 : 0,
        possibleXP: possibleXPForTask(tier, !!source.allocatedDuration),
        cTierCount: tier === "C" && isFullyCompleted ? 1 : 0,
        sTierCount: tier === "S" && isFullyCompleted ? 1 : 0,
        streakAtEnd: newStreakDays,
      },
    });

    return {
      success: true,
      task: savedTask,
      xpGained: reward.totalXP,
      coinsGained: reward.coins,
      breakdown: {
        baseXP: reward.baseXP,
        streakBonus: reward.streakBonusXP,
        durationBonus: reward.durationBonusXP,
        weeklyBonus: reward.weeklyBonusXP,
      },
      newStreak: newStreakDays,
      levelBefore,
      levelAfter,
      leveledUp: levelAfter > levelBefore,
      rank: rankForLevel(levelAfter).title,
      isFullyCompleted,
      newCompletedFrequency,
    };
  }, transaction);
}

/** Skip or restore today's occurrence without completing it or changing its recurring template. */
export async function setHabitOccurrenceSkippedForUser(
  userId: string,
  taskId: string,
  skipped: boolean,
  instanceId: string,
  expectedVersion?: number,
  scheduledDate?: Date | string,
  transaction?: TaskTransaction,
  timeZone?: string,
  now: Date = new Date(),
) {
  assertValidTimeZone(timeZone);
  return withTaskTransaction(userId, async tx => {
    const template = await tx.task.findFirst({ where: { id: taskId, userId } });
    if (!template) throw new TaskNotFoundError(taskId);
    if (template.type !== "WEEKLY") throw new TaskDomainError("Only a recurring habit occurrence can be skipped.");
    if (expectedVersion !== undefined && template.version !== expectedVersion) throw new VersionConflictError(template);
    const todayKey = timeZone ? calendarDateKeyInTimeZone(now, timeZone) : dayKey(now);
    let occurrenceKey = todayKey;
    if (typeof scheduledDate === "string") {
      dateForCalendarKey(scheduledDate);
      occurrenceKey = scheduledDate;
    } else if (scheduledDate) {
      occurrenceKey = timeZone ? calendarDateKeyInTimeZone(scheduledDate, timeZone) : dayKey(scheduledDate);
    }
    const dayOffset = calendarDaysBetween(todayKey, occurrenceKey);
    if (dayOffset < 0 || dayOffset > 90) throw new TaskDomainError("Choose a scheduled occurrence within the next 90 days.");
    const occurrenceWeekday = weekdayForCalendarKey(occurrenceKey);
    if (!template.repeatDays?.split(",").map(Number).includes(occurrenceWeekday)) {
      throw new TaskDomainError("This habit is not scheduled for that date.");
    }
    // Task calendar dates are persisted as server-local midnight. Keep that
    // representation while preserving an explicit account calendar date key.
    const occurrenceDay = dateForCalendarKey(occurrenceKey);
    const endDay = new Date(occurrenceDay);
    endDay.setDate(endDay.getDate() + 1);
    const occurrence = await tx.task.findFirst({ where: { userId, templateId: taskId, scheduledDate: { gte: occurrenceDay, lt: endDay } } });
    if (!skipped && !occurrence?.isSkipped) throw new TaskDomainError("There is no skipped occurrence to restore.");
    if (skipped && occurrence?.isCompleted) throw new TaskDomainError("This occurrence is already completed.");
    if (skipped && Number(occurrence?.completedFrequency ?? 0) > 0) throw new TaskDomainError("This occurrence already has progress and cannot be skipped.");
    if (!skipped && occurrence?.isCompleted) throw new TaskDomainError("This occurrence is already completed.");
    if (occurrence?.isSkipped === skipped) return { success: true, task: occurrence, alreadyApplied: true };
    const isToday = occurrenceKey === todayKey;
    const occurrenceLogDate = dayLogDateForCalendarKey(occurrenceKey);
    const logKey = { userId_date: { userId, date: occurrenceLogDate } };
    if (skipped && isToday) await seedTodayLog(userId, tx, occurrenceDay);
    const dayLog = isToday ? null : await tx.dayLog.findUnique({ where: logKey, select: { weeklySeeded: true } });
    const savedTask = occurrence
      ? await tx.task.update({ where: { id: occurrence.id }, data: { isSkipped: skipped, version: { increment: 1 } } })
      : await tx.task.create({ data: {
          id: instanceId, userId, templateId: taskId, title: template.title, description: template.description,
          venue: template.venue, type: "DAILY", tier: template.tier, category: template.category,
          plannedDate: occurrenceDay, scheduledDate: occurrenceDay, plannedStartTime: template.plannedStartTime,
          plannedEndTime: template.plannedEndTime, deadlineTime: template.deadlineTime,
          allocatedDuration: template.allocatedDuration, frequency: template.frequency,
          isSkipped: skipped, version: 1,
        } });
    if (isToday || dayLog?.weeklySeeded) {
      await adjustPossibleXP(tx, userId, occurrenceLogDate,
        (skipped ? -1 : 1) * possibleXPForTask(template.tier, !!template.allocatedDuration));
    }
    return { success: true, task: savedTask, alreadyApplied: false };
  }, transaction);
}

export async function uncompleteTaskForUser(userId: string, taskId: string, count = 1, transaction?: TaskTransaction) {
  return withTaskTransaction(userId, async (tx) => {
    const task = await tx.task.findFirst({ where: { id: taskId, userId } });
    if (!task) throw new TaskNotFoundError(taskId);

    const completedFrequency = task.completedFrequency || 0;
    if (completedFrequency === 0) {
      throw new TaskDomainError("Task has no progress to undo", 400);
    }

    const countToRemove = Math.min(Math.max(1, count || 1), completedFrequency);
    const newCompletedFrequency = completedFrequency - countToRemove;
    const { xpRemoved, coinsRemoved } = await reverseTaskRewards(tx, task, countToRemove);

    const updatedTask = await tx.task.update({
      where: { id: taskId },
      data: {
        isCompleted: false,
        completedFrequency: newCompletedFrequency,
        completedAt: null,
        finalPoints: Math.max(0, (task.finalPoints || 0) - xpRemoved),
        durationMet: false,
        version: { increment: 1 },
      },
    });

    return {
      success: true,
      task: updatedTask,
      xpRemoved,
      coinsRemoved,
    };
  }, transaction);
}
