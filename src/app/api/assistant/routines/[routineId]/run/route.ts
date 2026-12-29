import { reviewedRoutineIdentity, reviewedRoutineSteps } from "@/lib/assistant/reviewedRoutineSpec";
import { activeDeviceLostResponse, withActiveDeviceWrite } from "@/lib/activeDeviceRequest";
import { NextResponse } from "next/server";
import { createHash, randomUUID } from "node:crypto";
import { requireUser } from "@/lib/api";
import { prisma } from "@/lib/db";
import { checkRateLimit } from "@/lib/rate-limit";
import { ASSISTANT_CAPABILITIES, executeAssistantTool } from "@/lib/assistant/tools";
import { beginAssistantWorkflow, beginAssistantWorkflowStep, claimAssistantDeviceStep, finishAssistantWorkflowStep, retryFailedAssistantWorkflowStep,
  getSavedAssistantWorkflowPlan, saveAssistantWorkflowPlan, transitionAssistantWorkflow, transitionAssistantWorkflowTx } from "@/lib/assistant/workflow";
import { routineCapabilities, routinePreview, validateAssistantRoutine } from "@/lib/assistant/routinePolicy";
import { resolveHighestPriorityTaskForUser } from "@/lib/assistant/priorityTaskResolver";
import { executeValidatedWorkflowPlan, workflowPlanFingerprint } from "@/lib/assistant/workflowPlan";
import { assistantOperationFingerprint } from "@/lib/assistant/operationReceipt";
import { parseRoutineDeviceAction, validRoutineDeviceReceipt, validRoutineDeviceReceiptForAction, type RoutineDeviceReceipt } from "@/lib/assistant/routineDeviceAction";
import { canResumeRoutineRun, canRetryRoutineStep, reconcileInterruptedRoutineStep, routineHasCommittedMutation, routineResumeBlocker } from "@/lib/assistant/routineRecovery";
import type { AssistantContextDomain } from "@/lib/assistant/contextPolicy";

export const runtime = "nodejs";

