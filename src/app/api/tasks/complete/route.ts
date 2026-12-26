import { NextResponse } from "next/server";
import { requireUser } from "@/lib/api";
import {
  completeTaskForUser,
  TaskDomainError,
  TaskNotFoundError,
} from "@/lib/services/taskService";

export async function POST(request: Request) {
  try {
    const { user, error } = await requireUser();
    if (error) return error;

    const body = await request.json();
    const { taskId, durationMet, count, timeZone } = body;
    if (!taskId) {
      return NextResponse.json({ error: "Task ID required" }, { status: 400 });
    }

    const result = await completeTaskForUser(user.id, taskId, {
      durationMet: !!durationMet,
      count: typeof count === "number" ? count : undefined,
      timeZone: typeof timeZone === "string" ? timeZone : undefined,
    });

    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof TaskNotFoundError) {
      return NextResponse.json({ error: "Task not found" }, { status: 404 });
    }
    if (err instanceof TaskDomainError) {
      return NextResponse.json(
        { error: err.message, ...(err.code === "ALREADY_COMPLETED" ? { alreadyCompleted: true } : {}) },
        { status: err.status }
      );
    }
    console.error("Complete task error:", err);
    return NextResponse.json({ error: "Failed to complete task" }, { status: 500 });
  }
}
