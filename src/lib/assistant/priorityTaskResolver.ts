import { prisma } from "@/lib/db";
import { selectHighestPriorityTask } from "./routinePolicy";

/** Shared, account-scoped resolver used by saved routines and one-off plans. */
export async function resolveHighestPriorityTaskForUser(userId: string) {
  const tasks = await prisma.task.findMany({ where: { userId, isCompleted: false, isSkipped: false,
    completedFrequency: { lt: prisma.task.fields.frequency }, type: { in: ["DAILY", "BACKLOG"] } },
    orderBy: [{ tier: "asc" }, { deadline: "asc" }, { scheduledDate: "asc" }, { plannedDate: "asc" }, { id: "asc" }], take: 500,
    select: { id: true, title: true, description: true, venue: true, type: true, tier: true, category: true,
      frequency: true, completedFrequency: true, deadline: true, scheduledDate: true, plannedStartTime: true,
      plannedEndTime: true, deadlineTime: true, allocatedDuration: true, isCompleted: true, isSkipped: true } });
  const task = selectHighestPriorityTask(tasks);
  return { task, resolution: task ? "highest_priority_unfinished" : "no_unfinished_tasks",
    resolvedAt: new Date().toISOString(), candidatesChecked: tasks.length };
}
