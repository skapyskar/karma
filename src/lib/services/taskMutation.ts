import { createHash } from "node:crypto";
import { pasteScheduleConflict } from "../taskClipboard";
import type { Prisma } from "../../../prisma/generated/client";
import {
  completeTaskForUser, createTaskForUser, deleteTaskForUser, TaskDomainError,
  TaskNotFoundError, setHabitOccurrenceSkippedForUser, uncompleteTaskForUser, updateTaskForUser, VersionConflictError,
  withTaskTransaction, type CreateTaskInput, type UpdateTaskInput,
} from "./taskService";

export interface PushMutation {
  clientMutationId: string;
  operation: string;
  entityType: string;
  entityId?: string;
  payload: Record<string, unknown>;
}

interface Outcome {
  status: "APPLIED" | "CONFLICT" | "REJECTED";
  data?: unknown;
  error?: string;
}

function fingerprint({ operation, entityType, entityId, payload }: PushMutation) {
  const json = JSON.stringify([operation, entityType, entityId ?? null, payload], (_, value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return value;
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]));
  });
  return createHash("sha256").update(json).digest("hex");
}

function parseOccurrenceDate(value: unknown): Date | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new TaskDomainError("Occurrence date is invalid");
  const calendarDay = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (calendarDay) {
    const [, year, month, day] = calendarDay;
    const parsed = new Date(Number(year), Number(month) - 1, Number(day));
    if (parsed.getFullYear() !== Number(year) || parsed.getMonth() !== Number(month) - 1 || parsed.getDate() !== Number(day)) {
      throw new TaskDomainError("Occurrence date is invalid");
    }
    return parsed;
  }
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime())) throw new TaskDomainError("Occurrence date is invalid");
  return parsed;
}

async function apply(tx: Prisma.TransactionClient, userId: string, m: PushMutation) {
  const p = m.payload;
  if (m.entityType !== "TASK" || !p || typeof p !== "object" || Array.isArray(p)) {
    throw new TaskDomainError("Invalid task mutation");
  }
  const payloadId = m.operation === "CREATE_TASK" ? p.id : p.taskId;
  if (m.entityId && payloadId && m.entityId !== payloadId) throw new TaskDomainError("Task IDs disagree");
  const id = m.entityId ?? payloadId;
  if (typeof id !== "string" || !id.length) throw new TaskDomainError("A stable task ID is required");
  if (m.operation === "CREATE_TASK") {
    if (typeof p.title !== "string") throw new TaskDomainError("A title is required");
    if (p.templateId) throw new TaskDomainError("Weekly instances are created through completion");
    if (p.pasteTimeZone !== undefined && (p.type === "DAILY" || p.type === "WEEKLY")) {
      const start = new Date(String(p.plannedStartTime));
      const end = new Date(String(p.plannedEndTime));
      if (!(start < end)) throw new TaskDomainError("The pasted task has an invalid time range.");
      const tasks = await tx.task.findMany({
        where: { userId, plannedStartTime: { not: null }, plannedEndTime: { not: null },
          OR: [{ type: "WEEKLY" }, { type: "DAILY", ...(p.type === "DAILY" && {
            plannedStartTime: { lt: end }, plannedEndTime: { gt: start },
          }) }] },
        select: { id: true, title: true, type: true, repeatDays: true, plannedStartTime: true, plannedEndTime: true },
      });
      const conflict = pasteScheduleConflict(p, tasks);
      if (conflict) throw new TaskDomainError(conflict);
    }
    return createTaskForUser(userId, { ...p, id } as CreateTaskInput, tx,
      typeof p.timeZone === "string" ? p.timeZone : undefined);
  }
  if (p.expectedVersion !== undefined) {
    const task = await tx.task.findFirst({ where: { id, userId } });
    if (!task) throw new TaskNotFoundError(id);
    if (task.version !== p.expectedVersion) throw new VersionConflictError(task);
  }
  if (p.count !== undefined && (!Number.isSafeInteger(p.count) || Number(p.count) < 1)) {
    throw new TaskDomainError("Count must be a positive integer");
  }
  switch (m.operation) {
    case "UPDATE_TASK": return updateTaskForUser(userId, { ...p, taskId: id } as UpdateTaskInput, tx);
    case "DELETE_TASK": return deleteTaskForUser(userId, id, tx,
      typeof p.timeZone === "string" ? p.timeZone : undefined);
    case "COMPLETE_TASK": return completeTaskForUser(userId, id, {
      count: p.count as number | undefined, durationMet: p.durationMet === true,
      instanceId: typeof p.instanceId === "string" && p.instanceId.startsWith("local_") ? p.instanceId : undefined,
      timeZone: typeof p.timeZone === "string" ? p.timeZone : undefined,
    }, tx);
    case "UNCOMPLETE_TASK": return uncompleteTaskForUser(userId, id, p.count as number | undefined, tx);
    case "SKIP_HABIT_OCCURRENCE":
    case "RESTORE_HABIT_OCCURRENCE": {
      if (typeof p.instanceId !== "string" || !p.instanceId.startsWith("local_")) throw new TaskDomainError("A stable occurrence ID is required");
      const skip = m.operation === "SKIP_HABIT_OCCURRENCE";
      if (p.skipped !== skip) throw new TaskDomainError("Occurrence action does not match its operation");
      const scheduledDate = parseOccurrenceDate(p.scheduledDate);
      const timeZone = typeof p.timeZone === "string" ? p.timeZone : undefined;
      return setHabitOccurrenceSkippedForUser(userId, id, skip, p.instanceId,
        typeof p.expectedVersion === "number" ? p.expectedVersion : undefined, scheduledDate, tx, timeZone);
    }
    default: throw new TaskDomainError("Unknown operation");
  }
}

export function processTaskMutation(userId: string, mutation: PushMutation): Promise<Outcome> {
  const { clientMutationId, operation, entityType, entityId } = mutation;
  const digest = fingerprint(mutation);
  return withTaskTransaction(userId, async tx => {
    const prior = await tx.syncMutation.findUnique({
      where: { userId_clientMutationId: { userId, clientMutationId } },
    });
    if (prior) {
      const receipt = prior.responseJson as { digest?: string; outcome?: Outcome } | null;
      if (!receipt?.digest) return { status: "REJECTED", error: "Legacy receipt requires review" };
      if (digest !== receipt.digest) return { status: "REJECTED", error: "Mutation ID already used with different arguments" };
      if (!receipt.outcome) throw new Error("Incomplete mutation receipt");
      return receipt.outcome;
    }

    let outcome: Outcome;
    await tx.$executeRaw`SAVEPOINT task_operation`;
    try {
      outcome = { status: "APPLIED", data: await apply(tx, userId, mutation) };
    } catch (error) {
      await tx.$executeRaw`ROLLBACK TO SAVEPOINT task_operation`;
      if (error instanceof VersionConflictError) {
        outcome = { status: "CONFLICT", error: error.message, data: { serverTask: error.serverTask } };
      } else if (error instanceof TaskDomainError || error instanceof TaskNotFoundError) {
        outcome = { status: "REJECTED", error: error.message };
      } else if (error instanceof Error && (error.name === "PrismaClientValidationError" ||
          ("code" in error && error.code === "P2002"))) {
        outcome = { status: "REJECTED", error: "Invalid task values or task ID already in use" };
      } else throw error;
    }

    await tx.syncMutation.create({ data: { userId, clientMutationId, operation, entityType,
      entityId, status: outcome.status, responseJson: JSON.parse(JSON.stringify({ digest, outcome })) } });
    return outcome;
  });
}
