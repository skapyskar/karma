import { withTaskTransaction, createTasksForUser, deleteTaskForUser, updateTaskForUser, uncompleteTaskForUser,
  TaskDomainError, type UpdateTaskInput } from "../services/taskService";
import type { Prisma } from "../../../prisma/generated/client";
import { MAX_TIMETABLE_PERIODS, timetableTasks } from "./timetable";
import { findTimetableConflict } from "./timetableConflicts";
import { deadlineFor, expandWeeklyOccupancy, validateScheduleSlots, type TimeWindow } from "./schedule";
import { assistantOperationFingerprint } from "./operationReceipt";
import { isUnboundWorkflowRead, transitionAssistantWorkflowTx } from "./workflow";
import { reconstructWorkflowProgress } from "./workflowProgress";
import { canonicalizeAssistantTaskScheduleUpdate } from "./taskScheduleUpdate";

type Change =
  | { kind: "delete"; taskId: string; importVersion?: number; timeZone?: string }
  | { kind: "undo_progress"; taskId: string; count: number }
  | { kind: "update"; taskId: string; input: UpdateTaskInput };
type SavedChange = Change & { version: number; title: string };
type Proposal = { changes: SavedChange[]; undoLogId?: string; schedule?: { timeZone: string; windows: TimeWindow[] } };
type OperationIdentity = { operationId?: string; requestId?: string; workflowId?: string; toolName: string;
  arguments?: Record<string, unknown>; timeZone?: string };

function timetableTimeZone(items: unknown): string | undefined {
  if (!Array.isArray(items)) return undefined;
  const zones = items.map(item => item && typeof item === "object" && !Array.isArray(item)
    ? (item as Record<string, unknown>).timeZone : undefined);
  if (zones.every(zone => zone === undefined)) return undefined;
  if (zones.some(zone => typeof zone !== "string" || zone !== zones[0])) {
    throw new TaskDomainError("The timetable approval contains inconsistent timezone details. Request a fresh preview.", 409);
  }
  return zones[0] as string;
}

async function rejectTimetableConflicts(tx: Prisma.TransactionClient, userId: string, tasks: Awaited<ReturnType<typeof timetableTasks>>) {
  const existing = await tx.task.findMany({ where: { userId, isCompleted: false,
    plannedStartTime: { not: null }, plannedEndTime: { not: null } },
  take: 2_001,
  select: { title: true, type: true, repeatDays: true, plannedStartTime: true, plannedEndTime: true } });
  if (existing.length > 2_000) {
    throw new TaskDomainError("Too many scheduled commitments to check this import safely. Narrow the import or review your schedule first.", 409);
  }
  const conflict = findTimetableConflict(tasks, existing);
  if (conflict) {
    const message = conflict.kind === "duplicate"
      ? `This timetable already contains “${conflict.title}” at the same time. Remove the duplicate and preview again.`
      : `This timetable overlaps “${conflict.title}”. Resolve the time conflict and preview again.`;
    throw new TaskDomainError(message, 409);
  }
}

