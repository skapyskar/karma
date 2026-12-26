import { NextResponse } from "next/server";
import { requireUser } from "@/lib/api";
import {
  TaskDomainError,
  TaskNotFoundError,
  updateTaskForUser,
  VersionConflictError,
} from "@/lib/services/taskService";
import { TaskTier, Category, TaskType } from "../../../../../prisma/generated/enums";

const TIERS = Object.values(TaskTier);
const CATEGORIES = Object.values(Category);
const TYPES = Object.values(TaskType);

export async function PATCH(request: Request) {
  try {
    const { user, error } = await requireUser();
    if (error) return error;

    const body = await request.json();
    const { taskId, type, scheduledDate, plannedDate, deadline, tier, category, deadlineTime, allocatedDuration, expectedVersion } = body;

    if (!taskId) {
      return NextResponse.json({ error: "Task ID required" }, { status: 400 });
    }

    const task = await updateTaskForUser(user.id, {
      taskId,
      expectedVersion: typeof expectedVersion === "number" ? expectedVersion : undefined,
      title: typeof body.title === "string" ? body.title : undefined,
      venue: body.venue,
      type: type && TYPES.includes(type) ? type : undefined,
      tier: tier && TIERS.includes(tier) ? tier : undefined,
      category: category && CATEGORIES.includes(category) ? category : undefined,
      plannedDate,
      scheduledDate,
      deadline,
      deadlineTime,
      allocatedDuration,
      frequency: body.frequency,
      timeZone: typeof body.timeZone === "string" ? body.timeZone : undefined,
    });

    return NextResponse.json({ success: true, task });
  } catch (err) {
    if (err instanceof TaskDomainError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.status });
    }
    if (err instanceof TaskNotFoundError) {
      return NextResponse.json({ error: "Task not found" }, { status: 404 });
    }
    if (err instanceof VersionConflictError) {
      return NextResponse.json(
        { error: err.message, serverTask: err.serverTask },
        { status: 409 }
      );
    }
    console.error("Update task error:", err);
    return NextResponse.json({ error: "Failed to update task" }, { status: 500 });
  }
}
