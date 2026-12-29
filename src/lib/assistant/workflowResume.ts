import { withActiveDeviceWrite } from "@/lib/activeDeviceRequest";
import { prisma } from "@/lib/db";
import { randomUUID } from "node:crypto";
import { ASSISTANT_CAPABILITIES, executeAssistantTool, type SceneContext } from "./tools";
import { capabilityAvailableInContext } from "./capabilityRegistry";
import { routineCapabilities } from "./routinePolicy";
import { executeValidatedWorkflowPlan, validateWorkflowPlan, workflowPlanFingerprint, hasCompletedWorkflowEffect } from "./workflowPlan";
import { assistantOperationId } from "./operationReceipt";
import { beginAssistantWorkflowStep, finishAssistantWorkflowStep, getSavedAssistantWorkflowPlan, transitionAssistantWorkflow } from "./workflow";
import { jsonObject } from "./providerReply";

/** Resume only the validated, account-owned server plan bound to an approved receipt. */
export async function resumeApprovedAssistantWorkflow(userId: string, workflowId: string, signal?: AbortSignal) {
  const claimed = await withActiveDeviceWrite(userId, async tx => {
    const changed = await tx.assistantWorkflow.updateMany({ where: { id: workflowId, userId, status: "AUTHORIZED" },
      data: { status: "EXECUTING", completedAt: null } });
    if (!changed.count) return false;
    await tx.assistantWorkflowEvent.create({ data: { workflowId, state: "EXECUTING", code: "approved_plan_continuation_started" } });
    return true;
  });
  if (!claimed) return { resumed: false, reason: "already-claimed-or-not-authorized" as const };

  const saved = await getSavedAssistantWorkflowPlan(userId, workflowId);
  if (!saved || !saved.workflow.requestId) {
    await transitionAssistantWorkflow(userId, workflowId, "OUTCOME_UNKNOWN", "continuation_plan_unavailable");
    return { resumed: false, reason: "plan-unavailable" as const };
  }
  const scene = saved.scene as SceneContext;
  const capabilities = [...ASSISTANT_CAPABILITIES, ...routineCapabilities(ASSISTANT_CAPABILITIES, { includeWorkflowContinuations: true }).filter(capability =>
    capability.target === "device" || capability.id === "tasks.priority.resolve")];
  const validated = validateWorkflowPlan(saved.plan, capabilities,
    capability => capabilityAvailableInContext(capability, scene.contextDomains));
  if (!validated.valid || workflowPlanFingerprint(validated.plan) !== saved.fingerprint) {
    await transitionAssistantWorkflow(userId, workflowId, "CONFLICT", "continuation_plan_revalidation_failed");
    return { resumed: false, reason: "plan-revalidation-failed" as const };
  }

  if (saved.recoveryBlocker) {
    await transitionAssistantWorkflow(userId, workflowId, "OUTCOME_UNKNOWN", "continuation_journal_inconsistent", { reason: saved.recoveryBlocker });
    return { resumed: false, reason: "journal-inconsistent" as const };
  }

  // A started effect without a terminal receipt is uncertain. Never repeat it.
  const states = await prisma.assistantWorkflowStep.findMany({ where: { workflowId }, select: { state: true, capabilityId: true } });
  if (states.some(step => ["RUNNING", "OUTCOME_UNKNOWN", "WAITING_DEVICE", "WAITING_APPROVAL", "FAILED", "CANCELLED"].includes(step.state))) {
    await transitionAssistantWorkflow(userId, workflowId, "OUTCOME_UNKNOWN", "continuation_has_uncertain_effect");
    return { resumed: false, reason: "uncertain-effect" as const };
  }

  const planFingerprint = workflowPlanFingerprint(validated.plan);
  const execution = await executeValidatedWorkflowPlan({ plan: validated.plan, signal, executionGrounding: saved.executionGrounding, initialResults: saved.results,
    completedStepIds: saved.completedStepIds, execute: async (planStep, args) => {
      const tool = planStep.capability.tool.name;
      const operationId = assistantOperationId(saved.workflow.requestId, "resume", validated.plan.steps.indexOf(planStep), 0);
      let stepId: string;
      try {
        const step = await beginAssistantWorkflowStep({ userId, workflowId, operationId, capabilityId: planStep.capabilityId,
          arguments: args, planVersion: validated.plan.version, planFingerprint, planStepId: planStep.id });
        stepId = step.id;
      } catch {
        return { ok: false, result: { error: "Could not safely start the next workflow step." } };
      }
      if (planStep.capability.target === "device") {
        const result = { pendingDeviceAction: {
          actionId: randomUUID(), operationId, ordinal: validated.plan.steps.indexOf(planStep) + 1,
          capabilityId: planStep.capabilityId, input: args,
        }, message: "Waiting for the app to confirm the device action." };
        if (!await finishAssistantWorkflowStep({ userId, workflowId, stepId, state: "WAITING_DEVICE", result, planStepId: planStep.id })) {
          return { ok: false, outcomeUnknown: true, result: { error: "Device handoff was not recorded; check workflow status." } };
        }
        return { ok: true, result, pause: "WAITING_DEVICE" as const };
      }
      const toolScene = saved.executionGrounding === "exact-named-task-v1"
        ? { ...scene, contextDomains: [...planStep.capability.contextDomains] } : scene;
      const result = await executeAssistantTool(userId, tool, args, toolScene, signal, operationId, saved.workflow.requestId, workflowId);
      const payload = jsonObject(result.result);
      const state = payload?.outcomeUnknown === true ? "OUTCOME_UNKNOWN"
        : result.ok ? payload?.requiresConfirmation === true ? "WAITING_APPROVAL" : "COMPLETED" : "FAILED";
      const receiptId = result.logId ?? (typeof payload?.approvalId === "string" ? payload.approvalId : undefined);
      if (!await finishAssistantWorkflowStep({ userId, workflowId, stepId, state, receiptId, result: result.result, planStepId: planStep.id,
        ...(!result.ok ? { errorCode: payload?.outcomeUnknown === true ? "outcome_unknown" : "tool_rejected" } : {}) })) {
        return { ok: false, outcomeUnknown: true, result: { error: "Step result was not recorded; check workflow status." } };
      }
      return { ok: result.ok, result: result.result, outcomeUnknown: payload?.outcomeUnknown === true,
        ...(payload?.requiresConfirmation === true && { pause: "WAITING_APPROVAL" as const }) };
    } });

  const committedEffect = hasCompletedWorkflowEffect(validated.plan, execution.outcomes);
  const nextState = execution.status === "WAITING_APPROVAL" ? "AWAITING_APPROVAL"
    : execution.status === "WAITING_DEVICE" ? "WAITING_DEVICE"
      : execution.status === "OUTCOME_UNKNOWN" ? "OUTCOME_UNKNOWN"
      : execution.status === "FAILED" ? committedEffect ? "PARTIALLY_COMMITTED" : "FAILED"
        : execution.status === "CANCELLED" ? committedEffect ? "PARTIALLY_COMMITTED" : "CANCELLED" : "COMMITTED";
  const recorded = await transitionAssistantWorkflow(userId, workflowId, nextState, "approved_plan_continuation_finished", { outcomes: execution.outcomes });
  if (!recorded) {
    const current = await prisma.assistantWorkflow.findFirst({ where: { id: workflowId, userId }, select: { status: true } });
    return { resumed: true, status: current?.status ?? "OUTCOME_UNKNOWN", outcomes: execution.outcomes };
  }
  return { resumed: true, status: nextState, outcomes: execution.outcomes };
}
