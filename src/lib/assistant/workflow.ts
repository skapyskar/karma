import { withActiveDeviceWrite } from "@/lib/activeDeviceRequest";
import type { Prisma } from "../../../prisma/generated/client";
import { prisma } from "@/lib/db";
import { ASSISTANT_CAPABILITY_METADATA } from "./capabilityRegistry";
import { assistantOperationFingerprint } from "./operationReceipt";
import { assistantWorkflowFingerprint, canTransitionAssistantWorkflow,
  type AssistantWorkflowState } from "./workflowPolicy";

import { AssistantAdmissionExpired } from "./requestDeadline";
import { backgroundAnswerEventDetails } from "./backgroundAnswerRecovery";
import { reconstructWorkflowProgress } from "./workflowProgress";
import type { WorkflowExecutionGrounding } from "./workflowPlan";

const CANCELLED_BEFORE_ADMISSION = "cancelled-before-admission";

const ROUTINE_DEVICE_MUTATIONS = new Set(["focus.start", "focus.break-reminder"]);

async function hasCommittedWorkflowMutation(tx: Prisma.TransactionClient, workflowId: string) {
  const steps = await tx.assistantWorkflowStep.findMany({ where: { workflowId, state: "COMPLETED" },
    select: { capabilityId: true, operationId: true } });
  const directServerMutation = steps.some(step => Object.values(ASSISTANT_CAPABILITY_METADATA).some(capability =>
    capability.id === step.capabilityId && capability.policy === "direct" && capability.risk !== "read"));
  if (directServerMutation || steps.some(step => ROUTINE_DEVICE_MUTATIONS.has(step.capabilityId))) return true;

  const musicOperationIds = steps.filter(step => step.capabilityId === "audio.music.control" && step.operationId)
    .map(step => step.operationId!);
  if (!musicOperationIds.length) return false;
  const musicReceipts = await tx.assistantActionLog.findMany({ where: { workflowId, operationId: { in: musicOperationIds } },
    select: { argsJson: true } });
  return musicReceipts.some(receipt => {
    const args = receipt.argsJson as Record<string, unknown> | null;
    return args?.action !== "status" && args?.action !== "search";
  });
}

export { ASSISTANT_WORKFLOW_STATES, assistantWorkflowFingerprint, canTransitionAssistantWorkflow,
  classifyAssistantWorkflowOutcome } from "./workflowPolicy";
export type { AssistantWorkflowState } from "./workflowPolicy";

export async function beginAssistantWorkflow(input: {
  userId: string; requestId: string; message: string; history: unknown; scene: unknown; startBefore?: number;
}): Promise<{ created: boolean; workflow: { id: string; status: string }; conflict: boolean }> {
  const { startBefore, ...identity } = input;
  const inputFingerprint = assistantWorkflowFingerprint(identity);
  const assertFresh = () => { if (startBefore !== undefined && Date.now() >= startBefore) throw new AssistantAdmissionExpired(); };
  const findExisting = () => prisma.assistantWorkflow.findUnique({
    where: { userId_requestId: { userId: input.userId, requestId: input.requestId } },
    select: { id: true, status: true, inputFingerprint: true },
  });
  let existing = await findExisting();
  if (existing) return { created: false, conflict: existing.inputFingerprint !== CANCELLED_BEFORE_ADMISSION && existing.inputFingerprint !== inputFingerprint, workflow: existing };
  try {
    const workflow = await withActiveDeviceWrite(input.userId, async tx => {
      assertFresh();
      const created = await tx.assistantWorkflow.create({ data: {
        userId: input.userId, requestId: input.requestId, inputFingerprint, status: "VALIDATING",
      }, select: { id: true, status: true } });
      await tx.assistantWorkflowEvent.createMany({ data: [
        { workflowId: created.id, state: "RECEIVED", code: "turn_received" },
        { workflowId: created.id, state: "VALIDATING", code: "request_validated" },
      ] });
      assertFresh();
      return created;
    });
    return { created: true, conflict: false, workflow };
  } catch (error) {
    if (!(error && typeof error === "object" && "code" in error && error.code === "P2002")) throw error;
    existing = await findExisting();
    if (!existing) throw error;
    return { created: false, conflict: existing.inputFingerprint !== CANCELLED_BEFORE_ADMISSION && existing.inputFingerprint !== inputFingerprint, workflow: existing };
  }
}

