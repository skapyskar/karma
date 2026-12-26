import { NextResponse } from "next/server";
import { requireUser } from "@/lib/api";
import { deleteTaskForUser, TaskDomainError } from "@/lib/services/taskService";

export async function DELETE(request: Request) {
  try {
    const { user, error } = await requireUser();
    if (error) return error;

    const body = await request.json();
    const { taskId, timeZone } = body;
    if (!taskId) {
      return NextResponse.json({ error: "Task ID required" }, { status: 400 });
    }

    const res = await deleteTaskForUser(user.id, taskId, undefined,
      typeof timeZone === "string" ? timeZone : undefined);
    if (!res.deleted) {
      return NextResponse.json({ error: "Task not found" }, { status: 404 });
    }

    return NextResponse.json({ success: true });
  } catch (err) {
    if (err instanceof TaskDomainError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.status });
    }
    console.error("Delete task error:", err);
    return NextResponse.json({ error: "Failed to delete task" }, { status: 500 });
  }
}
