import { activeDeviceLostResponse } from "@/lib/activeDeviceRequest";
import { NextResponse } from "next/server";
import { requireUser } from "@/lib/api";
import { approveChanges } from "@/lib/assistant/approval";
import { TaskDomainError } from "@/lib/services/taskService";
import { prisma } from "@/lib/db";
import { getSavedAssistantWorkflowPlan, transitionAssistantWorkflow } from "@/lib/assistant/workflow";
import { resumeApprovedAssistantWorkflow } from "@/lib/assistant/workflowResume";

export async function POST(request: Request) {
  const auth = await requireUser().catch(() => null);
  if (!auth) return NextResponse.json({ error: "Karma could not check your session. Try Approve changes again." }, { status: 503 });
  if (auth.error) return auth.error;
  if (request.headers.get("X-Karma-Account") !== auth.user.id) {
    return NextResponse.json({ error: "Session account changed. Sign in again to continue." }, { status: 403 });
  }
  if (request.headers.get("X-Karma-Approval") !== "user") {
    return NextResponse.json({ error: "Use the approval control" }, { status: 403 });
  }
  const body = await request.json().catch(() => null);
  if (typeof body?.approvalId !== "string") return NextResponse.json({ error: "Missing approval" }, { status: 400 });
  try {
    const result = await approveChanges(auth.user.id, body.approvalId);
    const proposal = await prisma.assistantActionLog.findFirst({ where: { id: body.approvalId, userId: auth.user.id }, select: { workflowId: true } });
    const workflow = proposal?.workflowId ? await prisma.assistantWorkflow.findFirst({ where: { id: proposal.workflowId, userId: auth.user.id }, select: { status: true } }) : null;
    const savedPlan = proposal?.workflowId && workflow?.status === "AUTHORIZED"
      ? await getSavedAssistantWorkflowPlan(auth.user.id, proposal.workflowId) : null;
    const routineScene = savedPlan?.scene && typeof savedPlan.scene === "object" && !Array.isArray(savedPlan.scene)
      ? savedPlan.scene as Record<string, unknown> : null;
    const routineContinuation = routineScene?.source === "saved_routine" && typeof routineScene.routineId === "string" &&
      typeof routineScene.routineVersion === "number" && typeof routineScene.routineRunId === "string" && typeof routineScene.requestId === "string"
      ? { routineId: routineScene.routineId, routineVersion: routineScene.routineVersion,
        runId: routineScene.routineRunId, requestId: routineScene.requestId } : null;
    const continuation = proposal?.workflowId && workflow?.status === "AUTHORIZED" && !routineContinuation
      ? await resumeApprovedAssistantWorkflow(auth.user.id, proposal.workflowId, request.signal) : null;
    return NextResponse.json({ ...result, ...(continuation && { continuation }), ...(routineContinuation && { routineContinuation }) });
  } catch (error) {
    const lost = activeDeviceLostResponse(error);
    if (lost) return lost;
    if (error instanceof TaskDomainError && error.code === "LEASE_LOST") {
      return NextResponse.json({ code: "LEASE_LOST", error: error.message }, { status: 409 });
    }
    if (error instanceof TaskDomainError && error.status === 409) {
      const proposal = await prisma.assistantActionLog.findFirst({ where: { id: body.approvalId, userId: auth.user.id },
        select: { workflowId: true } }).catch(() => null);
      if (proposal?.workflowId) await transitionAssistantWorkflow(auth.user.id, proposal.workflowId, "CONFLICT", "approval_revalidation_failed").catch(() => false);
    }
    if (error instanceof TaskDomainError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error("Assistant approval failed", error);
    return NextResponse.json({ error: "Karma could not confirm the approval. Try Approve changes again." }, { status: 503 });
  }
}