async function completeApprovalStep(tx: Prisma.TransactionClient, workflowId: string | null, receiptId: string, appliedCount: number) {
  if (!workflowId) return { resumable: false };
  const pending = await tx.assistantWorkflowStep.findFirst({ where: { workflowId, receiptId, state: "WAITING_APPROVAL" }, select: { id: true } });
  if (!pending) return { resumable: false };
  const started = await tx.assistantWorkflowEvent.findFirst({ where: { workflowId, code: "workflow_step_started",
    detailsJson: { path: ["stepId"], equals: pending.id } }, select: { detailsJson: true } });
  const startedDetails = started?.detailsJson as Record<string, unknown> | null;
  const planStepId = typeof startedDetails?.planStepId === "string" ? startedDetails.planStepId : undefined;
  const changed = await tx.assistantWorkflowStep.updateMany({ where: { id: pending.id, workflowId, state: "WAITING_APPROVAL" },
    data: { state: "COMPLETED", completedAt: new Date(), errorCode: null } });
  if (!changed.count) return { resumable: false };
  await tx.assistantWorkflowEvent.create({ data: { workflowId, state: "COMPLETED",
    code: "workflow_approval_step_committed", detailsJson: { stepId: pending.id, receiptId, result: { appliedCount }, ...(planStepId && { planStepId }) } } });
  if (!planStepId) return { resumable: false };
  const saved = await tx.assistantWorkflowEvent.findFirst({ where: { workflowId, code: "workflow_plan_validated" }, orderBy: { createdAt: "desc" }, select: { detailsJson: true } });
  const details = saved?.detailsJson as Record<string, unknown> | null;
  const plan = details?.plan as { steps?: Array<{ id?: string }> } | undefined;
  if (!Array.isArray(plan?.steps) || typeof details?.fingerprint !== "string") return { resumable: true };
  const [steps, events] = await Promise.all([
    tx.assistantWorkflowStep.findMany({ where: { workflowId }, select: { id: true, capabilityId: true, state: true, receiptId: true } }),
    tx.assistantWorkflowEvent.findMany({ where: { workflowId, code: { in: ["workflow_step_started", "workflow_step_finished", "workflow_approval_step_committed"] } },
      select: { code: true, state: true, detailsJson: true } }),
  ]);
  const progress = reconstructWorkflowProgress(plan, details.fingerprint, steps, events, isUnboundWorkflowRead);
  const done = new Set(progress.completedStepIds);
  // Never report the whole plan committed on incomplete or conflicting evidence.
  // The continuation gate will stop safely and preserve the approved receipt.
  return { resumable: !!progress.recoveryBlocker || plan.steps.some(step => typeof step.id !== "string" || !done.has(step.id)) };
}

async function validateChanges(tx: Prisma.TransactionClient, userId: string, changes: Change[], schedule?: Proposal["schedule"], canonicalizeScheduling = false) {
  const importUndo = changes.every(change => change.kind === "delete" && change.importVersion !== undefined);
  const limit = importUndo ? MAX_TIMETABLE_PERIODS : 30;
  const ids = changes.map(change => change.taskId);
  if (!changes.length || changes.length > limit || new Set(ids).size !== changes.length) {
    throw new TaskDomainError(`Select between 1 and ${limit} distinct tasks`);
  }
  const importConflict = () => new TaskDomainError("An imported task was changed, removed, or logged. Review the timetable in Tasks before removing entries.", 409);
  if (importUndo) {
    const occurrence = await tx.task.findFirst({ where: { userId, templateId: { in: ids } }, select: { id: true } });
    if (occurrence) throw importConflict();
  }
  const saved: SavedChange[] = [];
  for (const change of changes) {
    const task = await tx.task.findFirst({ where: { userId, id: change.taskId } });
    if (change.kind === "delete" && change.importVersion !== undefined &&
        (!task || task.version !== change.importVersion || task.isCompleted || task.completedFrequency > 0)) {
      throw importConflict();
    }
    if (!task) throw new TaskDomainError("Task unavailable", 404);
    if (change.kind === "update" && change.input.plannedStartTime) {
      const start = new Date(change.input.plannedStartTime);
      const end = new Date(change.input.plannedEndTime ?? "");
      const timeZone = schedule?.timeZone ?? "UTC";
      const deadline = deadlineFor(task, timeZone);
      if (task.isCompleted || task.type === "WEEKLY" || !Number.isFinite(end.getTime()) ||
          start.getTime() < Date.now() || !(end > start) || end.getTime() > deadline ||
          (schedule && schedule.windows.length > 0 && !schedule.windows.some(window =>
            start.getTime() >= Date.parse(window.start) && end.getTime() <= Date.parse(window.end))) ||
          (schedule ? end.getTime() - start.getTime() !== (task.allocatedDuration ?? 30) * 60_000
            : end.getTime() - start.getTime() < (task.allocatedDuration ?? 30) * 60_000)) {
        throw new TaskDomainError("Slot violates task duration, availability or deadline");
      }
      const overlap = await tx.task.findFirst({ where: { userId, isCompleted: false,
        id: { notIn: changes.map(c => c.taskId) }, plannedStartTime: { lt: end }, plannedEndTime: { gt: start } } });
      if (overlap) throw new TaskDomainError("Slot overlaps an existing commitment");
    }
    let canonicalChange = change;
    if (canonicalizeScheduling && change.kind === "update") {
      const canonical = canonicalizeAssistantTaskScheduleUpdate(task, change.input);
      if (!canonical.valid) throw new TaskDomainError(canonical.error, 409);
      canonicalChange = { ...change, input: canonical.input };
    }
    saved.push({ ...canonicalChange, version: task.version, title: task.title });
  }
  return saved;
}