export async function transitionAssistantWorkflowTx(
  tx: Prisma.TransactionClient,
  userId: string,
  workflowId: string,
  next: AssistantWorkflowState,
  code: string,
  details?: Record<string, unknown>,
) {
  const current = await tx.assistantWorkflow.findFirst({ where: { id: workflowId, userId }, select: { status: true } });
  if (!current) return false;
  if (current.status === next) return true;
  if (!canTransitionAssistantWorkflow(current.status, next)) return false;
  const completedAt = ["COMMITTED", "COMPLETED", "FAILED", "CONFLICT", "CANCELLED", "COMPENSATED"].includes(next) ? new Date() : null;
  const changed = await tx.assistantWorkflow.updateMany({ where: { id: workflowId, userId, status: current.status },
    data: { status: next, completedAt, ...(details ? { outcomeJson: JSON.parse(JSON.stringify(details)) } : {}) } });
  if (!changed.count) return false;
  await tx.assistantWorkflowEvent.create({ data: { workflowId, state: next, code,
    ...(details ? { detailsJson: JSON.parse(JSON.stringify(backgroundAnswerEventDetails(details))) } : {}) } });
  return true;
}

export async function transitionAssistantWorkflow(userId: string, workflowId: string, next: AssistantWorkflowState,
  code: string, details?: Record<string, unknown>) {
  return withActiveDeviceWrite(userId, tx => transitionAssistantWorkflowTx(tx, userId, workflowId, next, code, details));
}

