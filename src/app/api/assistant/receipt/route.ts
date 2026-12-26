import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "@/lib/api";
import { prisma } from "@/lib/db";
import { approvedChangeReceipt, approvedTimetableReceipt, CONFIRMED_ASSISTANT_ACTION_TOOLS } from "@/lib/assistant/operationReceipt";

export async function GET(req: NextRequest) {
  const auth = await requireUser().catch(() => null);
  if (!auth) return NextResponse.json({ error: "Karma could not check your session." }, { status: 503 });
  if (auth.error) return auth.error;
  if (req.headers.get("X-Karma-Account") !== auth.user.id) {
    return NextResponse.json({ error: "Session account changed. Sign in again." }, { status: 403 });
  }
  const requestId = req.nextUrl.searchParams.get("requestId") ?? "";
  if (!/^[a-zA-Z0-9_-]{8,100}$/.test(requestId)) {
    return NextResponse.json({ error: "Assistant request ID is invalid." }, { status: 400 });
  }
  try {
    const logs = await prisma.assistantActionLog.findMany({
      // A pending approval row has a request ID but is not a committed write.
      // Only report receipts whose mutation actually completed.
      where: { userId: auth.user.id, requestId, toolName: { in: [...CONFIRMED_ASSISTANT_ACTION_TOOLS] } },
      orderBy: { createdAt: "asc" },
      select: { toolName: true, argsJson: true, resultJson: true, createdAt: true },
    });
    const actions = logs.map(log => {
      const result = log.resultJson && typeof log.resultJson === "object" && !Array.isArray(log.resultJson)
        ? log.resultJson as Record<string, unknown> : {};
      const task = result.task && typeof result.task === "object" && !Array.isArray(result.task)
        ? result.task as Record<string, unknown> : {};
      return {
        tool: log.toolName,
        title: typeof result.title === "string" ? result.title : typeof task.title === "string" ? task.title : null,
        taskId: typeof result.id === "string" ? result.id : typeof task.id === "string" ? task.id : null,
        changes: log.toolName === "approved" ? approvedChangeReceipt(log.argsJson)
          : log.toolName === "approved_timetable" ? approvedTimetableReceipt(log.argsJson) : [],
        savedAt: log.createdAt.toISOString(),
      };
    });
    return NextResponse.json({ confirmed: actions.length > 0, actions }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "Action receipts are temporarily unavailable." }, { status: 503 });
  }
}