export function proposeChanges(userId: string, changes: Change[], undoLogId?: string, schedule?: Proposal["schedule"], identity?: OperationIdentity) {
  return withTaskTransaction(userId, async tx => {
    const operationFingerprint = identity?.operationId && identity.arguments
      ? assistantOperationFingerprint(identity.toolName, identity.arguments) : undefined;
    if (identity?.operationId) {
      const existing = await tx.assistantActionLog.findUnique({ where: { userId_operationId: { userId, operationId: identity.operationId } } });
      if (existing) {
        if (existing.toolName === "pending_approval" && existing.undone) {
          throw new TaskDomainError("This proposal was superseded. Request a fresh preview.", 409);
        }
        if (existing.toolName !== "pending_approval" || existing.operationFingerprint !== operationFingerprint) {
          if (existing.toolName === "approved" && existing.operationFingerprint === operationFingerprint && existing.resultJson) {
            const receipt = existing.resultJson as { appliedCount?: number } | null;
            return { alreadyApplied: true, appliedCount: receipt?.appliedCount ?? 0 };
          }
          throw new TaskDomainError("Assistant operation ID was reused with different proposal details", 409);
        }
        if (existing.createdAt.getTime() <= Date.now() - 300_000) throw new TaskDomainError("This proposal expired. Request a fresh preview.", 409);
        const previous = existing.argsJson as unknown as Proposal;
        return { requiresConfirmation: true, approvalId: existing.id, changes: previous.changes };
      }
    }
    // Canonical domain-derived destination is recorded inside the same account
    // transaction as the approved version, never inferred after confirmation.
    const saved = await validateChanges(tx, userId, changes, schedule, identity?.toolName === "update_task");
    const proposal = { changes: saved, undoLogId, schedule };
    const row = await tx.assistantActionLog.create({ data: { userId, requestId: identity?.requestId, workflowId: identity?.workflowId,
      operationId: identity?.operationId, operationFingerprint, toolName: "pending_approval",
      argsJson: JSON.parse(JSON.stringify(proposal)) } });
    return { requiresConfirmation: true, approvalId: row.id, changes: saved };
  });
}

