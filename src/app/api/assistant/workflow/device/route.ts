import { activeDeviceLostResponse, withActiveDeviceWrite } from "@/lib/activeDeviceRequest";
import { NextRequest, NextResponse } from "next/server";
import type { AssistantContextDomain } from "@/lib/assistant/contextPolicy";
import { requireUser } from "@/lib/api";
import { prisma } from "@/lib/db";
import { checkRateLimit } from "@/lib/rate-limit";
import { ASSISTANT_CAPABILITIES } from "@/lib/assistant/tools";
import { routineCapabilities } from "@/lib/assistant/routinePolicy";
import { capabilityAvailableInContext } from "@/lib/assistant/capabilityRegistry";
import { getSavedAssistantWorkflowPlan, claimAssistantDeviceStep, transitionAssistantWorkflow } from "@/lib/assistant/workflow";
import { validateWorkflowPlan, workflowPlanFingerprint } from "@/lib/assistant/workflowPlan";
import { assistantOperationFingerprint } from "@/lib/assistant/operationReceipt";
import { parseRoutineDeviceAction, validRoutineDeviceReceipt, validRoutineDeviceReceiptForAction } from "@/lib/assistant/routineDeviceAction";
import { resumeApprovedAssistantWorkflow } from "@/lib/assistant/workflowResume";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
const stableJson = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    const object = value as Record<string, unknown>;
    return `{${Object.keys(object).sort().map(key => `${JSON.stringify(key)}:${stableJson(object[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
};
export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  const auth = await requireUser().catch(() => null);
  if (!auth) return json({ error: "Karma could not check your session." }, 503);
  if (auth.error) return auth.error;
  try {
  if (req.headers.get("X-Karma-Account") !== auth.user.id) return json({ error: "Session account changed. Sign in again." }, 403);
  if (!checkRateLimit(`assistant-workflow-device:${auth.user.id}`, 60, 60_000).allowed) return json({ error: "Too many device receipt requests. Try again shortly." }, 429);
  const length = Number(req.headers.get("content-length"));
  if (Number.isFinite(length) && length > 4096) return json({ error: "Device receipt request is too large." }, 413);
  const rawBody = await req.text().catch(() => "");
  if (new TextEncoder().encode(rawBody).byteLength > 4096) return json({ error: "Device receipt request is too large." }, 413);
  let body: Record<string, unknown> | null = null;
  try {
    const parsed: unknown = JSON.parse(rawBody);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return json({ error: "Device receipt request is invalid." }, 400);
    body = parsed as Record<string, unknown>;
  } catch { return json({ error: "Device receipt request is invalid." }, 400); }
  const requestId = typeof body?.requestId === "string" ? body.requestId : "";
  if (!/^[a-zA-Z0-9_-]{8,100}$/.test(requestId)) return json({ error: "Assistant request ID is invalid." }, 400);
  const workflow = await prisma.assistantWorkflow.findUnique({ where: { userId_requestId: { userId: auth.user.id, requestId } },
    select: { id: true, status: true } });
  if (!workflow) return json({ error: "No saved workflow exists for this request." }, 404);
  const saved = await getSavedAssistantWorkflowPlan(auth.user.id, workflow.id);
  if (!saved) return json({ error: "The saved plan is unavailable." }, 409);
  const capabilities = [...ASSISTANT_CAPABILITIES, ...routineCapabilities(ASSISTANT_CAPABILITIES, { includeWorkflowContinuations: true }).filter(item =>
    item.target === "device" || item.id === "tasks.priority.resolve")];
  const scene = saved.scene as { contextDomains?: AssistantContextDomain[] };
  const validated = validateWorkflowPlan(saved.plan, capabilities,
    capability => capabilityAvailableInContext(capability, scene.contextDomains));
  if (!validated.valid || workflowPlanFingerprint(validated.plan) !== saved.fingerprint) {
    return json({ error: "The saved plan is stale. Request a fresh plan before continuing." }, 409);
  }
  const events = await prisma.assistantWorkflowEvent.findMany({ where: { workflowId: workflow.id, code: "workflow_step_waiting_device" },
    orderBy: { createdAt: "desc" }, take: 8, select: { detailsJson: true } });
  const candidates = events.flatMap(event => {
    const details = event.detailsJson as Record<string, unknown> | null;
    const result = details?.result as Record<string, unknown> | undefined;
    const action = parseRoutineDeviceAction(result?.pendingDeviceAction);
    return action ? [{ stepId: details?.stepId, planStepId: details?.planStepId, action }] : [];
  });
  const requestedActionId = typeof (body?.claimAction as Record<string, unknown> | undefined)?.actionId === "string"
    ? (body!.claimAction as Record<string, unknown>).actionId
    : typeof (body?.deviceReceipt as Record<string, unknown> | undefined)?.actionId === "string"
      ? (body!.deviceReceipt as Record<string, unknown>).actionId : undefined;
  const pending = candidates.find(item => item.action.actionId === requestedActionId) ?? candidates[0];
  if (!pending || typeof pending.planStepId !== "string" || !validated.plan.steps.some(step =>
      step.id === pending.planStepId && step.capabilityId === pending.action.capabilityId &&
      capabilities.some(capability => capability.id === step.capabilityId && capability.target === "device"))) {
    return json({ error: "No matching device step is waiting in this workflow." }, 409);
  }
  const step = await prisma.assistantWorkflowStep.findFirst({ where: { id: pending.stepId as string, workflowId: workflow.id,
    operationId: pending.action.operationId }, select: { id: true, state: true, errorCode: true, inputFingerprint: true } });
  if (!step || step.inputFingerprint !== assistantOperationFingerprint(pending.action.capabilityId, pending.action.input)) {
    return json({ error: "The device step is no longer waiting or its saved input changed." }, 409);
  }

  const submittedReceipt = validRoutineDeviceReceipt(body?.deviceReceipt) ? body.deviceReceipt : null;
  if (submittedReceipt && !validRoutineDeviceReceiptForAction(pending.action, submittedReceipt)) {
    return json({ error: "The device receipt does not confirm the requested device state." }, 409);
  }
  if (step.state === "COMPLETED" || step.state === "OUTCOME_UNKNOWN") {
    const existing = await prisma.assistantActionLog.findUnique({ where: { userId_operationId: {
      userId: auth.user.id, operationId: pending.action.operationId,
    } }, select: { id: true, operationFingerprint: true, resultJson: true } });
    const recorded = existing?.resultJson as Record<string, unknown> | null;
    const sameReceipt = Boolean(submittedReceipt && submittedReceipt.actionId === pending.action.actionId &&
      submittedReceipt.ordinal === pending.action.ordinal && existing?.operationFingerprint === assistantOperationFingerprint(
      capabilities.find(capability => capability.id === pending.action.capabilityId)?.tool.name ?? "", pending.action.input) &&
      (step.state === "COMPLETED" ? recorded?.message === submittedReceipt.message : recorded?.error === submittedReceipt.message) &&
      (step.state !== "COMPLETED" || stableJson(recorded?.state ?? null) === stableJson(submittedReceipt.state ?? null)) &&
      (step.state !== "COMPLETED" || recorded?.appliedSeconds === submittedReceipt.appliedSeconds) &&
      (step.state !== "COMPLETED" || recorded?.previousDurationSeconds === submittedReceipt.previousDurationSeconds) &&
      (step.state === "COMPLETED"
        ? submittedReceipt.success && recorded?.accepted === true
        : !submittedReceipt.success && recorded?.outcomeUnknown === true));
    if (!sameReceipt) return json({ error: "A different receipt was already recorded for this device action." }, 409);
    return json({ status: step.state, receiptId: existing!.id, duplicate: true });
  }
  if (step.state !== "WAITING_DEVICE") return json({ error: "The device step is no longer waiting." }, 409);

  const claim = body?.claimAction && typeof body.claimAction === "object" ? body.claimAction as Record<string, unknown> : null;
  if (claim) {
    if (claim.actionId !== pending.action.actionId || typeof claim.token !== "string" || !UUID.test(claim.token)) {
      return json({ error: "Device claim does not match the pending action." }, 409);
    }
    return await claimAssistantDeviceStep(workflow.id, pending.action.operationId, claim.token)
      ? json({ status: "CLAIMED" }) : json({ error: "Device action was already claimed by another session." }, 409);
  }

  const receipt = submittedReceipt;
  const token = typeof body?.claimToken === "string" ? body.claimToken : "";
  if (!validRoutineDeviceReceipt(receipt) || receipt.actionId !== pending.action.actionId ||
      receipt.ordinal !== pending.action.ordinal || !UUID.test(token) || step.errorCode !== `device_claim:${token}`) {
    return json({ error: "Device receipt does not match the claimed action." }, 409);
  }
  const capability = capabilities.find(item => item.id === pending.action.capabilityId);
  if (!capability || capability.target !== "device") return json({ error: "Device capability is no longer authorized." }, 409);
  const result = receipt.success ? { accepted: true, action: pending.action.input.action ?? pending.action.capabilityId, message: receipt.message,
    ...(receipt.state ? { state: receipt.state } : {}), ...(receipt.appliedSeconds !== undefined ? { appliedSeconds: receipt.appliedSeconds } : {}),
    ...(receipt.previousDurationSeconds !== undefined ? { previousDurationSeconds: receipt.previousDurationSeconds } : {}) }
    : { error: receipt.message, outcomeUnknown: true };
  const state = receipt.success ? "COMPLETED" : "OUTCOME_UNKNOWN";
  let receiptId: string;
  try {
    receiptId = await withActiveDeviceWrite(auth.user.id, async tx => {
      const existing = await tx.assistantActionLog.findUnique({ where: { userId_operationId: {
        userId: auth.user.id, operationId: pending.action.operationId,
      } }, select: { id: true, operationFingerprint: true } });
      const fingerprint = assistantOperationFingerprint(capability.tool.name, pending.action.input);
      if (existing) {
        if (existing.operationFingerprint !== fingerprint) throw new Error("Device operation ID conflicts with a different action.");
        return existing.id;
      }
      const actionLog = await tx.assistantActionLog.create({ data: {
        userId: auth.user.id, requestId, workflowId: workflow.id, operationId: pending.action.operationId,
        operationFingerprint: fingerprint, toolName: `assistant_device_${capability.id}`,
        argsJson: JSON.parse(JSON.stringify(pending.action.input)), resultJson: JSON.parse(JSON.stringify(result)),
      }, select: { id: true } });
      const updated = await tx.assistantWorkflowStep.updateMany({ where: { id: step.id, workflowId: workflow.id,
        operationId: pending.action.operationId, state: "WAITING_DEVICE", errorCode: `device_claim:${token}` },
        data: { state, receiptId: actionLog.id, errorCode: receipt.success ? null : "device_outcome_unknown", completedAt: new Date() } });
      if (!updated.count) throw new Error("Device step changed before its receipt was committed.");
      const started = await tx.assistantWorkflowEvent.findFirst({ where: { workflowId: workflow.id, code: "workflow_step_started",
        detailsJson: { path: ["stepId"], equals: step.id } }, select: { detailsJson: true } });
      const startDetails = started?.detailsJson as Record<string, unknown> | null;
      const planStepId = typeof startDetails?.planStepId === "string" ? startDetails.planStepId : pending.planStepId;
      await tx.assistantWorkflowEvent.create({ data: { workflowId: workflow.id, state, code: "workflow_step_finished",
      detailsJson: JSON.parse(JSON.stringify({ stepId: step.id, planStepId: String(planStepId), receiptId: actionLog.id, result })) } });
      return actionLog.id;
    });
  } catch (error) {
    const lost = activeDeviceLostResponse(error);
    if (lost) return lost;
    return json({ error: "Device receipt could not be committed. Check workflow status before retrying." }, 503);
  }
  if (!receipt.success) {
    await transitionAssistantWorkflow(auth.user.id, workflow.id, "OUTCOME_UNKNOWN", "device_receipt_uncertain", { receiptId }).catch(() => false);
    return json({ status: "OUTCOME_UNKNOWN", receiptId });
  }
  const authorized = await transitionAssistantWorkflow(auth.user.id, workflow.id, "AUTHORIZED", "device_receipt_authorized_continuation", { receiptId });
  if (!authorized) {
    const current = await prisma.assistantWorkflow.findFirst({ where: { id: workflow.id, userId: auth.user.id },
      select: { status: true } });
    if (current?.status === "CANCEL_REQUESTED") {
      const afterReceipt = await getSavedAssistantWorkflowPlan(auth.user.id, workflow.id);
      const completed = new Set(afterReceipt?.completedStepIds ?? []);
      const remainingStepIds = validated.plan.steps.filter(planStep => !completed.has(planStep.id)).map(planStep => planStep.id);
      const finalStatus = remainingStepIds.length ? "PARTIALLY_COMMITTED" : "COMMITTED";
      const finalized = await transitionAssistantWorkflow(auth.user.id, workflow.id, finalStatus,
        "device_effect_confirmed_after_cancel_request", { receiptId, remainingStepIds });
      const actual = finalized ? finalStatus : (await prisma.assistantWorkflow.findFirst({ where: { id: workflow.id,
        userId: auth.user.id }, select: { status: true } }))?.status ?? "OUTCOME_UNKNOWN";
      return json({ status: actual, receiptId, continuation: { resumed: false, reason: "cancellation-requested",
        deviceEffectCommitted: true, remainingStepIds } });
    }
    return json({ status: current?.status ?? "OUTCOME_UNKNOWN", receiptId,
      continuation: { resumed: false, reason: "workflow-no-longer-authorized" } });
  }
  const continuation = await resumeApprovedAssistantWorkflow(auth.user.id, workflow.id);
  const pendingNext = continuation.outcomes?.flatMap(outcome => {
    const action = parseRoutineDeviceAction((outcome.result as Record<string, unknown> | undefined)?.pendingDeviceAction);
    return action ? [action] : [];
  })[0];
  const actualStatus = continuation.status ?? (await prisma.assistantWorkflow.findFirst({ where: { id: workflow.id,
    userId: auth.user.id }, select: { status: true } }))?.status ?? "OUTCOME_UNKNOWN";
  return json({ status: actualStatus, receiptId, continuation, ...(pendingNext && { pendingAction: pendingNext }) });
  } catch (error) {
    const lost = activeDeviceLostResponse(error);
    if (lost) return lost;
    throw error;
  }
}