export async function requestAssistantWorkflowCancellation(userId: string, requestId: string, preventLateStart = false) {
  return withActiveDeviceWrite(userId, async tx => {
    const find = () => tx.assistantWorkflow.findUnique({ where: { userId_requestId: { userId, requestId } },
      select: { id: true, status: true } });
    let found = await find();
    if (!found && preventLateStart) {
      // A unique, account-scoped tombstone wins against a late chat POST. No
      // provider input, transcript or credentials are stored in this reservation.
      const inserted = await tx.assistantWorkflow.createMany({ data: [{ userId, requestId,
        inputFingerprint: CANCELLED_BEFORE_ADMISSION, status: "CANCELLED", completedAt: new Date() }], skipDuplicates: true });
      found = await find();
      if (inserted.count && found) await tx.assistantWorkflowEvent.create({ data: { workflowId: found.id,
        state: "CANCELLED", code: "cancelled_before_admission" } });
    }
    if (!found) return { found: false as const, status: null };
    if (["RECEIVED", "VALIDATING"].includes(found.status)) {
      const cancelled = await transitionAssistantWorkflowTx(tx, userId, found.id, "CANCELLED", "cancelled_before_provider");
      if (cancelled) return { found: true as const, status: "CANCELLED" };
      found = await find();
      if (!found) return { found: false as const, status: null };
    }
    const workflow = found;
    if (workflow.status === "AWAITING_APPROVAL") {
      await tx.assistantActionLog.updateMany({ where: { userId, workflowId: workflow.id,
        toolName: { in: ["pending_approval", "pending_timetable"] }, undone: false }, data: { undone: true } });
      await tx.assistantWorkflowStep.updateMany({ where: { workflowId: workflow.id, state: "WAITING_APPROVAL" },
        data: { state: "CANCELLED", errorCode: "user_cancelled", completedAt: new Date() } });
      const cancelled = await transitionAssistantWorkflowTx(tx, userId, workflow.id, "CANCELLED", "approval_workflow_cancelled_by_user");
      return { found: true as const, status: cancelled ? "CANCELLED" : workflow.status };
    }

    if (workflow.status === "WAITING_DEVICE") {
      const waitingSteps = await tx.assistantWorkflowStep.findMany({ where: { workflowId: workflow.id, state: "WAITING_DEVICE" },
        select: { id: true, operationId: true, errorCode: true } });
      const requestCancellation = async () => {
        const changed = await tx.assistantWorkflow.updateMany({ where: { id: workflow.id, userId, status: "WAITING_DEVICE" },
          data: { status: "CANCEL_REQUESTED", completedAt: null } });
        if (changed.count) await tx.assistantWorkflowEvent.create({ data: { workflowId: workflow.id,
          state: "CANCEL_REQUESTED", code: "user_cancel_requested_during_device_action" } });
        const current = await tx.assistantWorkflow.findFirst({ where: { id: workflow.id, userId }, select: { status: true } });
        return { found: true as const, status: current?.status ?? workflow.status };
      };

      // A device claim means its effect may already be running. Request cancellation,
      // but wait for the receipt and never pretend the in-flight action was undone.
      if (waitingSteps.some(step => step.errorCode?.startsWith("device_claim:"))) return requestCancellation();

      let cancelledSteps = 0;
      for (const step of waitingSteps.filter(item => item.errorCode === null)) {
        const changed = await tx.assistantWorkflowStep.updateMany({ where: { id: step.id, workflowId: workflow.id,
          state: "WAITING_DEVICE", errorCode: null }, data: { state: "CANCELLED", errorCode: "user_cancelled",
            completedAt: new Date() } });
        if (!changed.count) continue;
        cancelledSteps += changed.count;
        await tx.assistantWorkflowEvent.create({ data: { workflowId: workflow.id, state: "CANCELLED",
          code: "workflow_device_step_cancelled_before_claim", detailsJson: { stepId: step.id,
            ...(step.operationId ? { operationId: step.operationId } : {}) } } });
      }

      if (cancelledSteps) {
        const committedMutation = await hasCommittedWorkflowMutation(tx, workflow.id);
        const terminalState = committedMutation ? "PARTIALLY_COMMITTED" : "CANCELLED";
        const transitioned = await transitionAssistantWorkflowTx(tx, userId, workflow.id, terminalState,
          committedMutation ? "workflow_cancelled_after_prior_commit" : "workflow_cancelled_before_device_effect");
        if (transitioned) return { found: true as const, status: terminalState };
      }

      // A racing device claim wins only if it set its claim marker before our
      // conditional unclaimed-step cancellation. Preserve that uncertain effect.
      const claimed = await tx.assistantWorkflowStep.findFirst({ where: { workflowId: workflow.id, state: "WAITING_DEVICE",
        errorCode: { startsWith: "device_claim:" } }, select: { id: true } });
      if (claimed) return requestCancellation();
      const current = await tx.assistantWorkflow.findFirst({ where: { id: workflow.id, userId }, select: { status: true } });
      if (current?.status !== "WAITING_DEVICE") return { found: true as const, status: current?.status ?? workflow.status };
    }

    const changed = await tx.assistantWorkflow.updateMany({
      where: { id: workflow.id, userId, status: { in: ["EXECUTING", "AUTHORIZED", "QUEUED_LOCALLY", "SYNCING", "OUTCOME_UNKNOWN", "WAITING_DEVICE"] } },
      data: { status: "CANCEL_REQUESTED", completedAt: null },
    });
    if (changed.count) {
      await tx.assistantWorkflowEvent.create({ data: { workflowId: workflow.id, state: "CANCEL_REQUESTED", code: "user_cancel_requested" } });
      // Provider generation can be active before its first capability step is
      // created. Once the status update wins the row lock, beginAssistantWorkflowStep
      // can no longer start a write. In this pre-execution window there is no
      // in-flight effect to reconcile, so finalize cancellation immediately.
      if (workflow.status === "EXECUTING") {
        const [stepCount, actionCount] = await Promise.all([
          tx.assistantWorkflowStep.count({ where: { workflowId: workflow.id } }),
          tx.assistantActionLog.count({ where: { userId, workflowId: workflow.id } }),
        ]);
        if (stepCount === 0 && actionCount === 0) {
          const cancelled = await transitionAssistantWorkflowTx(tx, userId, workflow.id, "CANCELLED",
            "workflow_cancelled_before_first_step");
          if (cancelled) return { found: true as const, status: "CANCELLED" };
        }
      }
      return { found: true as const, status: "CANCEL_REQUESTED" };
    }
    const current = await tx.assistantWorkflow.findFirst({ where: { id: workflow.id, userId }, select: { status: true } });
    return { found: true as const, status: current?.status ?? workflow.status };
  });
}