export function approveChanges(userId: string, approvalId: string) {
  return withTaskTransaction(userId, async tx => {
    const row = await tx.assistantActionLog.findFirst({ where: { id: approvalId, userId,
      toolName: { in: ["pending_approval", "pending_timetable", "approved_timetable", "approved"] } } });
    if (row?.toolName === "approved_timetable") {
      return { appliedCount: timetableTasks(row.argsJson).length };
    }
    if (row?.toolName === "approved" && row.resultJson !== null) {
      const receipt = row.resultJson as { appliedCount?: unknown };
      if (typeof receipt.appliedCount === "number") return { appliedCount: receipt.appliedCount };
    }
    if (row?.undone && row.toolName === "approved") {
      const proposal = row.argsJson as unknown as Proposal;
      if (Array.isArray(proposal?.changes)) return { appliedCount: proposal.changes.length };
    }
    if (!row || row.undone || row.createdAt.getTime() <= Date.now() - 300_000)
      throw new TaskDomainError("Approval unavailable or expired. Request a fresh preview.", 409);
    if (row.workflowId) {
      const workflowReady = await tx.assistantWorkflow.updateMany({ where: { id: row.workflowId, userId, status: "AWAITING_APPROVAL" },
        data: { updatedAt: new Date() } });
      if (!workflowReady.count) throw new TaskDomainError("This request was cancelled or is no longer awaiting approval. Check its saved status before continuing.", 409);
      const step = await tx.assistantWorkflowStep.findFirst({ where: { workflowId: row.workflowId, receiptId: row.id,
        state: "WAITING_APPROVAL", ...(row.operationId ? { operationId: row.operationId } : {}) },
        select: { id: true } });
      if (!step) throw new TaskDomainError("This approval is no longer attached to its pending workflow step. Request a fresh preview.", 409);
      const startedEvents = await tx.assistantWorkflowEvent.findMany({ where: { workflowId: row.workflowId,
        code: "workflow_step_started" }, select: { detailsJson: true }, orderBy: { createdAt: "desc" } });
      const bound = startedEvents.some(event => {
        const details = event.detailsJson;
        return details !== null && typeof details === "object" && !Array.isArray(details) &&
          (details as Record<string, unknown>).stepId === step.id &&
          (details as Record<string, unknown>).planVersion === 1 &&
          typeof (details as Record<string, unknown>).planFingerprint === "string" &&
          /^[a-f0-9]{64}$/.test((details as Record<string, unknown>).planFingerprint as string);
      });
      if (!bound) throw new TaskDomainError("This approval has no valid plan binding. Request a fresh preview.", 409);
    }
    if (row.toolName === "pending_timetable") {
      const tasks = timetableTasks(row.argsJson);
      const timeZone = timetableTimeZone(row.argsJson);
      await rejectTimetableConflicts(tx, userId, tasks);
      const created = await createTasksForUser(userId, tasks, tx, timeZone);
      await tx.assistantActionLog.update({ where: { id: row.id }, data: { toolName: "approved_timetable",
        resultJson: { appliedCount: created.length },
        undoJson: { operation: "DELETE_TIMETABLE", tasks: created.map(({ id, version }) => ({ id, version })) } } });
      const continuation = await completeApprovalStep(tx, row.workflowId, row.id, tasks.length);
      if (row.workflowId) await transitionAssistantWorkflowTx(tx, userId, row.workflowId,
        continuation.resumable ? "AUTHORIZED" : "COMMITTED", continuation.resumable ? "approval_authorized_continuation" : "approval_committed", { appliedCount: tasks.length });
      return { appliedCount: tasks.length };
    }
    const proposal = row.argsJson as unknown as Proposal;
    const current = await validateChanges(tx, userId, proposal.changes, proposal.schedule);
    const scheduleChanges = current.filter(change => change.kind === "update" && change.input.plannedStartTime);
    if (scheduleChanges.length) {
      const slots = scheduleChanges.map(change => ({ taskId: change.taskId,
        start: new Date(change.kind === "update" ? change.input.plannedStartTime! : 0).toISOString(),
        end: new Date(change.kind === "update" ? change.input.plannedEndTime! : 0).toISOString() }));
      const checked = validateScheduleSlots(slots);
      if (!checked.valid) throw new TaskDomainError(checked.reason ?? "Schedule slots overlap", 409);
      const earliest = new Date(Math.min(...slots.map(slot => Date.parse(slot.start))));
      const latest = new Date(Math.max(...slots.map(slot => Date.parse(slot.end))));
      const changedIds = scheduleChanges.map(change => change.taskId);
      const existing = await tx.task.findMany({ where: { userId, isCompleted: false, id: { notIn: changedIds },
        plannedStartTime: { lt: latest }, plannedEndTime: { gt: earliest } },
        select: { plannedStartTime: true, plannedEndTime: true } });
      if (slots.some(slot => existing.some(task => Date.parse(slot.start) < task.plannedEndTime!.getTime() &&
          Date.parse(slot.end) > task.plannedStartTime!.getTime()))) {
        throw new TaskDomainError("A scheduled commitment changed. Request a fresh plan.", 409);
      }
      if (proposal.schedule) {
        const recurring = await tx.task.findMany({ where: { userId, type: "WEEKLY", plannedStartTime: { not: null }, plannedEndTime: { not: null } },
          select: { plannedStartTime: true, plannedEndTime: true, repeatDays: true }, take: 121 });
        if (recurring.length > 120) throw new TaskDomainError("Too many recurring commitments to validate this approval safely. Request a narrower plan.", 409);
        const recurringSlots = expandWeeklyOccupancy(recurring as Array<{ plannedStartTime: Date; plannedEndTime: Date; repeatDays: string | null }>,
          proposal.schedule.windows, proposal.schedule.timeZone);
        if (slots.some(slot => recurringSlots.some(fixed => Date.parse(slot.start) < Date.parse(fixed.end) &&
            Date.parse(slot.end) > Date.parse(fixed.start)))) {
          throw new TaskDomainError("A recurring class changed. Request a fresh plan.", 409);
        }
      }
    }
    if (current.some((c, i) => c.version !== proposal.changes[i].version)) {
      throw new TaskDomainError("Tasks changed. Request a fresh preview.", 409);
    }
    if (proposal.undoLogId) {
      const consumed = await tx.assistantActionLog.updateMany({ where: { userId, id: proposal.undoLogId, undone: false },
        data: { undone: true } });
      if (!consumed.count) throw new TaskDomainError("Action already undone", 409);
    }
    const batchUndo: Array<{ taskId: string; expectedVersion: number; input: UpdateTaskInput }> = [];
    for (const c of current) {
      if (c.kind === "delete") await deleteTaskForUser(userId, c.taskId, tx, c.timeZone);
      else if (c.kind === "undo_progress") await uncompleteTaskForUser(userId, c.taskId, c.count, tx);
      else {
        const before = await tx.task.findFirst({ where: { userId, id: c.taskId }, select: {
          title: true, description: true, venue: true, type: true, tier: true, category: true, plannedDate: true,
          plannedStartTime: true, plannedEndTime: true, deadline: true, scheduledDate: true, deadlineTime: true,
          repeatDays: true, allocatedDuration: true, frequency: true,
        } });
        if (!before) throw new TaskDomainError("A task disappeared while applying the approved batch", 409);
        const updated = await updateTaskForUser(userId, { ...c.input, taskId: c.taskId, expectedVersion: c.version,
          timeZone: c.input.timeZone ?? proposal.schedule?.timeZone }, tx);
        batchUndo.push({ taskId: c.taskId, expectedVersion: updated.version,
          input: { taskId: c.taskId, ...before, timeZone: c.input.timeZone ?? proposal.schedule?.timeZone } });
      }
    }
    const undoJson = current.length > 0 && current.every(change => change.kind === "update")
      ? { operation: "UPDATE_TASKS", tasks: batchUndo } : undefined;
    await tx.assistantActionLog.update({ where: { id: row.id }, data: { undone: false, toolName: "approved",
      resultJson: { appliedCount: current.length }, ...(undoJson && { undoJson: JSON.parse(JSON.stringify(undoJson)) as Prisma.InputJsonValue }) } });
    const continuation = await completeApprovalStep(tx, row.workflowId, row.id, current.length);
    if (row.workflowId) await transitionAssistantWorkflowTx(tx, userId, row.workflowId,
      continuation.resumable ? "AUTHORIZED" : "COMMITTED", continuation.resumable ? "approval_authorized_continuation" : "approval_committed", { appliedCount: current.length });
    return { appliedCount: current.length };
  }, undefined, 20_000);
}

