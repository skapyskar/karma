export type FocusCommand = { kind: "start"; minutes: number; taskQuery?: string } | { kind: "adjust"; seconds: number } | { kind: "pause" | "resume" | "stop" | "status" };

export interface FocusDeviceSnapshot {
  state: "running" | "paused" | "complete" | "idle";
  remainingSeconds: number;
  durationSeconds: number;
  taskId: string | null;
  taskTitle: string | null;
  sessionId?: string | null;
}

export interface FocusCommandResult {
  success: boolean;
  message: string;
  state?: FocusDeviceSnapshot;
  appliedSeconds?: number;
  previousDurationSeconds?: number;
}

/** Notify device-side assistance after a timer really reaches zero. */
export function dispatchFocusCompleted(taskId: string | null = null, sessionId: string | null = null, endedAt = Date.now()) {
  if (typeof window === "undefined") return false;
  window.dispatchEvent(new CustomEvent("karma:focus-session-completed", { detail: { taskId, sessionId, endedAt } }));
  return true;
}

export function boundedFocusAdjustment(remainingSeconds: number, durationSeconds: number, requestedSeconds: number) {
  if (![remainingSeconds, durationSeconds, requestedSeconds].every(Number.isSafeInteger) || requestedSeconds === 0 ||
      remainingSeconds < 1 || durationSeconds < 60 || durationSeconds > 10_800) return null;
  const minimum = Math.max(60 - remainingSeconds, 60 - durationSeconds);
  const maximum = Math.min(10_800 - remainingSeconds, 10_800 - durationSeconds);
  const appliedSeconds = Math.max(minimum, Math.min(maximum, requestedSeconds));
  if (appliedSeconds === 0 || Math.sign(appliedSeconds) !== Math.sign(requestedSeconds)) return null;
  return { appliedSeconds, remainingSeconds: remainingSeconds + appliedSeconds, durationSeconds: durationSeconds + appliedSeconds };
}

/** Send the same explicit Focus command to the mounted web/Android UI timer. */
export function dispatchFocusCommand(command: FocusCommand, linkedTask?: { id: string; title: string }, clearTask = false): FocusCommandResult {
  if (typeof window === "undefined") return { success: false, message: "Focus controls are unavailable here." };
  if (command.kind === "start") {
    const detail: { minutes: number; sessionId: string; taskId?: string | null; taskTitle?: string | null; handled: boolean; state?: FocusDeviceSnapshot; blockedBy?: "running" | "paused" | "invalid-duration" } = {
      minutes: command.minutes,
      sessionId: crypto.randomUUID(),
      ...(linkedTask ? { taskId: linkedTask.id, taskTitle: linkedTask.title } : {}),
      ...(clearTask && !linkedTask ? { taskId: null, taskTitle: null } : {}),
      handled: false,
    };
    window.dispatchEvent(new CustomEvent("karma:start-focus", { detail }));
    if (detail.blockedBy) {
      const message = detail.blockedBy === "paused"
        ? "A focus timer is paused. Say ‘resume focus’ to continue it or ‘stop the focus timer’ before starting a new one."
        : detail.blockedBy === "running"
          ? "A focus timer is already running. Say ‘how much time is left on my focus timer?’ or stop it before starting a new one."
          : "Choose a focus duration from 1 to 180 minutes.";
      return { success: false, message };
    }
    return detail.handled && detail.state
      ? { success: detail.state.state === "running", state: detail.state,
          message: detail.state.state === "running" ? `Started a ${command.minutes}-minute focus session${detail.state.taskTitle ? ` on ${detail.state.taskTitle}` : ""}.` : "Focus did not enter the running state." }
      : { success: false, message: "The device did not acknowledge starting the Focus timer. Check the Focus tab; no new session was confirmed." };
  }
  if (command.kind === "status") {
    const detail: { handled: boolean; state?: FocusDeviceSnapshot["state"]; remainingSeconds?: number; durationSeconds?: number; taskId?: string | null; taskTitle?: string | null; sessionId?: string | null; snapshot?: FocusDeviceSnapshot } = { handled: false };
    window.dispatchEvent(new CustomEvent("karma:focus-status", { detail }));
    if (!detail.handled || !detail.state) return { success: false, message: "Focus status is unavailable in this view." };
    const state: FocusDeviceSnapshot = detail.snapshot ?? { state: detail.state, remainingSeconds: detail.remainingSeconds ?? 0,
      durationSeconds: detail.durationSeconds ?? 0, taskId: detail.taskId ?? null, taskTitle: detail.taskTitle ?? null, sessionId: detail.sessionId ?? null };
    if (state.state === "idle") return { success: true, state, message: "There isn’t an active focus session right now." };
    if (state.state === "complete") return { success: true, state, message: "Your focus session is complete." };
    const minutes = Math.floor(state.remainingSeconds / 60);
    const seconds = state.remainingSeconds % 60;
    const remaining = minutes ? `${minutes} minute${minutes === 1 ? "" : "s"}${seconds ? ` and ${seconds} second${seconds === 1 ? "" : "s"}` : ""}` : `${seconds} seconds`;
    return { success: true, state, message: `Your focus session is ${state.state}. ${remaining} remaining.` };
  }
  const detail: { action: "pause" | "resume" | "stop" | "adjust"; seconds?: number; handled: boolean; appliedSeconds?: number; previousDurationSeconds?: number; state?: FocusDeviceSnapshot } = {
    action: command.kind,
    ...(command.kind === "adjust" ? { seconds: command.seconds } : {}),
    handled: false,
  };
  window.dispatchEvent(new CustomEvent("karma:focus-control", { detail }));
  if (!detail.handled || !detail.state) {
    const message = command.kind === "resume" ? "There isn’t a paused focus timer to resume." :
      command.kind === "adjust" ? "There isn’t an active focus session to adjust, or it has reached the supported duration limit." :
        "There isn’t an active focus timer to control.";
    return { success: false, message };
  }
  const state = detail.state;
  if (command.kind === "adjust") {
    const appliedSeconds = detail.appliedSeconds ?? 0;
    const actualMinutes = Math.abs(appliedSeconds) / 60;
    const requestedMinutes = Math.abs(command.seconds) / 60;
    return { success: appliedSeconds !== 0, state, appliedSeconds,
      previousDurationSeconds: detail.previousDurationSeconds,
      message: `${appliedSeconds > 0 ? "Extended" : "Shortened"} the focus timer by ${actualMinutes} minute${actualMinutes === 1 ? "" : "s"}${actualMinutes < requestedMinutes ? `; the session limit allows only ${actualMinutes} minutes` : ""}.` };
  }
  const message = command.kind === "pause" ? "Paused the focus timer." : command.kind === "resume" ? "Resumed the focus timer." : "Stopped the focus timer.";
  const expectedState = command.kind === "pause" ? "paused" : command.kind === "resume" ? "running" : "idle";
  const success = state.state === expectedState;
  return {
    success,
    message: success ? message :
      `The device did not confirm the requested change. Focus is currently ${state.state}.`,
    state,
  };
}