export async function transitionAssistantWorkflowByRequest(userId: string, requestId: string, next: AssistantWorkflowState,
  code: string, details?: Record<string, unknown>) {
  const workflow = await prisma.assistantWorkflow.findUnique({ where: { userId_requestId: { userId, requestId } }, select: { id: true } });
  if (!workflow) return false;
  return transitionAssistantWorkflow(userId, workflow.id, next, code, details);
}

export async function beginAssistantWorkflowStep(input: {
  userId: string; workflowId: string; operationId?: string; capabilityId: string; arguments: Record<string, unknown>;
  planVersion?: number; planFingerprint?: string; planStepId?: string;
}) {
  if ((input.planVersion === undefined) !== (input.planFingerprint === undefined) ||
      (input.planVersion !== undefined && input.planVersion !== 1) ||
      (input.planFingerprint !== undefined && !/^[a-f0-9]{64}$/.test(input.planFingerprint))) {
    throw new Error("Assistant workflow plan binding is invalid");
  }
  return withActiveDeviceWrite(input.userId, async tx => {
    const locked = await tx.assistantWorkflow.updateMany({ where: { id: input.workflowId, userId: input.userId,
      status: input.planStepId !== undefined ? "EXECUTING" : { notIn: ["CANCEL_REQUESTED", "CANCELLED"] } },
      data: { updatedAt: new Date() } });
    if (!locked.count) throw new Error("Assistant workflow is unavailable or cancellation was requested");
    if (input.planStepId !== undefined) {
      if (!input.planFingerprint || !input.operationId) throw new Error("A logical plan step requires a durable operation identity");
      const bound = await tx.assistantWorkflowEvent.findFirst({ where: { workflowId: input.workflowId, code: "workflow_plan_validated" }, select: { detailsJson: true } });
      const details = bound?.detailsJson as { planVersion?: number; fingerprint?: string; plan?: { steps?: Array<{ id: string; capabilityId: string }> } } | null;
      if (details?.planVersion !== input.planVersion || details?.fingerprint !== input.planFingerprint ||
          !Array.isArray(details?.plan?.steps) || !details.plan.steps.some(step => step.id === input.planStepId && step.capabilityId === input.capabilityId)) {
        throw new Error("Logical step is not bound to this saved plan");
      }
      const previous = await tx.assistantWorkflowEvent.findFirst({ where: { workflowId: input.workflowId, code: "workflow_step_started",
        detailsJson: { path: ["planStepId"], equals: input.planStepId } }, select: { id: true } });
      if (previous) throw new Error("Logical step already started; check its durable receipt before retrying");
    }
    const ordinal = await tx.assistantWorkflowStep.count({ where: { workflowId: input.workflowId } });
    const step = await tx.assistantWorkflowStep.create({ data: {
      workflowId: input.workflowId, ordinal, operationId: input.operationId,
      capabilityId: input.capabilityId,
      inputFingerprint: assistantOperationFingerprint(input.capabilityId, input.arguments), state: "RUNNING",
    }, select: { id: true, ordinal: true } });
    await tx.assistantWorkflowEvent.create({ data: { workflowId: input.workflowId, state: "EXECUTING",
      code: "workflow_step_started", detailsJson: { stepId: step.id, ordinal: step.ordinal, capabilityId: input.capabilityId,
        ...(input.planVersion !== undefined && { planVersion: input.planVersion, planFingerprint: input.planFingerprint }),
        ...(input.planStepId && { planStepId: input.planStepId }) } } });
    return step;
  });
}