export function invalidatePendingApproval(userId: string, approvalId: string) {
  return withTaskTransaction(userId, async tx => {
    const row = await tx.assistantActionLog.findFirst({ where: { id: approvalId, userId,
      toolName: { in: ["pending_approval", "pending_timetable"] }, undone: false,
      createdAt: { gt: new Date(Date.now() - 300_000) } }, select: { id: true, workflowId: true } });
    if (!row) return { invalidated: false };
    const changed = await tx.assistantActionLog.updateMany({
      where: { id: row.id, userId, toolName: { in: ["pending_approval", "pending_timetable"] }, undone: false,
        createdAt: { gt: new Date(Date.now() - 300_000) } },
      data: { undone: true },
    });
    if (changed.count && row.workflowId) {
      await tx.assistantWorkflowStep.updateMany({ where: { workflowId: row.workflowId, receiptId: row.id, state: "WAITING_APPROVAL" },
        data: { state: "CANCELLED", errorCode: "approval_superseded", completedAt: new Date() } });
      await transitionAssistantWorkflowTx(tx, userId, row.workflowId, "CANCELLED", "approval_superseded", { approvalId: row.id });
    }
    return { invalidated: changed.count === 1 };
  });
}

export function proposeTimetable(userId: string, items: unknown, identity?: OperationIdentity) {
  const tasks = timetableTasks(items);
  const savedItems = identity?.timeZone && Array.isArray(items)
    ? items.map(item => ({ ...(item as Record<string, unknown>), timeZone: identity.timeZone }))
    : items;
  return withTaskTransaction(userId, async tx => {
    const operationFingerprint = identity?.operationId && identity.arguments
      ? assistantOperationFingerprint(identity.toolName, identity.arguments) : undefined;
    if (identity?.operationId) {
      const existing = await tx.assistantActionLog.findUnique({ where: { userId_operationId: { userId, operationId: identity.operationId } } });
      if (existing) {
        if (existing.toolName === "approved_timetable" && existing.operationFingerprint === operationFingerprint && existing.resultJson) {
          const receipt = existing.resultJson as { appliedCount?: number };
          return { alreadyApplied: true, appliedCount: receipt.appliedCount ?? 0 };
        }
        if (existing.toolName !== "pending_timetable" || existing.operationFingerprint !== operationFingerprint) {
          throw new TaskDomainError("Assistant operation ID was reused with different timetable details", 409);
        }
        if (existing.createdAt.getTime() <= Date.now() - 300_000) throw new TaskDomainError("This timetable preview expired. Request a fresh preview.", 409);
        const previousTasks = timetableTasks(existing.argsJson);
        await rejectTimetableConflicts(tx, userId, previousTasks);
        return { approvalId: existing.id, requiresConfirmation: true,
          changes: previousTasks.map(({ title, type, tier, venue, plannedStartTime, plannedEndTime }) => ({
            kind: "timetable", title, input: { type, tier, venue, start: plannedStartTime, end: plannedEndTime },
          })) };
      }
    }
    await rejectTimetableConflicts(tx, userId, tasks);
    const row = await tx.assistantActionLog.create({ data: {
      userId, requestId: identity?.requestId, workflowId: identity?.workflowId, operationId: identity?.operationId, operationFingerprint,
      toolName: "pending_timetable", argsJson: JSON.parse(JSON.stringify(savedItems)),
    } });
    return { approvalId: row.id, requiresConfirmation: true,
      changes: tasks.map(({ title, type, tier, venue, plannedStartTime, plannedEndTime }) => ({
        kind: "timetable", title, input: { type, tier, venue, start: plannedStartTime, end: plannedEndTime },
      })) };
  });
}

