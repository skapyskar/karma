import { dispatchAudioCommandVerified, resolveMusicTrack, searchMusicTracks, type AudioCommand } from "./audioCommands";
import { dispatchFocusCommandAsync } from "./focusCommands";
import { parseRoutineDeviceAction, validRoutineDeviceReceipt, type RoutineDeviceReceipt } from "./routineDeviceAction";
import { forgetFocusCompletion, forgetFocusWait, pendingFocusWaits, readFocusCompletion, rememberFocusCompletion, rememberFocusWait, validFocusCompletionEvidence, type FocusCompletionEvidence } from "./focusWorkflowWait";
import { canReapplyConflict, resolveConflict } from "../offline/syncEngine";
import { getOutbox } from "../offline/db";

/** Resume a confirmed run without replaying an action whose outcome is uncertain. */
export async function runRoutineWithDeviceActions(userId: string, routineId: string, body: Record<string, unknown>) {
  // Serialize same-account runs across tabs before inspecting the local receipt.
  // The server claim separately excludes other installations.
  if (typeof navigator !== "undefined" && navigator.locks) {
    return navigator.locks.request(`skar:routine:${userId}:${String(body.requestId)}`, () => runClaimedRoutine(userId, routineId, body));
  }
  return runClaimedRoutine(userId, routineId, body);
}