function json(data: object, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: Request, { params }: { params: Promise<{ routineId: string }> }) {
  const auth = await requireUser().catch(() => null);
  if (!auth) return json({ error: "Karma could not check your session. Try again." }, 503);
  if (auth.error) return auth.error;
  const userId = auth.user.id;
  if (req.headers.get("X-Karma-Account") !== userId) return json({ error: "Session account changed. Sign in again." }, 403);
  if (!checkRateLimit(`assistant-routine-run:${userId}`, 40, 60_000).allowed) return json({ error: "Too many routine requests. Try again shortly." }, 429);
  let body: Record<string, unknown>;
  try {
    const contentLength = Number(req.headers.get("content-length"));
    if (Number.isFinite(contentLength) && contentLength > 2048) return json({ error: "Routine run request is too large." }, 413);
    const reader = req.body?.getReader();
    if (!reader) return json({ error: "Enter a valid routine run request." }, 400);
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 2048) {
        await reader.cancel();
        return json({ error: "Routine run request is too large." }, 413);
      }
      chunks.push(value);
    }
    const combined = new Uint8Array(bytes);
    let offset = 0;
    for (const chunk of chunks) { combined.set(chunk, offset); offset += chunk.byteLength; }
    const raw = new TextDecoder().decode(combined);
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("shape");
    body = parsed as Record<string, unknown>;
  } catch {
    return json({ error: "Enter a valid routine run request." }, 400);
  }
  if (body.confirmed !== true) return json({ error: "Review the routine preview and confirm before running it." }, 409);
  const requestId = typeof body.requestId === "string" ? body.requestId : "";
  const resumeRunId = typeof body.resumeRunId === "string" && body.resumeRunId.length <= 64 ? body.resumeRunId : null;
  if (body.resumeRunId !== undefined && (!resumeRunId || body.resumeConfirmed !== true)) {
    return json({ error: "Confirm the selected routine run before resuming it." }, 409);
  }
  const expectedVersion = Number(body.expectedVersion);
  if (!/^[a-zA-Z0-9_-]{8,48}$/.test(requestId) || !Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
    return json({ error: "Routine version or run request ID is invalid." }, 400);
  }
  const { routineId } = await params;
  let activeRunId: string | null = null;
  let activeWorkflowId: string | null = null;
  let resumeRun: Awaited<ReturnType<typeof prisma.assistantRoutineRun.findUnique>> = null;
  const deviceReceipt = body.deviceReceipt === undefined ? null : body.deviceReceipt;
  if (deviceReceipt !== null && !validRoutineDeviceReceipt(deviceReceipt)) return json({ error: "The device action receipt is invalid." }, 400);
  try {
    if (body.checkOnly === true) {
      const saved = await prisma.assistantRoutineRun.findUnique({ where: { userId_requestId: { userId, requestId } } });
      if (!saved) return json({ error: "No saved run was found for this request. Review the routine before starting a new run." }, 404);
      if (saved.routineId !== routineId || saved.routineVersion !== expectedVersion) return json({ error: "This run ID belongs to a different routine version." }, 409);
      return json({ runId: saved.id, status: saved.status, results: saved.resultsJson,
        message: "Returning the saved run status. No action was started or resumed." });
    }
    const routine = await prisma.assistantRoutine.findFirst({ where: { id: routineId, userId, deletedAt: null } });
    if (!routine) return json({ error: "That routine no longer exists." }, 404);
    if (!routine.enabled) return json({ error: "That routine is disabled. Enable it before running it." }, 409);
    if (routine.version !== expectedVersion) return json({ error: "This routine changed after preview. Review the latest version first." }, 409);
    const routineCapabilitySet = routineCapabilities(ASSISTANT_CAPABILITIES);
    const validated = validateAssistantRoutine({ name: routine.name, steps: routine.stepsJson }, routineCapabilitySet);
    if (!validated.valid) return json({ error: "This saved routine is invalid and cannot run. Edit it and preview it again." }, 409);

    if (body.reviewedServerOnly !== undefined || body.reviewedFingerprint !== undefined) {
      if (body.reviewedServerOnly !== true || typeof body.reviewedFingerprint !== "string" || !/^[a-f0-9]{64}$/.test(body.reviewedFingerprint) ||
          body.resumeRunId !== undefined || body.claimAction !== undefined || body.deviceReceipt !== undefined ||
          !reviewedRoutineSteps(routine.stepsJson) || !reviewedRoutineSteps(validated.definition.steps) || !validated.plan.steps.every(step => step.capability.target === "server") ||
          reviewedRoutineIdentity(routine.id,routine.name,routine.version,validated.definition.steps) !== reviewedRoutineIdentity(routine.id,routine.name,routine.version,routine.stepsJson) ||
          createHash("sha256").update(reviewedRoutineIdentity(routine.id,routine.name,routine.version,routine.stepsJson)).digest("hex") !== body.reviewedFingerprint) {
        return json({ error: "The reviewed server-only routine no longer matches its exact preview." }, 409);
      }
    }

    const priorRun = await prisma.assistantRoutineRun.findUnique({ where: { userId_requestId: { userId, requestId } } });
    if (priorRun) {
      if (priorRun.routineId !== routine.id || priorRun.routineVersion !== routine.version) {
        return json({ error: "This run ID was already used for a different routine version." }, 409);
      }
      if (body.claimAction && priorRun.status === "WAITING_DEVICE") {
        const claim = body.claimAction as Record<string, unknown>;
        if (typeof claim.actionId !== "string" || typeof claim.token !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(claim.token)) return json({ error: "Invalid device claim." }, 400);
        const rows = Array.isArray(priorRun.resultsJson) ? priorRun.resultsJson as Array<Record<string, unknown>> : [];
        const action = rows.map(row => parseRoutineDeviceAction((row.result as Record<string, unknown> | undefined)?.pendingDeviceAction)).find(Boolean);
        if (!action || action.actionId !== claim.actionId) return json({ error: "The device action has changed." }, 409);
        const workflowRequestId = `routine-${routine.id.slice(0, 16)}-${requestId}`;
        const workflow = await prisma.assistantWorkflow.findUnique({ where: { userId_requestId: { userId, requestId: workflowRequestId } }, select: { id: true } });
        if (!workflow) return json({ error: "Workflow unavailable." }, 409);
        if (!await claimAssistantDeviceStep(workflow.id, action.operationId, claim.token)) return json({ error: "This action is claimed by another device. Check that device before continuing." }, 409);
        return json({ status: "CLAIMED" });
      }
      if (deviceReceipt !== null) {
        const retryReceipt = deviceReceipt as { actionId: string; ordinal: number; success: boolean; message: string; state?: Record<string, unknown> };
        const retryOperationId = `routine_${routine.id.slice(0, 14)}_${requestId}_${retryReceipt.ordinal}`;
        const savedReceipt = await prisma.assistantActionLog.findUnique({ where: { userId_operationId: { userId, operationId: retryOperationId } },
          select: { operationFingerprint: true, workflowId: true } });
        if (savedReceipt) {
          const workflowRequestId = `routine-${routine.id.slice(0, 16)}-${requestId}`;
          const workflow = await prisma.assistantWorkflow.findUnique({ where: { userId_requestId: { userId, requestId: workflowRequestId } }, select: { id: true } });
          if (!workflow || savedReceipt.workflowId !== workflow.id || savedReceipt.operationFingerprint !== assistantOperationFingerprint("routine_device_receipt", retryReceipt)) {
            return json({ error: "This routine step already has a different device receipt." }, 409);
          }
          const rows = Array.isArray(priorRun.resultsJson) ? priorRun.resultsJson as Array<Record<string, unknown>> : [];
          const pendingAction = priorRun.status === "WAITING_DEVICE" ? rows.map(row =>
            parseRoutineDeviceAction((row.result as Record<string, unknown> | undefined)?.pendingDeviceAction)).find(Boolean) : null;
          return json({ runId: priorRun.id, workflowId: workflow.id, status: priorRun.status,
            results: priorRun.resultsJson, ...(pendingAction ? { pendingAction } : {}),
            message: "Returning the saved run status; the device action was not repeated." }, priorRun.status === "RUNNING" || pendingAction ? 202 : 200);
        }
        if (priorRun.status !== "WAITING_DEVICE" || !Array.isArray(priorRun.resultsJson)) {
          return json({ error: "There is no pending device action for this run." }, 409);
        }
        const resultRows = priorRun.resultsJson as Array<Record<string, unknown>>;
        const pendingRow = resultRows.find(row => row.result && typeof row.result === "object" &&
          (row.result as Record<string, unknown>).pendingDeviceAction);
        const pendingAction = parseRoutineDeviceAction((pendingRow?.result as Record<string, unknown> | undefined)?.pendingDeviceAction);
        const receipt = deviceReceipt as RoutineDeviceReceipt;
        if (!pendingAction || pendingAction.actionId !== receipt.actionId || pendingAction.ordinal !== receipt.ordinal ||
            pendingRow?.capabilityId !== pendingAction.capabilityId) {
          return json({ error: "The device receipt does not match the pending routine step." }, 409);
        }
        if (!validRoutineDeviceReceiptForAction(pendingAction, receipt)) {
          return json({ error: "The device receipt does not confirm the requested device state." }, 409);
        }
        const workflowRequestId = `routine-${routine.id.slice(0, 16)}-${requestId}`;
        const workflow = await prisma.assistantWorkflow.findUnique({ where: { userId_requestId: { userId, requestId: workflowRequestId } }, select: { id: true } });
        const workflowStep = workflow ? await prisma.assistantWorkflowStep.findFirst({ where: {
          workflowId: workflow.id, ordinal: pendingAction.ordinal - 1, operationId: pendingAction.operationId,
          capabilityId: pendingAction.capabilityId, state: "WAITING_DEVICE",
        }, select: { id: true, errorCode: true } }) : null;
        if (!workflow || !workflowStep) return json({ error: "The saved workflow step does not match this device action." }, 409);
        if (typeof body.claimToken !== "string" || workflowStep.errorCode !== `device_claim:${body.claimToken}`) return json({ error: "The device claim does not match this action." }, 409);
        const deviceReceiptFingerprint = assistantOperationFingerprint("routine_device_receipt", receipt);
        const existingReceipt = await prisma.assistantActionLog.findUnique({ where: { userId_operationId: { userId, operationId: pendingAction.operationId } },
          select: { id: true, operationFingerprint: true, resultJson: true } });
        if (existingReceipt && existingReceipt.operationFingerprint !== deviceReceiptFingerprint) {
          return json({ error: "This routine step already has a different device receipt." }, 409);
        }
        const committedReceipt = existingReceipt ?? await withActiveDeviceWrite(userId, async tx => {
          const saved = await tx.assistantActionLog.create({ data: {
            userId, requestId: workflowRequestId, workflowId: workflow.id, operationId: pendingAction.operationId,
            operationFingerprint: deviceReceiptFingerprint, toolName: `routine_device_${pendingAction.capabilityId}`,
            argsJson: JSON.parse(JSON.stringify(pendingAction.input)),
            resultJson: JSON.parse(JSON.stringify({ success: receipt.success, message: receipt.message, actionId: receipt.actionId,
              ...(receipt.state ? { state: receipt.state } : {}), ...(receipt.appliedSeconds !== undefined ? { appliedSeconds: receipt.appliedSeconds } : {}),
              ...(receipt.previousDurationSeconds !== undefined ? { previousDurationSeconds: receipt.previousDurationSeconds } : {}), receivedAt: new Date().toISOString() })),
          }, select: { id: true } });
          const state = receipt.success ? "COMPLETED" : "OUTCOME_UNKNOWN";
          const changed = await tx.assistantWorkflowStep.updateMany({ where: { id: workflowStep.id, workflowId: workflow.id, state: "WAITING_DEVICE" },
            data: { state, receiptId: saved.id, errorCode: receipt.success ? null : "routine_device_outcome_unknown", completedAt: receipt.success ? new Date() : null } });
          if (!changed.count) throw new Error("Routine device step changed before its receipt was committed");
          await tx.assistantWorkflowEvent.create({ data: { workflowId: workflow.id, state: receipt.success ? "EXECUTING" : "OUTCOME_UNKNOWN",
            code: receipt.success ? "routine_device_action_confirmed" : "routine_device_action_outcome_unknown",
            detailsJson: { routineRunId: priorRun.id, ordinal: pendingAction.ordinal, capabilityId: pendingAction.capabilityId, receiptId: saved.id } } });
          await tx.assistantRoutineRun.updateMany({ where: { id: priorRun.id, userId, status: "WAITING_DEVICE" }, data: {
            status: receipt.success ? "RUNNING" : "PARTIALLY_COMMITTED", completedAt: receipt.success ? null : new Date(),
          } });
          return { id: saved.id, operationFingerprint: deviceReceiptFingerprint,
          resultJson: { success: receipt.success, message: receipt.message, actionId: receipt.actionId,
            ...(receipt.state ? { state: receipt.state } : {}), ...(receipt.appliedSeconds !== undefined ? { appliedSeconds: receipt.appliedSeconds } : {}),
            ...(receipt.previousDurationSeconds !== undefined ? { previousDurationSeconds: receipt.previousDurationSeconds } : {}) } };
        });
        if (!receipt.success) return json({ runId: priorRun.id, workflowId: workflow.id, status: "PARTIALLY_COMMITTED",
          results: priorRun.resultsJson, error: "The device did not confirm this action. Its outcome is recorded for manual review; it will not be replayed." }, 200);
        if (existingReceipt && workflowStep) {
          // An exact receipt retry is safe. Reconcile an uncommitted WAITING_DEVICE row if needed.
          await withActiveDeviceWrite(userId, async tx => {
            await tx.assistantWorkflowStep.updateMany({ where: { id: workflowStep.id, workflowId: workflow.id, state: "WAITING_DEVICE" },
              data: { state: "COMPLETED", receiptId: committedReceipt.id, completedAt: new Date() } });
            await tx.assistantRoutineRun.updateMany({ where: { id: priorRun.id, userId, status: "WAITING_DEVICE" }, data: { status: "RUNNING", completedAt: null } });
          });
        }
        resumeRun = priorRun;
      } else if (priorRun.status === "WAITING_DEVICE") {
        const rows = Array.isArray(priorRun.resultsJson) ? priorRun.resultsJson as Array<Record<string, unknown>> : [];
        const pending = rows.map(row => parseRoutineDeviceAction((row.result as Record<string, unknown> | undefined)?.pendingDeviceAction)).find(Boolean);
        return json({ runId: priorRun.id, status: priorRun.status, results: priorRun.resultsJson, pendingAction: pending,
          message: "This confirmed run is waiting for its saved device action." }, 202);
      } else if (resumeRunId === priorRun.id) {
        if (!canResumeRoutineRun(priorRun.status, priorRun.routineVersion, routine.version)) {
          return json({ error: "This run cannot be resumed. It may still be active, already complete, or based on a different routine version." }, 409);
        }
        const workflowRequestId = `routine-${routine.id.slice(0, 16)}-${requestId}`;
        const workflow = await prisma.assistantWorkflow.findUnique({ where: { userId_requestId: { userId, requestId: workflowRequestId } },
          select: { id: true, status: true } });
        if (!workflow) return json({ error: "The workflow record for this routine run is unavailable." }, 409);
        if (priorRun.status === "AWAITING_APPROVAL" && workflow.status !== "AUTHORIZED") {
          return json({ error: "Approve the pending step before resuming this routine." }, 409);
        }
        const savedPlan = await getSavedAssistantWorkflowPlan(userId, workflow.id);
        if (!savedPlan || savedPlan.fingerprint !== workflowPlanFingerprint(validated.plan)) {
          return json({ error: "The saved routine plan no longer matches this run. Review the routine and start a new run." }, 409);
        }
        const steps = await prisma.assistantWorkflowStep.findMany({ where: { workflowId: workflow.id },
          orderBy: { ordinal: "asc" }, select: { id: true, state: true, receiptId: true, operationId: true } });
        const stepOperations = steps.flatMap(step => step.operationId ? [step.operationId] : []);
        const receipts = stepOperations.length ? await prisma.assistantActionLog.findMany({ where: { userId, workflowId: workflow.id,
          operationId: { in: stepOperations } }, select: { operationId: true } }) : [];
        const receiptIds = new Set(receipts.map(receipt => receipt.operationId));
        const blocker = routineResumeBlocker(steps.map(step => ({ state: step.state,
          hasReceipt: Boolean(step.receiptId || (step.operationId && receiptIds.has(step.operationId))) })));
        if (blocker) return json({ error: blocker }, 409);
        const claimed = await withActiveDeviceWrite(userId, async tx => {
          const updated = await tx.assistantRoutineRun.updateMany({ where: { id: priorRun.id, userId,
            status: priorRun.status }, data: { status: "RUNNING", completedAt: null } });
          if (!updated.count) return false;
          const transitioned = await transitionAssistantWorkflowTx(tx, userId, workflow.id, "EXECUTING",
            "routine_resume_confirmed", { routineRunId: priorRun.id, completedSteps: steps.filter(step => step.state === "COMPLETED").length });
          if (!transitioned) throw new Error("Workflow could not be resumed safely");
          return true;
        });
        if (!claimed) return json({ error: "Another request changed this run. Reload its status before continuing." }, 409);
        resumeRun = priorRun;
      } else if (resumeRunId) {
        return json({ error: "The selected routine run does not match this run identity." }, 409);
      } else if (priorRun.status === "RUNNING" && Date.now() - priorRun.updatedAt.getTime() > 90_000) {
        const reconciliationClaim = new Date();
        const claimed = await withActiveDeviceWrite(userId, tx => tx.assistantRoutineRun.updateMany({ where: { id: priorRun.id, userId, status: "RUNNING", updatedAt: priorRun.updatedAt },
          data: { updatedAt: reconciliationClaim } }));
        if (!claimed.count) return json({ runId: priorRun.id, status: "RUNNING", message: "The run changed; check its status again." }, 202);
        const workflowRequestId = `routine-${routine.id.slice(0, 16)}-${requestId}`;
        const workflow = await prisma.assistantWorkflow.findUnique({ where: { userId_requestId: { userId, requestId: workflowRequestId } },
          select: { id: true, status: true } });
        const [operations, steps] = workflow ? await Promise.all([
          prisma.assistantActionLog.findMany({ where: { userId, workflowId: workflow.id }, select: { id: true, toolName: true, operationId: true, resultJson: true } }),
          prisma.assistantWorkflowStep.findMany({ where: { workflowId: workflow.id }, orderBy: { ordinal: "asc" }, select: { id: true, ordinal: true, capabilityId: true, state: true, receiptId: true, operationId: true } }),
        ]) : [[], []];
        // A killed process cannot run the catch-path reconciler. On a later retry,
        // reconcile every stale RUNNING step from its operation receipt first.
        const reconciliation = await withActiveDeviceWrite(userId, async tx => {
          const locked = await tx.assistantRoutineRun.updateMany({ where: { id: priorRun.id, userId, status: "RUNNING", updatedAt: reconciliationClaim }, data: { updatedAt: reconciliationClaim } });
          if (!locked.count) return null;
          for (const step of steps) {
            if (step.state !== "RUNNING") continue;
            const receipt = operations.find(item => item.operationId === step.operationId);
            const state = reconcileInterruptedRoutineStep(Boolean(receipt));
            const changedStep = await tx.assistantWorkflowStep.updateMany({ where: { id: step.id, workflowId: workflow!.id, state: "RUNNING" },
              data: { state, ...(receipt ? { receiptId: receipt.id } : { errorCode: "routine_interrupted_before_receipt" }), completedAt: new Date() } });
            if (!changedStep.count) throw new Error("Routine step changed during reconciliation");
            step.state = state;
            if (receipt) step.receiptId = receipt.id;
          }
        const results = steps.map(step => {
          const operation = operations.find(item => item.operationId === step.operationId);
          return { ordinal: step.ordinal + 1, capabilityId: step.capabilityId,
            ok: step.state === "COMPLETED", ...(operation?.resultJson !== undefined ? { result: operation.resultJson } : { result: { error: "No completed action receipt was found." } }),
            ...(operation?.id ? { receiptId: operation.id } : {}) };
        });
        const committed = routineHasCommittedMutation(operations.map(item => item.toolName));
        const pending = steps.some(step => step.state === "WAITING_APPROVAL");
        const reconciledStatus: "AWAITING_APPROVAL" | "COMPLETED" | "PARTIALLY_COMMITTED" | "FAILED" = pending ? "AWAITING_APPROVAL" : steps.length > 0 && steps.every(step => step.state === "COMPLETED") ? "COMPLETED"
          : committed ? "PARTIALLY_COMMITTED" : "FAILED";
        const completedAt = reconciledStatus === "AWAITING_APPROVAL" ? null : new Date();
        const reconciled = await tx.assistantRoutineRun.updateMany({ where: { id: priorRun.id, userId, status: "RUNNING", updatedAt: reconciliationClaim },
          data: { status: reconciledStatus, resultsJson: JSON.parse(JSON.stringify(results)), completedAt } });
        if (!reconciled.count) throw new Error("Routine changed during reconciliation");
        return { results, reconciledStatus };
        });
        if (!reconciliation) return json({ runId: priorRun.id, status: "RUNNING", message: "The run changed while checking it. Refresh its status." }, 202);
        const { results, reconciledStatus } = reconciliation;
        if (workflow && ["EXECUTING", "OUTCOME_UNKNOWN"].includes(workflow.status)) {
          await transitionAssistantWorkflow(userId, workflow.id, reconciledStatus, "routine_run_reconciled", { routineRunId: priorRun.id });
        }
        return json({ runId: priorRun.id, status: reconciledStatus, results,
          message: "The interrupted run was reconciled from its saved action receipts; it was not executed again." });
      }
      if (!resumeRun) return json({ runId: priorRun.id, status: priorRun.status, results: priorRun.resultsJson,
        message: priorRun.status === "RUNNING" ? "This run is still in progress; it was not started twice." : "Returning the saved result for this run." },
      priorRun.status === "RUNNING" ? 202 : 200);
    }

    const workflowRequestId = `routine-${routine.id.slice(0, 16)}-${requestId}`;
    const started = await beginAssistantWorkflow({ userId, requestId: workflowRequestId,
      message: `Run routine: ${routine.name} (version ${routine.version})`, history: [], scene: { source: "saved_routine" } });
    if (started.conflict) return json({ error: "A request ID collision prevented this routine from starting." }, 409);
    const run = resumeRun ?? await withActiveDeviceWrite(userId, tx => tx.assistantRoutineRun.create({ data: {
      userId, routineId: routine.id, routineName: routine.name, routineVersion: routine.version, requestId, status: "RUNNING",
    } }));
    activeRunId = run.id;
    activeWorkflowId = started.workflow.id;
    if (!resumeRun) await transitionAssistantWorkflow(userId, started.workflow.id, "EXECUTING", "routine_run_started", {
      routineId: routine.id, routineVersion: routine.version, routineRunId: run.id, requestId,
      stepCount: validated.definition.steps.length,
    });
    if (!resumeRun) await saveAssistantWorkflowPlan({ userId, workflowId: started.workflow.id, planVersion: validated.plan.version,
      fingerprint: workflowPlanFingerprint(validated.plan), plan: validated.plan,
      scene: { source: "saved_routine", routineId: routine.id, routineVersion: routine.version, routineRunId: run.id, requestId } });

    const results: Array<{ ordinal: number; capabilityId: string; ok: boolean; result: unknown; receiptId?: string }> = [];
    const previousResults = Array.isArray(resumeRun?.resultsJson) ? resumeRun.resultsJson as Array<Record<string, unknown>> : [];
    const finalState: { value: "COMPLETED" | "FAILED" | "PARTIALLY_COMMITTED" | "AWAITING_APPROVAL" } = { value: "COMPLETED" };
    let pendingDeviceAction: { actionId: string; operationId: string; ordinal: number;
      capabilityId: "focus.start" | "audio.music.control" | "focus.break-reminder"; input: Record<string, unknown> } | null = null;
    const planExecution = await executeValidatedWorkflowPlan({ plan: validated.plan, execute: async (step) => {
      const index = Number(step.id.replace(/^step-/, "")) - 1;
      const ordinal = index + 1;
      const capability = step.capability;
      const routineStep = { capabilityId: step.capabilityId, input: step.input };
      const operationId = `routine_${routine.id.slice(0, 14)}_${requestId}_${index + 1}`;
      const savedStep = await prisma.assistantWorkflowStep.findFirst({ where: { workflowId: started.workflow.id, ordinal: index },
        select: { id: true, state: true, inputFingerprint: true, receiptId: true } });
      let workflowStep: { id: string };
      if (savedStep) {
        const receipt = await prisma.assistantActionLog.findFirst({ where: { userId, workflowId: started.workflow.id, operationId },
          select: { id: true, resultJson: true } });
        if (savedStep.inputFingerprint !== assistantOperationFingerprint(step.capabilityId, routineStep.input)) {
          const result = { error: "Saved step changed; run stopped." };
          results.push({ ordinal, capabilityId: step.capabilityId, ok: false, result });
          return { ok: false, result };
        }
        if (savedStep.state === "COMPLETED" && receipt) {
          results.push({ ordinal, capabilityId: step.capabilityId, ok: true, result: receipt.resultJson, receiptId: receipt.id });
          return { ok: true, result: receipt.resultJson };
        }
        if (savedStep.state === "COMPLETED") {
          const previous = previousResults.find(item => item.ordinal === ordinal);
          const result = previous?.result ?? { completedBeforeResume: true, priorOutputUnavailable: true };
          results.push({ ordinal, capabilityId: step.capabilityId, ok: true, result });
          return { ok: true, result };
        }
        if (resumeRun && canRetryRoutineStep(savedStep.state, Boolean(receipt || savedStep.receiptId)) && await retryFailedAssistantWorkflowStep({
          userId, workflowId: started.workflow.id, stepId: savedStep.id, operationId,
        })) {
          workflowStep = { id: savedStep.id };
        } else {
          const result = { error: "A previous attempt has an unresolved step. Check workflow status before retrying." };
          results.push({ ordinal, capabilityId: step.capabilityId, ok: false, result });
          return { ok: false, result };
        }
      } else {
        workflowStep = await beginAssistantWorkflowStep({ userId, workflowId: started.workflow.id, operationId,
          capabilityId: step.capabilityId, arguments: routineStep.input, planVersion: validated.plan.version,
          planFingerprint: workflowPlanFingerprint(validated.plan), planStepId: step.id });
      }
      if (capability.target === "device") {
        const deviceInput = { ...routineStep.input };
        if (step.capabilityId === "focus.start" && deviceInput.taskSelection === "highest_priority") {
          const resolved = results.find(result => result.capabilityId === "tasks.priority.resolve")?.result as { task?: { id?: unknown; title?: unknown } } | undefined;
          if (typeof resolved?.task?.id !== "string" || typeof resolved.task.title !== "string") {
            const failure = { error: "No unfinished task was available to attach to Focus." };
            await finishAssistantWorkflowStep({ userId, workflowId: started.workflow.id, stepId: workflowStep.id, state: "FAILED", errorCode: "routine_focus_task_missing", planStepId: step.id });
            results.push({ ordinal, capabilityId: step.capabilityId, ok: false, result: failure });
            finalState.value = results.length > 1 ? "PARTIALLY_COMMITTED" : "FAILED";
            return { ok: false, result: failure };
          }
          deviceInput.taskId = resolved.task.id;
          deviceInput.taskTitle = resolved.task.title;
        }
        pendingDeviceAction = { actionId: randomUUID(), operationId, ordinal,
          capabilityId: step.capabilityId as "focus.start" | "audio.music.control" | "focus.break-reminder", input: deviceInput };
        const result = { pendingDeviceAction, message: "Waiting for the app to confirm this device action." };
        results.push({ ordinal, capabilityId: step.capabilityId, ok: false, result });
        // Publish the pending action and its workflow state together. A process
        // interruption must never leave a waiting step with no recoverable action.
        await withActiveDeviceWrite(userId, async tx => {
          const changed = await tx.assistantWorkflowStep.updateMany({ where: {
            id: workflowStep.id, workflowId: started.workflow.id, state: "RUNNING",
          }, data: { state: "WAITING_DEVICE", completedAt: null } });
          if (!changed.count) throw new Error("Routine device step changed before handoff");
          await tx.assistantWorkflowEvent.create({ data: { workflowId: started.workflow.id, state: "WAITING_DEVICE",
            code: "workflow_step_waiting_device", detailsJson: { stepId: workflowStep.id, planStepId: step.id } } });
          const updated = await tx.assistantRoutineRun.updateMany({ where: { id: run.id, userId, status: "RUNNING" }, data: {
            status: "WAITING_DEVICE", resultsJson: JSON.parse(JSON.stringify(results)), completedAt: null,
          } });
          if (!updated.count) throw new Error("Routine run changed before device handoff");
        });
        return { ok: true, result, pause: "WAITING_DEVICE" as const };
      }
      const domains: AssistantContextDomain[] = step.capabilityId === "context.application.read" ? ["tasks", "schedule", "productivity"]
        : step.capabilityId === "productivity.history.read" ? ["productivity"]
          : step.capabilityId.startsWith("schedule.") ? ["tasks", "schedule"] : ["tasks"];
      const result: Awaited<ReturnType<typeof executeAssistantTool>> = step.capabilityId === "tasks.priority.resolve"
        ? await resolveHighestPriorityTaskForUser(userId)
          .then(async resolved => {
            // Treat this deterministic read like a durable workflow receipt. If the process
            // stops after selecting a task but before saving the run summary, a retry can
            // recover the exact selection instead of silently choosing a different task.
            const receipt = await withActiveDeviceWrite(userId, tx => tx.assistantActionLog.create({ data: {
              userId, requestId: workflowRequestId, workflowId: started.workflow.id, operationId,
              operationFingerprint: assistantOperationFingerprint(step.capabilityId, step.input),
              toolName: "routine_resolve_priority_task", argsJson: JSON.parse(JSON.stringify(step.input)),
              resultJson: JSON.parse(JSON.stringify(resolved)),
            }, select: { id: true } }));
            return { ok: true, result: resolved, logId: receipt.id };
          }).catch(error => ({ ok: false, result: { error: error instanceof Error ? error.message : "Could not resolve a task." }, logId: undefined }))
        : await executeAssistantTool(userId, capability.tool.name, routineStep.input, {
          screen: "assistant", activeDate: new Date().toISOString(), contextDomains: domains,
        }, undefined, operationId, workflowRequestId, started.workflow.id).catch(error => ({
          ok: false, result: { error: error instanceof Error ? error.message : "Routine step failed." }, logId: undefined,
        }));
      const payload = result.result && typeof result.result === "object" ? result.result as Record<string, unknown> : {};
      const approvalId = typeof payload.approvalId === "string" ? payload.approvalId : undefined;
      const requiresConfirmation = payload.requiresConfirmation === true;
      const state = !result.ok ? "FAILED" : requiresConfirmation ? "WAITING_APPROVAL" : "COMPLETED";
      await finishAssistantWorkflowStep({ userId, workflowId: started.workflow.id, stepId: workflowStep.id,
        state, ...(result.logId ? { receiptId: result.logId } : {}), result: result.result, planStepId: step.id,
        ...(!result.ok ? { errorCode: "routine_step_failed" } : {}) });
      results.push({ ordinal, capabilityId: step.capabilityId, ok: result.ok,
        result: result.result, ...(result.logId ? { receiptId: result.logId } : {}), ...(approvalId ? { approvalId } : {}) });
      if (requiresConfirmation) return { ok: true, result: result.result, pause: "WAITING_APPROVAL" as const };
      if (!result.ok) return { ok: false, result: result.result };
      return { ok: true, result: result.result };
    } });
    if (planExecution.status === "WAITING_DEVICE" && pendingDeviceAction) {
      return json({ runId: run.id, workflowId: started.workflow.id, routineId: routine.id,
        routineVersion: routine.version, status: "WAITING_DEVICE", results, pendingAction: pendingDeviceAction,
        preview: routinePreview(validated.definition.steps, routineCapabilitySet) }, 202);
    }
    let finalStatus = finalState.value;
    if (planExecution.status === "WAITING_APPROVAL") finalStatus = "AWAITING_APPROVAL";
    else if (planExecution.status === "FAILED") finalStatus = finalState.value === "FAILED" ? "FAILED" : results.length > 1 ? "PARTIALLY_COMMITTED" : "FAILED";
    else if (planExecution.status === "OUTCOME_UNKNOWN") finalStatus = results.length > 1 ? "PARTIALLY_COMMITTED" : "FAILED";
    else if (planExecution.status === "CANCELLED") finalStatus = results.length > 1 ? "PARTIALLY_COMMITTED" : "FAILED";
    else finalStatus = "COMPLETED";
    const completedAt = finalStatus === "AWAITING_APPROVAL" ? null : new Date();
    await withActiveDeviceWrite(userId, tx => tx.assistantRoutineRun.update({ where: { id: run.id }, data: {
      status: finalStatus, resultsJson: JSON.parse(JSON.stringify(results)), completedAt,
    } }));
    await transitionAssistantWorkflow(userId, started.workflow.id,
      finalStatus === "AWAITING_APPROVAL" ? "AWAITING_APPROVAL" : finalStatus === "COMPLETED" ? "COMPLETED" : finalStatus,
      `routine_run_${finalStatus.toLowerCase()}`, { routineRunId: run.id, results });
    return json({ runId: run.id, workflowId: started.workflow.id, routineId: routine.id,
      routineVersion: routine.version, requestId, status: finalStatus, results,
      preview: routinePreview(validated.definition.steps, routineCapabilitySet) });
  } catch (error) {
    const lost = activeDeviceLostResponse(error);
    if (lost) return lost;
    if (error && typeof error === "object" && "code" in error && error.code === "P2002") {
      const existing = await prisma.assistantRoutineRun.findUnique({ where: { userId_requestId: { userId, requestId } } });
      return existing ? json({ runId: existing.id, status: existing.status, results: existing.resultsJson }, 200)
        : json({ error: "This routine run is already being created." }, 409);
    }
    if (activeRunId && activeWorkflowId) {
      try {
        const workflowId = activeWorkflowId;
        const operations = await prisma.assistantActionLog.findMany({ where: { userId, workflowId },
          select: { id: true, operationId: true, toolName: true } });
        const operationById = new Map(operations.flatMap(operation => operation.operationId ? [[operation.operationId, operation.id] as const] : []));
        const runningSteps = await prisma.assistantWorkflowStep.findMany({ where: { workflowId, state: "RUNNING" },
          select: { id: true, operationId: true } });
        await withActiveDeviceWrite(userId, async tx => {
          for (const step of runningSteps) {
            const receiptId = step.operationId ? operationById.get(step.operationId) : undefined;
            await tx.assistantWorkflowStep.updateMany({ where: { id: step.id, workflowId, state: "RUNNING" },
              data: { state: reconcileInterruptedRoutineStep(Boolean(receiptId)), ...(receiptId ? { receiptId } : { errorCode: "routine_interrupted_before_receipt" }), completedAt: new Date() } });
          }
        });
        // Read receipts (for example priority resolution) prove a step result,
        // but they do not mean the routine changed user data.
        const committed = routineHasCommittedMutation(operations.map(operation => operation.toolName));
        const state = committed ? "PARTIALLY_COMMITTED" : "FAILED";
        const result = [{ ok: false, result: { error: "The run stopped unexpectedly. Check its action receipts before retrying." } }];
        await withActiveDeviceWrite(userId, tx => tx.assistantRoutineRun.updateMany({ where: { id: activeRunId!, userId, status: "RUNNING" }, data: {
          status: state, resultsJson: result, completedAt: new Date(),
        } }));
        await transitionAssistantWorkflow(userId, workflowId, state, "routine_run_interrupted", {
          actionReceipts: committed, reconciledRunningSteps: runningSteps.length,
        });
      } catch { /* Keep the original failure response; workflow status can be inspected separately. */ }
    }
    return json({ error: "Routine run could not be completed. Check the assistant workflow status before trying again." }, 503);
  }
}
