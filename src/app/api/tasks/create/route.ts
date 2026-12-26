import { NextResponse } from "next/server";
import { requireUser } from "@/lib/api";
import { createTaskForUser, TaskDomainError } from "@/lib/services/taskService";
import { TaskTier, Category, TaskType } from "../../../../../prisma/generated/enums";

const TIERS = Object.values(TaskTier);
const CATEGORIES = Object.values(Category);
const TYPES = Object.values(TaskType);

export async function POST(request: Request) {
  try {
    const { user, error } = await requireUser();
    if (error) return error;

    const body = await request.json();
    const { title, type, deadline, scheduledDate, repeatDays, deadlineTime, allocatedDuration } = body;

    if (!title?.trim() || !type || !TYPES.includes(type)) {
      return NextResponse.json({ error: "Title and a valid type are required" }, { status: 400 });
    }

    const task = await createTaskForUser(user.id, {
      id: typeof body.id === "string" ? body.id : undefined,
      title,
      venue: body.venue,
      type,
      tier: TIERS.includes(body.tier) ? body.tier : "C",
      category: CATEGORIES.includes(body.category) ? body.category : "LIFE",
      deadline,
      scheduledDate,
      repeatDays,
      deadlineTime,
      allocatedDuration,
      frequency: body.frequency,
    }, undefined, typeof body.timeZone === "string" ? body.timeZone : undefined);

    return NextResponse.json({ success: true, task });
  } catch (err) {
    if (err instanceof TaskDomainError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error("Create task error:", err);
    return NextResponse.json({ error: "Failed to create task" }, { status: 500 });
  }
}