export async function claimAssistantDeviceStep(workflowId: string, operationId: string, token: string) {
  const marker = `device_claim:${token}`;
  const owner = await prisma.assistantWorkflow.findUnique({ where: { id: workflowId }, select: { userId: true } });
  if (!owner) return false;
  return withActiveDeviceWrite(owner.userId, async tx => {
    const updated = await tx.assistantWorkflowStep.updateMany({ where: { workflowId, operationId, state: "WAITING_DEVICE", errorCode: null }, data: { errorCode: marker } });
    if (updated.count) return true;
    const saved = await tx.assistantWorkflowStep.findFirst({ where: { workflowId, operationId, state: "WAITING_DEVICE" }, select: { errorCode: true } });
    return saved?.errorCode === marker;
  });
}

export async function finishAssistantWorkflowStep(input: {
  userId: string; workflowId: string; stepId: string; state: "COMPLETED" | "WAITING_APPROVAL" | "WAITING_DEVICE" | "FAILED" | "OUTCOME_UNKNOWN";
  receiptId?: string; errorCode?: string; result?: unknown; planStepId?: string;
}) {
  return withActiveDeviceWrite(input.userId, async tx => {
    const workflow = await tx.assistantWorkflow.findFirst({ where: { id: input.workflowId, userId: input.userId }, select: { id: true } });
    if (!workflow) return false;
    const changed = await tx.assistantWorkflowStep.updateMany({ where: { id: input.stepId, workflowId: input.workflowId, state: "RUNNING" },
      data: { state: input.state, receiptId: input.receiptId, errorCode: input.errorCode,
        completedAt: ["OUTCOME_UNKNOWN", "WAITING_DEVICE", "WAITING_APPROVAL"].includes(input.state) ? null : new Date() } });
    if (!changed.count) return false;
    await tx.assistantWorkflowEvent.create({ data: { workflowId: input.workflowId, state: input.state,
      code: input.state === "OUTCOME_UNKNOWN" ? "workflow_step_outcome_unknown" : input.state === "WAITING_DEVICE"
        ? "workflow_step_waiting_device" : input.state === "WAITING_APPROVAL" ? "workflow_step_waiting_approval" : "workflow_step_finished",
      detailsJson: { stepId: input.stepId, ...(input.receiptId ? { receiptId: input.receiptId } : {}),
        ...(input.errorCode ? { errorCode: input.errorCode } : {}),
        ...(input.planStepId ? { planStepId: input.planStepId } : {}),
        ...(input.result !== undefined ? { result: JSON.parse(JSON.stringify(input.result)) } : {}) } } });
    return true;
  });
}

export async function retryFailedAssistantWorkflowStep(input: {
  userId: string; workflowId: string; stepId: string; operationId: string;
}) {
  return withActiveDeviceWrite(input.userId, async tx => {
    const workflow = await tx.assistantWorkflow.findFirst({ where: { id: input.workflowId, userId: input.userId }, select: { id: true } });
    if (!workflow) return false;
    const operation = await tx.assistantActionLog.findFirst({ where: { userId: input.userId, workflowId: input.workflowId,
      operationId: input.operationId }, select: { id: true } });
    if (operation) return false;
    const changed = await tx.assistantWorkflowStep.updateMany({ where: { id: input.stepId, workflowId: input.workflowId,
      operationId: input.operationId, state: "FAILED", receiptId: null },
      data: { state: "RUNNING", errorCode: null, completedAt: null } });
    if (!changed.count) return false;
    await tx.assistantWorkflowEvent.create({ data: { workflowId: input.workflowId, state: "EXECUTING",
      code: "workflow_failed_step_resumed", detailsJson: { stepId: input.stepId, operationId: input.operationId } } });
    return true;
  });
}