export function parseFocusCommand(command: string): FocusCommand | null {
  const value = command.trim().toLowerCase().replace(/[.!?]+$/, "")
    .replace(/(\d+)[ -]mins?\b/g, "$1 minutes")
    .replace(/^(?:i want you to|can you|could you|would you)\s+/, "")
    .replace(/^please\s+/, "")
    .replace(/,?\s+please$/, "")
    .replace(/^paise (?=(?:(?:my|the) )?focus\b)/, "pause ")
    .replace(/^(start|begin)\s+(?:the|my)\s+/, "$1 ")
    .replace(/\s+(?:inside|in)\s+(?:the\s+)?(?:(?:karma)\s+)?app$/, "");
  if (/^(?:how much time (?:is )?(?:left|remaining)|how long (?:is )?(?:left|remaining)|time (?:left|remaining))(?: on| in| for)? (?:my )?(?:focus|focus timer|focus session)$/.test(value)) {
    return { kind: "status" };
  }
  const taskStartWithDuration = value.match(/^(?:(?:let['’]s |please )?start |begin )(?:(\d{1,3})[- ]minutes?[- ])?focus(?: session| timer)? for (\d{1,3}) minutes? (?:on|for|with) (?:the )?(?:task )?(.+)$/);
  const durationFirstTaskStart = value.match(/^(?:(?:let['’]s |please )?start (?:a )?)?(\d{1,3})[- ]minutes?[- ]focus(?: session| timer)? (?:on|for|with) (?:the )?(?:task )?(.+)$/);
  const taskFirstStart = value.match(/^(?:start )?focus(?: session| timer)? (?:on|for|with) (?:the )?(?:task )?(.+?) for (\d{1,3}) minutes?$/);
  if (taskStartWithDuration || durationFirstTaskStart || taskFirstStart) {
    const minutes = Number(taskStartWithDuration?.[2] ?? durationFirstTaskStart?.[1] ?? taskFirstStart?.[2]);
    const taskQuery = taskStartWithDuration?.[3] ?? durationFirstTaskStart?.[2] ?? taskFirstStart?.[1] ?? "";
    return minutes >= 1 && minutes <= 180 && taskQuery.trim() ? { kind: "start", minutes, taskQuery: taskQuery.trim() } : null;
  }
  const start = value.match(/^(?:(?:let['’]s |please )?start(?: a)? |begin(?: a)? )(?:(\d{1,3})[- ]minutes?[- ])?focus(?: session| timer)?$/) ??
    value.match(/^(?:(?:let['’]s |please )?start (?:a )?|begin (?:a )?)?focus(?: session| timer)? (?:for|of) (\d{1,3}) minutes?$/) ??
    value.match(/^let['’]s focus for (\d{1,3}) minutes?$/);
  if (start) {
    const minutes = Number(start[1] ?? 25);
    return minutes >= 1 && minutes <= 180 ? { kind: "start", minutes } : null;
  }
  const extend = value.match(/^(?:extend|add)(?: my)? focus(?: session| timer)? by (\d{1,3}) minutes?$/) ??
    value.match(/^add (\d{1,3}) minutes? to (?:my )?focus(?: session| timer)?$/);
  const shorten = value.match(/^(?:shorten|reduce)(?: my)? focus(?: session| timer)? by (\d{1,3}) minutes?$/) ??
    value.match(/^remove (\d{1,3}) minutes? from (?:my )?focus(?: session| timer)?$/);
  const adjust = extend ?? shorten;
  if (adjust) {
    const minutes = Number(adjust[1]);
    if (minutes < 1 || minutes > 180) return null;
    return { kind: "adjust", seconds: shorten ? -minutes * 60 : minutes * 60 };
  }
  if (/^(?:pause|hold) (?:(?:my|the) )?(?:focus|focus session|focus timer|timer)$/.test(value)) return { kind: "pause" };
  if (/^(?:resume|continue) (?:(?:my|the) )?(?:focus|focus session|focus timer|timer)$/.test(value)) return { kind: "resume" };
  if (/^(?:stop|reset|cancel) (?:(?:my|the) )?(?:focus|focus session|focus timer|timer)$/.test(value)) return { kind: "stop" };
  return null;
}

export const FOCUS_ASYNC_COMMAND_EVENT = "karma:focus-authority-command";
export type FocusAsyncCommandRequest = { command: FocusCommand; linkedTask?: {id: string; title: string}; clearTask: boolean; expectedAccount?: string; pending?: Promise<FocusCommandResult> };
/** Android uses an asynchronous storage authority; desktop retains its legacy adapter. */
export async function dispatchFocusCommandAsync(command: FocusCommand, linkedTask?: {id: string; title: string}, clearTask = false, expectedAccount?: string): Promise<FocusCommandResult> {
  if (typeof window === "undefined") return {success:false,message:"Focus controls are unavailable here."};
  const detail: FocusAsyncCommandRequest = {command,linkedTask,clearTask,expectedAccount};
  window.dispatchEvent(new CustomEvent(FOCUS_ASYNC_COMMAND_EVENT,{detail}));
  if (detail.pending) {
    try { return await detail.pending; } catch { return {success:false,message:"Focus storage could not be verified; no change was confirmed."}; }
  }
  // Never fall back to an old, device-wide timer in the Android runtime.
  try { if (window.localStorage?.getItem("karma.mobile.account")) return {success:false,message:"Focus authority is unavailable on this device."}; } catch { return {success:false,message:"Focus authority is unavailable."}; }
  return dispatchFocusCommand(command,linkedTask,clearTask);
}

/** Convert committed state into the same user-facing command contract. */
export function focusCommandResult(command: FocusCommand, result: import("./focusRuntime").FocusTransitionResult): FocusCommandResult {
  if (!result.ok) {
    const message = result.reason === "storage-unverified" ? "Focus storage could not be verified; no change was confirmed." :
      result.reason === "running" ? "A focus timer is already running. Stop it before starting a new one." :
      result.reason === "paused" ? "A focus timer is paused. Resume or stop it before starting a new one." :
      result.reason === "invalid-duration" ? "Choose a focus duration from 1 to 180 minutes." :
      "The current Focus state does not allow that action.";
    return {success:false,message};
  }
  const state = result.state;
  if (command.kind === "start") return {success:state.state === "running",state,message:state.state === "running" ? `Started a ${command.minutes}-minute focus session${state.taskTitle ? ` on ${state.taskTitle}` : ""}.` : "Focus did not enter the running state."};
  if (command.kind === "status") {
    const minutes = Math.floor(state.remainingSeconds / 60), seconds = state.remainingSeconds % 60;
    const remaining = minutes ? `${minutes} minute${minutes === 1 ? "" : "s"}${seconds ? ` and ${seconds} second${seconds === 1 ? "" : "s"}` : ""}` : `${seconds} seconds`;
    return {success:true,state,message:state.state === "idle" ? "There isn’t an active focus session right now." : state.state === "complete" ? "Your focus session is complete." : `Your focus session is ${state.state}. ${remaining} remaining.`};
  }
  if (command.kind === "adjust") {
    const appliedSeconds = result.appliedSeconds ?? 0, actualMinutes = Math.abs(appliedSeconds)/60;
    return {success:appliedSeconds !== 0,state,appliedSeconds,previousDurationSeconds:result.previousDurationSeconds,message:`${appliedSeconds > 0 ? "Extended" : "Shortened"} the focus timer by ${actualMinutes} minute${actualMinutes === 1 ? "" : "s"}${Math.abs(appliedSeconds)<Math.abs(command.seconds) ? "; limited by the supported duration" : ""}.`};
  }
  const expected = command.kind === "pause" ? "paused" : command.kind === "resume" ? "running" : "idle";
  return {success:state.state === expected,state,message:state.state === expected ? (command.kind === "pause" ? "Paused the focus timer." : command.kind === "resume" ? "Resumed the focus timer." : "Stopped the focus timer.") : `The device did not confirm the requested change. Focus is currently ${state.state}.`};
}
