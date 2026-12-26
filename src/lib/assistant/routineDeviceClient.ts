import { dispatchAudioCommandVerified, resolveMusicTrack, searchMusicTracks, type AudioCommand } from "./audioCommands";
import { dispatchFocusCommandAsync } from "./focusCommands";
import { parseRoutineDeviceAction, validRoutineDeviceReceipt, type RoutineDeviceReceipt } from "./routineDeviceAction";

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
export async function runAssistantWorkflowWithDeviceActions(userId: string, requestId: string, initialAction: unknown) {
  if (typeof navigator === "undefined" || !navigator.locks) {
    throw new Error("This browser cannot safely coordinate device actions. Continue this workflow on a supported device.");
  }
  return navigator.locks.request(`skar:workflow-device:${userId}:${requestId}`, async () => {
    let actionValue = initialAction;
    for (let count = 0; count < 8; count++) {
      const action = parseRoutineDeviceAction(actionValue);
      if (!action) throw new Error("The pending device action is invalid. Check workflow history.");
      const claimKey = `skar:device-claim:${userId}:${action.actionId}`;
      let claimToken = localStorage.getItem(claimKey);
      if (!claimToken) { claimToken = crypto.randomUUID(); localStorage.setItem(claimKey, claimToken); }
      const claimResponse = await fetch("/api/assistant/workflow/device", {
        method: "POST", headers: { "Content-Type": "application/json", "X-Karma-Account": userId },
        body: JSON.stringify({ requestId, claimAction: { actionId: action.actionId, token: claimToken } }),
      });
      const claimResult = await claimResponse.json().catch(() => null);
      if (!claimResponse.ok || claimResult?.status !== "CLAIMED") throw new Error(claimResult?.error ?? "Could not claim the device action.");
      const receipt = await executeDeviceAction(userId, action);
      const response = await fetch("/api/assistant/workflow/device", {
        method: "POST", headers: { "Content-Type": "application/json", "X-Karma-Account": userId },
        body: JSON.stringify({ requestId, deviceReceipt: receipt, claimToken }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || typeof data?.status !== "string") throw new Error(data?.error ?? "Workflow continuation could not be confirmed.");
      if (data.status !== "WAITING_DEVICE") return data;
      actionValue = data.pendingAction;
    }
    throw new Error("The workflow has too many device steps. Check its saved status.");
  });
}

async function runClaimedRoutine(userId: string, routineId: string, body: Record<string, unknown>) {
  let payload = body;
  for (let i = 0; i < 10; i++) {
    const response = await fetch(`/api/assistant/routines/${encodeURIComponent(routineId)}/run`, {
      method: "POST", headers: { "Content-Type": "application/json", "X-Karma-Account": userId }, body: JSON.stringify(payload),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data || typeof data.status !== "string") throw new Error(data?.error ?? "Routine status could not be confirmed.");
    if (data.status !== "WAITING_DEVICE") return data;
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

async function executeDeviceAction(userId: string, action: NonNullable<ReturnType<typeof parseRoutineDeviceAction>>): Promise<RoutineDeviceReceipt> {
  const key = `skar:routine-device:${userId}:${action.actionId}`;
  const saved = localStorage.getItem(key);
  if (saved) {
    let parsed: unknown;
    try { parsed = JSON.parse(saved); } catch { parsed = null; }
    return validRoutineDeviceReceipt(parsed) ? parsed
      : { actionId: action.actionId, ordinal: action.ordinal, success: false, message: "Action outcome is uncertain after interruption." };
  }
  localStorage.setItem(key, "started");
  let success = false;
  let message = "The device action could not be confirmed.";
  let state: Record<string, unknown> | undefined;
  let appliedSeconds: number | undefined;
  let previousDurationSeconds: number | undefined;
  try {
    if (action.capabilityId === "focus.start") {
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