/** Persist the exact validated provider plan and its minimal execution scene for safe continuation. */
export async function saveAssistantWorkflowPlan(input: { userId: string; workflowId: string; planVersion: number; fingerprint: string; plan: unknown; scene: unknown; executionGrounding?: WorkflowExecutionGrounding }) {
  if (input.planVersion !== 1 || !/^[a-f0-9]{64}$/.test(input.fingerprint) ||
      (input.executionGrounding !== undefined && input.executionGrounding !== "exact-named-task-v1")) throw new Error("Invalid workflow plan binding");
  return withActiveDeviceWrite(input.userId, async tx => {
    // Serialize the immutable plan binding with cancellation and step admission.
    const locked = await tx.assistantWorkflow.updateMany({ where: { id: input.workflowId, userId: input.userId,
      status: { in: ["EXECUTING", "VALIDATING"] } }, data: { updatedAt: new Date() } });
    if (!locked.count) throw new Error("Workflow is not accepting a plan");
    const previous = await tx.assistantWorkflowEvent.findFirst({ where: { workflowId: input.workflowId, code: "workflow_plan_validated" }, orderBy: { createdAt: "desc" } });
    if (previous) {
      const details = previous.detailsJson as Record<string, unknown> | null;
      if (details?.fingerprint !== input.fingerprint || details.executionGrounding !== input.executionGrounding) throw new Error("A different plan is already bound to this workflow");
      return false;
    }
    await tx.assistantWorkflowEvent.create({ data: { workflowId: input.workflowId, state: "VALIDATING", code: "workflow_plan_validated",
      detailsJson: JSON.parse(JSON.stringify({ planVersion: input.planVersion, fingerprint: input.fingerprint, plan: input.plan, scene: input.scene, executionGrounding: input.executionGrounding })) } });
    return true;
  });
}

export function isUnboundWorkflowRead(capabilityId: string) {
  return capabilityId === "tasks.priority.resolve" || Object.values(ASSISTANT_CAPABILITY_METADATA).some(capability =>
    capability.id === capabilityId && capability.policy === "read");
}

export async function getSavedAssistantWorkflowPlan(userId: string, workflowId: string) {
  const workflow = await prisma.assistantWorkflow.findFirst({ where: { id: workflowId, userId }, select: { id: true, status: true, requestId: true } });
  if (!workflow) return null;
  const [event, steps, events] = await Promise.all([
    prisma.assistantWorkflowEvent.findFirst({ where: { workflowId, code: "workflow_plan_validated" }, orderBy: { createdAt: "desc" }, select: { detailsJson: true } }),
    prisma.assistantWorkflowStep.findMany({ where: { workflowId }, orderBy: { ordinal: "asc" }, select: { id: true, capabilityId: true, state: true, receiptId: true } }),
    prisma.assistantWorkflowEvent.findMany({ where: { workflowId, code: { in: ["workflow_step_started", "workflow_step_finished", "workflow_approval_step_committed"] } },
      select: { code: true, state: true, detailsJson: true } }),
  ]);
  const details = event?.detailsJson as Record<string, unknown> | null;
  if (!details || details.planVersion !== 1 || typeof details.fingerprint !== "string" || !details.plan || !details.scene) return null;
  const progress = reconstructWorkflowProgress(details.plan, details.fingerprint, steps, events, isUnboundWorkflowRead);
  if (details.executionGrounding !== undefined && details.executionGrounding !== "exact-named-task-v1") return null;
  return { workflow, plan: details.plan, scene: details.scene, fingerprint: details.fingerprint,
    executionGrounding: details.executionGrounding as WorkflowExecutionGrounding | undefined, ...progress };
}
