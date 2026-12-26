import { prisma } from "@/lib/db";
import type { Prisma } from "../../../prisma/generated/client";
import { reminderRequestMatches, reminderTimeAllowed, validReminderCreate } from "./reminderPolicy";

export class ReminderCreateError extends Error {
  constructor(message: string, readonly status: 400 | 404 | 409) { super(message); }
}

/** Create/replay a reminder with the same account, horizon and request-ID rules as the authenticated API. */
export async function createReminderForUser(
  userId: string,
  input: unknown,
  client: Pick<Prisma.TransactionClient, "task" | "reminder"> = prisma,
) {
  if (!validReminderCreate(input)) throw new ReminderCreateError("Enter a title, future time, timezone, and request ID.", 400);
  if (!reminderTimeAllowed(input.scheduledAt)) throw new ReminderCreateError("Choose a reminder time within the next year.", 400);
  try { new Intl.DateTimeFormat("en", { timeZone: input.timeZone }).format(new Date(input.scheduledAt)); }
  catch { throw new ReminderCreateError("Choose a valid timezone.", 400); }
  if (input.taskId) {
    const task = await client.task.findFirst({ where: { id: input.taskId, userId }, select: { id: true } });
    if (!task) throw new ReminderCreateError("That task is not available in this account.", 404);
  }
  const where = { userId_clientRequestId: { userId, clientRequestId: input.clientRequestId } };
  const select = { id: true, title: true, scheduledAt: true, timeZone: true, taskId: true, status: true, repeatDays: true } as const;
  const existing = await client.reminder.findUnique({ where, select });
  if (existing) {
    if (!reminderRequestMatches(existing, input)) throw new ReminderCreateError("This reminder request ID was already used for different details.", 409);
    return { reminder: existing, reused: true };
  }
  const reminder = await client.reminder.upsert({
    where,
    create: { userId, clientRequestId: input.clientRequestId, title: input.title.trim(), scheduledAt: new Date(input.scheduledAt),
      timeZone: input.timeZone, taskId: input.taskId, repeatDays: input.repeatDays },
    update: {}, select,
  });
  if (!reminderRequestMatches(reminder, input)) throw new ReminderCreateError("This reminder request ID was already used for different details.", 409);
  return { reminder, reused: false };
}

/** Read the authenticated account's active reminder records for APIs and assistant tools. */
export function findActiveRemindersForUser(userId: string) {
  return prisma.reminder.findMany({
    where: { userId, status: { in: ["PENDING_DELIVERY", "SCHEDULED", "FAILED"] } },
    select: {
      id: true,
      title: true,
      scheduledAt: true,
      timeZone: true,
      status: true,
      taskId: true,
      repeatDays: true,
      deliveries: {
        select: {
          deviceId: true,
          notificationId: true,
          notificationIds: true,
          status: true,
          scheduledAt: true,
          lastAction: true,
          lastActionAt: true,
          snoozedUntil: true,
        },
      },
    },
    orderBy: { scheduledAt: "asc" },
    take: 100,
  });
}

/** Exact account-bound evidence lookup; never creates or updates a reminder. */
export function findReminderByRequestId(userId: string, clientRequestId: string) {
  return prisma.reminder.findUnique({
    where: { userId_clientRequestId: { userId, clientRequestId } },
    select: { id: true, clientRequestId: true, title: true, scheduledAt: true, timeZone: true, taskId: true, repeatDays: true, status: true,
      deliveries: { select: { deviceId: true, notificationId: true, notificationIds: true, status: true } } },
  });
}