/** Execute a server-claimed one-off device action through the same app adapters and local receipt cache. */
export async function runAssistantWorkflowWithDeviceActions(userId: string, requestId: string, initialAction: unknown, completedFocus?: FocusCompletionEvidence) {
  if (typeof navigator === "undefined" || !navigator.locks) {
    throw new Error("This browser cannot safely coordinate device actions. Continue this workflow on a supported device.");
  }
  return navigator.locks.request(`skar:workflow-device:${userId}:${requestId}`, async () => {
    let actionValue = initialAction;
    for (let count = 0; count < 8; count++) {
      const action = parseRoutineDeviceAction(actionValue);
      if (!action) throw new Error("The pending device action is invalid. Check workflow history.");
      let focusEvidence: FocusCompletionEvidence | undefined;
      if (action.capabilityId === "focus.wait_for_completion") {
        const sessionId = String(action.input.sessionId);
        const candidate = completedFocus && validFocusCompletionEvidence(completedFocus) && completedFocus.sessionId === sessionId
          ? completedFocus : readFocusCompletion(localStorage, userId, sessionId);
        if (!candidate) {
          if (!rememberFocusWait(localStorage, userId, requestId, action)) throw new Error("The Focus continuation could not be saved on this device. The workflow remains waiting; check its status before retrying.");
          return { status: "WAITING_DEVICE", waitingFor: "FOCUS_COMPLETION", sessionId };
        }
        focusEvidence = candidate;
      }
      const claimKey = `skar:device-claim:${userId}:${action.actionId}`;
      let claimToken = localStorage.getItem(claimKey);
      if (!claimToken) { claimToken = crypto.randomUUID(); localStorage.setItem(claimKey, claimToken); }
      const claimResponse = await fetch("/api/assistant/workflow/device", {
        method: "POST", headers: { "Content-Type": "application/json", "X-Karma-Account": userId },
        body: JSON.stringify({ requestId, claimAction: { actionId: action.actionId, token: claimToken } }),
      });
      const claimResult = await claimResponse.json().catch(() => null);
      if (!claimResponse.ok || claimResult?.status !== "CLAIMED") throw new Error(claimResult?.error ?? "Could not claim the device action.");
      const receipt = await executeDeviceAction(userId, action, focusEvidence);
      const response = await fetch("/api/assistant/workflow/device", {
        method: "POST", headers: { "Content-Type": "application/json", "X-Karma-Account": userId },
        body: JSON.stringify({ requestId, deviceReceipt: receipt, claimToken }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || typeof data?.status !== "string") throw new Error(data?.error ?? "Workflow continuation could not be confirmed.");
      if (action.capabilityId === "focus.wait_for_completion") forgetFocusWait(localStorage, userId, requestId, action.actionId);
      if (data.status !== "WAITING_DEVICE") {
        const syncSummary = syncConflictDeviceSummary(data);
        return syncSummary ? { ...data, deviceSummary: syncSummary } : data;
      }
      actionValue = data.pendingAction;
    }
    throw new Error("The workflow has too many device steps. Check its saved status.");
  });
}

function syncConflictDeviceSummary(value: unknown): string | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const continuation = (value as Record<string, unknown>).continuation;
  if (!continuation || typeof continuation !== "object" || Array.isArray(continuation)) return null;
  const outcomes = (continuation as Record<string, unknown>).outcomes;
  if (!Array.isArray(outcomes)) return null;
  const conflictSteps = outcomes.filter(outcome => !!outcome && typeof outcome === "object" && !Array.isArray(outcome) &&
    ["sync.outbox.inspect", "sync.conflict.resolve"].includes(String((outcome as Record<string, unknown>).capabilityId)));
  if (!conflictSteps.length) return null;
  const latest = conflictSteps.at(-1) as Record<string, unknown>;
  const result = latest.result && typeof latest.result === "object" && !Array.isArray(latest.result)
    ? latest.result as Record<string, unknown> : null;
  const state = result?.state && typeof result.state === "object" && !Array.isArray(result.state)
    ? result.state as Record<string, unknown> : null;
  if (latest.capabilityId === "sync.conflict.resolve" && state) {
    const title = typeof state.taskTitle === "string" ? ` for “${state.taskTitle}”` : "";
    if (state.applied !== true) return `No conflict change was applied${title}; check the current sync panel before trying again.`;
    if (state.resolution === "keep_server") return `Kept the server version${title} and cleared that local conflict.`;
    if (state.resolution === "force_local") return `Reapplied the local change${title} as a new queued mutation. The server has not confirmed it yet.`;
    if (state.resolution === "discard_rejected") return `Discarded the server-rejected local change${title} from this device's outbox. This does not confirm a server change.`;
  }
  if (latest.capabilityId === "sync.outbox.inspect" && state && Array.isArray(state.conflicts)) {
    const conflicts = state.conflicts.filter(item => !!item && typeof item === "object" && !Array.isArray(item)) as Array<Record<string, unknown>>;
    if (!conflicts.length) return "There are no unresolved sync conflicts on this device.";
    const rows = conflicts.slice(0, 8).map(conflict => {
      const title = typeof conflict.localTitle === "string" ? conflict.localTitle :
        typeof conflict.serverTitle === "string" ? conflict.serverTitle : "task change";
      const canKeep = conflict.canKeepServer === true;
      const canReapply = conflict.canReapply === true;
      const choices = [canKeep && "keep the server version", canReapply && "reapply the local change",
        conflict.rejected === true && "discard the rejected local change"].filter(Boolean).join(" or ");
      return `• ${title}${choices ? ` — ${choices}` : " — manual review required"}`;
    });
    return `Unresolved sync conflicts on this device:\n${rows.join("\n")}${state.hasMore === true ? "\nMore conflicts are not shown here." : ""}`;
  }
  return null;
}

/** Persist the exact timer completion before retrying online workflow transport. */
export async function resumePendingFocusWorkflows(userId: string, completed?: FocusCompletionEvidence) {
  if (typeof window === "undefined" || !userId) return [];
  if (completed && validFocusCompletionEvidence(completed) && !rememberFocusCompletion(localStorage, userId, completed)) return [];
  const results: Array<{ requestId: string; status: string }> = [];
  for (const pending of pendingFocusWaits(localStorage, userId)) {
    const sessionId = String(pending.action.input.sessionId);
    const evidence = readFocusCompletion(localStorage, userId, sessionId);
    if (!evidence) continue;
    try {
      const result = await runAssistantWorkflowWithDeviceActions(userId, pending.requestId, pending.action, evidence);
      if (typeof result.status === "string") results.push({ requestId: pending.requestId, status: result.status });
      if (typeof result.status === "string") {
        const text = result.status === "COMMITTED" || result.status === "COMPLETED"
          ? "The Focus session finished, and the approved workflow continuation completed."
          : result.status === "PARTIALLY_COMMITTED"
            ? "The Focus session finished, but a later workflow step failed. Review the recorded workflow status; confirmed effects were kept."
            : result.status === "OUTCOME_UNKNOWN"
              ? "The Focus session finished, but a later action has an uncertain outcome. Check workflow status before retrying."
              : result.status === "WAITING_APPROVAL"
                ? "The Focus session finished. A dependent action still needs your approval."
                : `The Focus session finished. Workflow status: ${result.status}.`;
        window.dispatchEvent(new CustomEvent("karma:assistant-focus-workflow-resumed", { detail: {
          requestId: pending.requestId, status: result.status, text,
        } }));
      }
      const remains = pendingFocusWaits(localStorage, userId).some(item => item.action.input.sessionId === sessionId);
      if (!remains) forgetFocusCompletion(localStorage, userId, sessionId);
    } catch {
      // Keep both exact IDs and completion evidence for an online retry. The server receipt makes retries idempotent.
    }
  }
  return results;
}

async function runClaimedRoutine(userId: string, routineId: string, body: Record<string, unknown>) {
  let payload = body;
  for (let i = 0; i < 10; i++) {
    const response = await fetch(`/api/assistant/routines/${encodeURIComponent(routineId)}/run`, {
      method: "POST", headers: { "Content-Type": "application/json", "X-Karma-Account": userId }, body: JSON.stringify(payload),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data || typeof data.status !== "string") throw new Error(data?.error ?? "Routine status could not be confirmed.");
    if (body.checkOnly === true || data.status !== "WAITING_DEVICE") return data;
    if (typeof navigator === "undefined" || !navigator.locks) {
      throw new Error("This browser cannot safely coordinate routine device actions. Continue this run on a supported device.");
    }
    const action = parseRoutineDeviceAction(data.pendingAction);
    if (!action) throw new Error("The pending device action is invalid. Check the routine history.");
    const key = `skar:routine-device:${userId}:${action.actionId}`;
    const claimKey = `${key}:claim`;
    let claimToken = localStorage.getItem(claimKey);
    if (!claimToken) { claimToken = crypto.randomUUID(); localStorage.setItem(claimKey, claimToken); }
    const claimResponse = await fetch(`/api/assistant/routines/${encodeURIComponent(routineId)}/run`, {
      method: "POST", headers: { "Content-Type": "application/json", "X-Karma-Account": userId },
      body: JSON.stringify({ ...body, claimAction: { actionId: action.actionId, token: claimToken } }),
    });
    const claimResult = await claimResponse.json().catch(() => null);
    if (!claimResponse.ok || claimResult?.status !== "CLAIMED") throw new Error(claimResult?.error ?? "Could not claim the device action.");
    const receipt = await executeDeviceAction(userId, action);
    payload = { ...body, deviceReceipt: receipt, claimToken };
    delete payload.resumeRunId;
    delete payload.resumeConfirmed;
  }
  throw new Error("Routine has too many pending device actions. Check its history.");
}

async function executeDeviceAction(userId: string, action: NonNullable<ReturnType<typeof parseRoutineDeviceAction>>, focusCompletion?: FocusCompletionEvidence): Promise<RoutineDeviceReceipt> {
  const key = `skar:routine-device:${userId}:${action.actionId}`;
  const saved = localStorage.getItem(key);
  if (saved) {
    let parsed: unknown;
    try { parsed = JSON.parse(saved); } catch { parsed = null; }
    if (validRoutineDeviceReceipt(parsed)) return parsed;
    const mayResumeFocusWait = action.capabilityId === "focus.wait_for_completion" && validFocusCompletionEvidence(focusCompletion) &&
      focusCompletion.sessionId === action.input.sessionId;
    if (action.capabilityId !== "sync.outbox.inspect" && !mayResumeFocusWait) {
      return { actionId: action.actionId, ordinal: action.ordinal, success: false, message: "Action outcome is uncertain after interruption." };
    }
  }
  if (!saved) localStorage.setItem(key, "started");
  let success = false;
  let message = "The device action could not be confirmed.";
  let state: Record<string, unknown> | undefined;
  let appliedSeconds: number | undefined;
  let previousDurationSeconds: number | undefined;
  try {
    if (action.capabilityId === "sync.outbox.inspect") {
      const rows = await getOutbox(userId);
      const conflicts = rows.filter(row => row.rejected || !!row.conflictServerTask).slice(0, 8).map(row => {
        const server = row.conflictServerTask;
        const canKeepServer = !row.rejected && !!row.entityId && server?.id === row.entityId && Number.isSafeInteger(server?.version);
        return { clientMutationId: row.clientMutationId, operation: row.operation, ...(row.entityId ? { entityId: row.entityId } : {}),
          ...(typeof row.payload.title === "string" ? { localTitle: row.payload.title.slice(0, 120) } : {}),
          ...(typeof server?.title === "string" ? { serverTitle: server.title.slice(0, 120) } : {}),
          ...(row.rejected ? { rejected: true } : {}), canKeepServer, canReapply: canReapplyConflict(row) };
      });
      success = true;
      message = conflicts.length ? `Found ${conflicts.length} unresolved sync conflict${conflicts.length === 1 ? "" : "s"}.` : "There are no unresolved sync conflicts.";
      state = { conflicts, hasMore: rows.filter(row => row.rejected || !!row.conflictServerTask).length > conflicts.length };
    } else if (action.capabilityId === "sync.conflict.resolve") {
      const mutationId = String(action.input.clientMutationId);
      const resolution = action.input.resolution as "keep_server" | "force_local" | "discard_rejected";
      const rows = await getOutbox(userId);
      const conflict = rows.find(row => row.clientMutationId === mutationId && (row.rejected || !!row.conflictServerTask));
      const canKeepServer = !!conflict && !conflict.rejected && !!conflict.entityId && conflict.conflictServerTask?.id === conflict.entityId &&
        Number.isSafeInteger(conflict.conflictServerTask?.version);
      const canReapply = !!conflict && canReapplyConflict(conflict);
      let applied = false;
      let reason: string | undefined;
      let syncState = "unchanged";
      let pendingCount = rows.length;
      let replacementMutationId: string | null = null;
      let serverConfirmed = false;
      const taskTitle = typeof conflict?.payload.title === "string" ? conflict.payload.title.slice(0, 120)
        : typeof conflict?.conflictServerTask?.title === "string" ? conflict.conflictServerTask.title.slice(0, 120) : undefined;
      if (!conflict) reason = "not_current_conflict";
      else if (resolution === "keep_server" && !canKeepServer) reason = conflict.rejected ? "rejected_change_requires_manual_review" : "server_snapshot_unavailable";
      else if (resolution === "force_local" && !canReapply) reason = "change_cannot_be_reapplied";
      else if (resolution === "discard_rejected" && !conflict.rejected) reason = "change_was_not_server_rejected";
      else {
        // The workflow affects only the explicitly approved conflict. The
        // regular sync scheduler will send a reapplication later, without this
        // action unexpectedly uploading unrelated queued mutations.
        const resolved = await resolveConflict(userId, mutationId, resolution, { synchronizeAfter: false });
        applied = resolved.conflictResolution.applied;
        replacementMutationId = resolved.conflictResolution.replacementMutationId;
        syncState = resolved.state;
        pendingCount = resolved.pendingCount;
        serverConfirmed = applied && resolution === "keep_server" && canKeepServer;
        if (!applied) reason = "conflict_changed_before_resolution";
      }
      success = true;
      message = !applied ? "The requested conflict was not changed. Review the current sync panel." :
        resolution === "keep_server" ? "The server version was kept and the local conflict was cleared." :
          resolution === "force_local" ? "The local change was queued again; server confirmation is still pending." :
            "The server-rejected local outbox change was discarded; this does not confirm a server change.";
      state = { applied, mutationId, resolution, replacementMutationId, syncState, pendingCount, serverConfirmed,
        ...(taskTitle ? { taskTitle } : {}), ...(reason ? { reason } : {}) };
    } else if (action.capabilityId === "focus.wait_for_completion") {
      if (!validFocusCompletionEvidence(focusCompletion) || focusCompletion.sessionId !== action.input.sessionId) {
        throw new Error("The completed Focus session does not match this waiting workflow.");
      }
      success = true;
      message = "The exact Focus session reached its completed state on this device.";
      state = { state: "complete", sessionId: focusCompletion.sessionId, endedAt: focusCompletion.endedAt };
    } else if (action.capabilityId === "focus.start") {
      const result = await dispatchFocusCommandAsync({ kind: "start", minutes: Number(action.input.minutes) },
        typeof action.input.taskId === "string" && typeof action.input.taskTitle === "string" ? { id: action.input.taskId, title: action.input.taskTitle } : undefined,
        action.input.taskSelection === "none", userId);
      success = result.success; message = result.message; state = result.state as unknown as Record<string, unknown> | undefined;
    } else if (action.capabilityId === "focus.break-reminder") {
      const detail: { handled: boolean; expectedAccount: string; execute?: () => Promise<{ ok: boolean; message: string }> } = { handled: false, expectedAccount: userId };
      window.dispatchEvent(new CustomEvent("karma:schedule-focus-break-cue", { detail }));
      const result = detail.handled && detail.execute ? await detail.execute() : { ok: false, message: "An active Focus session is not available on this device." };
      success = result.ok;
      message = result.message;
    } else if (action.capabilityId === "audio.music.control") {
      const channel = action.input.channel;
      const operation = action.input.action;
      if (channel === "focus") {
        const command = operation === "status" ? { kind: "status" as const } : operation === "adjust"
          ? { kind: "adjust" as const, seconds: Number(action.input.seconds) }
          : { kind: operation as "pause" | "resume" | "stop" };
        const result = await dispatchFocusCommandAsync(command,undefined,false,userId);
        success = result.success; message = result.message; state = result.state as unknown as Record<string, unknown> | undefined;
        appliedSeconds = result.appliedSeconds; previousDurationSeconds = result.previousDurationSeconds;
      } else {
        if (channel === "music" && operation === "search") {
          const matches = searchMusicTracks(String(action.input.query));
          success = true; message = matches.length ? `Found ${matches.length} matching tracks.` : "No matching tracks were found.";
          state = { query: action.input.query, matches };
        } else {
        const selected = channel === "music" && operation === "select" && typeof action.input.trackName === "string"
          ? resolveMusicTrack(action.input.trackName) : null;
        const command: AudioCommand = channel === "ambience"
          ? operation === "status" ? { kind: "ambience", action: "status" }
            : operation === "volume" ? { kind: "ambience", action: "volume", key: action.input.key as "rain" | "fire" | "wind" | "ocean" | "master", value: Number(action.input.value) }
              : { kind: "ambience", key: action.input.key as "rain" | "fire" | "wind" | "ocean", enabled: operation === "ambience_on" }
          : operation === "status" ? { kind: "music", action: "status" }
            : operation === "volume" || operation === "volumeAdjust" ? { kind: "music", action: operation, value: Number(action.input.value) }
              : operation === "seek" ? { kind: "music", action: "seek", value: Number(action.input.value) }
                : operation === "shuffle" ? { kind: "music", action: "shuffle", enabled: Boolean(action.input.enabled) }
                  : operation === "repeat" ? { kind: "music", action: "repeat", mode: action.input.mode as "off" | "one" | "all" }
                  : operation === "select" && selected ? { kind: "music", action: "select", trackIndex: selected.index, trackName: selected.name }
                    : { kind: "music", action: operation as "play" | "pause" | "next" | "previous" };
        const result = await dispatchAudioCommandVerified(command);
        success = result.success; message = result.message; state = result.state;
        }
      }
    }
  } catch { message = "The device action outcome could not be confirmed."; }
  const receipt = { actionId: action.actionId, ordinal: action.ordinal, success, message: message.slice(0, 300), ...(state ? { state } : {}),
    ...(appliedSeconds !== undefined ? { appliedSeconds } : {}),
    ...(previousDurationSeconds !== undefined ? { previousDurationSeconds } : {}) };
  localStorage.setItem(key, JSON.stringify(receipt));
  return receipt;
}