/** Resolve an exact provider retry before task lookups or proposal validation can fail on already-applied state. */
export function replayAssistantOperation(userId: string, toolName: string, args: Record<string, unknown>, operationId: string) {
  return withTaskTransaction(userId, async tx => {
    const row = await tx.assistantActionLog.findUnique({ where: { userId_operationId: { userId, operationId } } });
    if (!row) return null;
    if (row.operationFingerprint !== assistantOperationFingerprint(toolName, args)) {
      throw new TaskDomainError("Assistant operation ID was reused with different arguments", 409);
    }
    if (row.toolName === "pending_approval") {
      if (row.undone) throw new TaskDomainError("This proposal was superseded. Request a fresh preview.", 409);
      if (row.createdAt.getTime() <= Date.now() - 300_000) throw new TaskDomainError("This proposal expired. Request a fresh preview.", 409);
      const proposal = row.argsJson as unknown as Proposal;
      return { ok: true as const, result: { approvalId: row.id, requiresConfirmation: true, changes: proposal.changes }, logId: row.id };
    }
    if (row.toolName === "pending_timetable") {
      if (row.createdAt.getTime() <= Date.now() - 300_000) throw new TaskDomainError("This timetable preview expired. Request a fresh preview.", 409);
      const tasks = timetableTasks(row.argsJson);
      await rejectTimetableConflicts(tx, userId, tasks);
      return { ok: true as const, result: { approvalId: row.id, requiresConfirmation: true,
        changes: tasks.map(({ title, type, tier, venue, plannedStartTime, plannedEndTime }) => ({
          kind: "timetable", title, input: { type, tier, venue, start: plannedStartTime, end: plannedEndTime },
        })) }, logId: row.id };
    }
    if (row.toolName === "approved" || row.toolName === "approved_timetable") {
      const receipt = row.resultJson as { appliedCount?: number } | null;
      return { ok: true as const, result: { alreadyApplied: true, appliedCount: receipt?.appliedCount ?? 0 }, logId: row.id };
    }
    if (row.toolName === toolName && row.resultJson !== null) {
      return { ok: true as const, result: row.resultJson, logId: row.id };
    }
    throw new TaskDomainError("This assistant operation has no confirmed result. Check its current status before retrying.", 409);
  });
}
