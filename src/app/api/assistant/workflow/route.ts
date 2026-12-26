import { activeDeviceLostResponse, withActiveDeviceWrite } from "@/lib/activeDeviceRequest";
import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "@/lib/api";
import { prisma } from "@/lib/db";
import { getSavedAssistantWorkflowPlan, transitionAssistantWorkflow } from "@/lib/assistant/workflow";
import { MAX_TIMETABLE_PERIODS, timetableTasks } from "@/lib/assistant/timetable";
import { readBackgroundAnswer } from "@/lib/assistant/backgroundAnswerRecovery";
import { CONFIRMED_ASSISTANT_ACTION_TOOLS } from "@/lib/assistant/operationReceipt";

const COMMITTED_TOOLS = new Set<string>(CONFIRMED_ASSISTANT_ACTION_TOOLS);
const CHANGE_KINDS = new Set(["create", "update", "delete", "undo_progress", "timetable"]);
const CHANGE_INPUT_FIELDS = new Set(["taskId", "type", "title", "description", "tier", "category", "venue", "start", "end",
  "scheduledDate", "plannedStartTime", "plannedEndTime", "deadline", "allocatedDuration", "repeatDays"]);

function safeChanges(value: unknown): Array<{ kind: string; title: string; input: Record<string, unknown>; count?: number }> {
  if (!Array.isArray(value)) return [];
  return value.slice(0, MAX_TIMETABLE_PERIODS).flatMap(item => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return [];
    const change = item as Record<string, unknown>;
    if (typeof change.kind !== "string" || !CHANGE_KINDS.has(change.kind) || typeof change.title !== "string") return [];
    const input = change.input && typeof change.input === "object" && !Array.isArray(change.input)
      ? change.input as Record<string, unknown> : {};
    const safeInput = Object.fromEntries(Object.entries(input).filter(([key, field]) => CHANGE_INPUT_FIELDS.has(key) &&
      (typeof field === "string" || typeof field === "number" || typeof field === "boolean"))
      .map(([key, field]) => [key, typeof field === "string" ? field.slice(0, 500) : field]));
    return [{ kind: change.kind, title: change.title.slice(0, 250), input: safeInput,
      ...(typeof change.count === "number" && Number.isFinite(change.count) ? { count: change.count } : {}) }];
  });
}

function jsonRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function confirmedOperation(row: { toolName: string; resultJson: unknown }) {
  if (COMMITTED_TOOLS.has(row.toolName)) return true;
  return row.toolName.startsWith("assistant_device_") && jsonRecord(row.resultJson)?.accepted === true;
}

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
    const workflow = await prisma.assistantWorkflow.findUnique({
      where: { userId_requestId: { userId: auth.user.id, requestId } },
      select: { id: true, status: true, createdAt: true, updatedAt: true, outcomeJson: true },
    });
    if (!workflow) return NextResponse.json({ error: "No saved workflow exists for this request." }, { status: 404, headers: { "Cache-Control": "private, no-store" } });
    if (req.nextUrl.searchParams.get("view") === "background-answer") {
      const answer = readBackgroundAnswer(workflow.outcomeJson, workflow.status, requestId, Date.now());
      return NextResponse.json(answer ? { ...answer, workflowId: workflow.id, status: "COMPLETED" } : { error: "No recoverable background text answer." },
        { status: answer ? 200 : 404, headers: { "Cache-Control": "private, no-store" } });
    }
    if (req.nextUrl.searchParams.get("view") === "delivery") {
      const summary = jsonRecord(workflow.outcomeJson);
      const issue = typeof summary?.issue === "string" && /^[a-z0-9-]{1,80}$/.test(summary.issue) ? summary.issue : null;
      return NextResponse.json({ workflowId: workflow.id, status: workflow.status, issue }, { headers: { "Cache-Control": "no-store" } });
    }
    const operations = await prisma.assistantActionLog.findMany({ where: { userId: auth.user.id, workflowId: workflow.id },
      orderBy: { createdAt: "asc" }, select: { id: true, toolName: true, operationId: true, createdAt: true, argsJson: true, resultJson: true } });
    const steps = await prisma.assistantWorkflowStep.findMany({ where: { workflowId: workflow.id }, orderBy: { ordinal: "asc" },
      select: { id: true, ordinal: true, operationId: true, capabilityId: true, state: true, receiptId: true, errorCode: true, createdAt: true, completedAt: true } });
    const pending = operations.some(row => row.toolName === "pending_approval" || row.toolName === "pending_timetable");
    const committed = operations.some(confirmedOperation);
    const hasLegacyUncertainFailure = workflow.status === "FAILED" && steps.some(step =>
      step.state === "FAILED" && step.errorCode === "no_action_receipt_after_timeout");
    if ((["EXECUTING", "OUTCOME_UNKNOWN", "CANCEL_REQUESTED"].includes(workflow.status) || hasLegacyUncertainFailure) &&
      Date.now() - workflow.updatedAt.getTime() > 90_000) {
      for (const step of steps.filter(item => item.state === "RUNNING" || item.state === "OUTCOME_UNKNOWN" ||
        (item.state === "FAILED" && item.errorCode === "no_action_receipt_after_timeout") ||
        (item.state === "WAITING_DEVICE" && item.errorCode?.startsWith("device_claim:")))) {
        const operation = operations.find(row => row.operationId && row.operationId === step.operationId);
        const state = operation?.toolName.startsWith("pending_") ? "WAITING_APPROVAL"
          : operation && confirmedOperation(operation) ? "COMPLETED"
            : step.state === "WAITING_DEVICE" && step.errorCode?.startsWith("device_claim:") ? "WAITING_DEVICE" : "OUTCOME_UNKNOWN";
        const errorCode = state === "OUTCOME_UNKNOWN" ? "outcome_unknown_after_timeout"
          : state === "WAITING_DEVICE" ? step.errorCode : null;
        if (step.state === state && step.receiptId === operation?.id && step.errorCode === errorCode) continue;
        await withActiveDeviceWrite(auth.user.id, async tx => {
          const changed = await tx.assistantWorkflowStep.updateMany({
            where: { id: step.id, workflowId: workflow.id, state: step.state, errorCode: step.errorCode, receiptId: step.receiptId },
            data: { state, receiptId: operation?.id, errorCode, completedAt: new Date() },
          });
          if (changed.count) await tx.assistantWorkflowEvent.create({ data: { workflowId: workflow.id, state,
            code: "recovered_stalled_workflow_step", detailsJson: { stepId: step.id, state } } });
        });
      }
      const reconciledSteps = await prisma.assistantWorkflowStep.findMany({ where: { workflowId: workflow.id },
        select: { state: true, errorCode: true } });
      const savedPlan = await getSavedAssistantWorkflowPlan(auth.user.id, workflow.id);
      const planRecord = jsonRecord(savedPlan?.plan);
      const planSteps = planRecord?.steps;
      const planIds = Array.isArray(planSteps) ? planSteps.flatMap(step => {
        const record = jsonRecord(step);
        return typeof record?.id === "string" ? [record.id] : [];
      }) : [];
      const completedPlanIds = new Set(savedPlan?.completedStepIds ?? []);
      const invalidSavedPlan = !Array.isArray(planSteps) || planSteps.length < 1 || planSteps.length > 8 ||
        planIds.length !== planSteps.length || new Set(planIds).size !== planIds.length;
      const incompletePlan = Boolean(savedPlan) && (invalidSavedPlan || planIds.some(id => !completedPlanIds.has(id)));
      const deviceClaimPending = reconciledSteps.some(item => item.state === "WAITING_DEVICE" && item.errorCode?.startsWith("device_claim:"));
      const deviceReceiptUnknown = operations.some(row => row.toolName.startsWith("assistant_device_") &&
        jsonRecord(row.resultJson)?.outcomeUnknown === true);
      const uncertain = deviceClaimPending || deviceReceiptUnknown || reconciledSteps.some(item =>
        item.state === "RUNNING" || item.state === "OUTCOME_UNKNOWN");
      const recoveredState = uncertain
        ? committed ? "PARTIALLY_COMMITTED" : "OUTCOME_UNKNOWN"
        : workflow.status === "CANCEL_REQUESTED"
          ? committed && (pending || incompletePlan) ? "PARTIALLY_COMMITTED" : committed ? "COMMITTED" : "CANCELLED"
          : pending && committed ? "PARTIALLY_COMMITTED"
            : pending ? "AWAITING_APPROVAL"
              : incompletePlan ? committed ? "PARTIALLY_COMMITTED" : "FAILED"
                : committed ? "COMMITTED" : "FAILED";
      await transitionAssistantWorkflow(auth.user.id, workflow.id, recoveredState,
        uncertain ? committed ? "recovered_partial_with_uncertain_step" : "recovered_uncertain_without_action_receipt"
          : pending && committed ? "recovered_partial_with_pending_approval" : pending ? "recovered_pending_approval"
            : incompletePlan ? "recovered_incomplete_plan" : committed ? "recovered_commit_receipt" : "recovered_without_action_receipt",
        { operationCount: operations.length, ...(incompletePlan && { incompletePlan: true }) });
    }
    const current = await prisma.assistantWorkflow.findFirst({ where: { id: workflow.id, userId: auth.user.id },
      select: { status: true, updatedAt: true, events: { select: { state: true, code: true, createdAt: true }, orderBy: { createdAt: "asc" } } } });
    const currentSteps = await prisma.assistantWorkflowStep.findMany({ where: { workflowId: workflow.id }, orderBy: { ordinal: "asc" },
      select: { ordinal: true, capabilityId: true, state: true, receiptId: true, errorCode: true, createdAt: true, completedAt: true } });
    const approvals: Array<{ approvalId: string; changes: Array<{ kind: string; title: string; input: Record<string, unknown>; count?: number }> }> = [];
    for (const row of operations) {
      try {
        if (row.toolName === "pending_timetable") {
          const tasks = timetableTasks(row.argsJson);
          approvals.push({ approvalId: row.id, changes: tasks.map(task => ({ kind: "timetable", title: task.title,
            input: { type: task.type, tier: task.tier, venue: task.venue, start: task.plannedStartTime, end: task.plannedEndTime } })) });
        } else if (row.toolName === "pending_approval" && row.argsJson && typeof row.argsJson === "object" && !Array.isArray(row.argsJson)) {
          const proposal = row.argsJson as { changes?: unknown };
          if (Array.isArray(proposal.changes)) approvals.push({ approvalId: row.id, changes: safeChanges(proposal.changes) });
        }
      } catch { /* Invalid saved proposals are omitted; they cannot be approved from this projection. */ }
    }
    return NextResponse.json({ workflowId: workflow.id, status: current?.status ?? workflow.status,
      createdAt: workflow.createdAt.toISOString(), updatedAt: (current?.updatedAt ?? workflow.updatedAt).toISOString(),
      operations: operations.map(row => ({ tool: row.toolName, operationId: row.operationId,
         state: row.toolName.startsWith("pending_") ? "approval_pending" : confirmedOperation(row) ? "committed" : "recorded",
        createdAt: row.createdAt.toISOString() })),
      steps: currentSteps.map(step => ({ ...step,
        ...(step.errorCode?.startsWith("device_claim:") ? { errorCode: "device_action_in_progress" } : {}),
        createdAt: step.createdAt.toISOString(), completedAt: step.completedAt?.toISOString() ?? null })),
      approvals,
      events: (current?.events ?? []).map(event => ({ state: event.state, code: event.code, createdAt: event.createdAt.toISOString() })),
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const lost = activeDeviceLostResponse(error);
    if (lost) return lost;
    return NextResponse.json({ error: "Assistant workflow status is temporarily unavailable." }, { status: 503 });
  }
}
