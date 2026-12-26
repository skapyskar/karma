import { NextResponse } from "next/server";
import { requireUser } from "@/lib/api";
import {
  TaskDomainError,
  TaskNotFoundError,
  uncompleteTaskForUser,
} from "@/lib/services/taskService";

export async function POST(request: Request) {
  try {
    const { user, error } = await requireUser();
    if (error) return error;

    const body = await request.json();
    const { taskId, count } = body;
    if (!taskId) {
      return NextResponse.json({ error: "Task ID required" }, { status: 400 });
    }

    const result = await uncompleteTaskForUser(
      user.id,
      taskId,
      typeof count === "number" ? count : 1
    );

    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof TaskNotFoundError) {
      return NextResponse.json({ error: "Task not found" }, { status: 404 });
    }
    if (err instanceof TaskDomainError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error("Uncomplete task error:", err);
    return NextResponse.json({ error: "Failed to uncomplete task" }, { status: 500 });
  }
}
