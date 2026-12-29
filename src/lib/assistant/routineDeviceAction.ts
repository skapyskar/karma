import { resolveMusicTrack } from "./audioCommands";

export type RoutineDeviceCapabilityId = "focus.start" | "focus.wait_for_completion" | "audio.music.control" | "focus.break-reminder" |
  "sync.outbox.inspect" | "sync.conflict.resolve";
export type RoutineDeviceAction = {
  actionId: string;
  operationId: string;
  ordinal: number;
  capabilityId: RoutineDeviceCapabilityId;
  input: Record<string, unknown>;
};
export type RoutineDeviceReceipt = {
  actionId: string;
  ordinal: number;
  success: boolean;
  message: string;
  state?: Record<string, unknown>;
  appliedSeconds?: number;
  previousDurationSeconds?: number;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Shared semantic validation used before either server planning or device handoff. */
export function isValidRoutineAudioInput(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const input = value as Record<string, unknown>;
  const legacy = input.channel === undefined && ["play", "pause", "next", "previous"].includes(String(input.action));
  const channel = input.channel ?? (legacy ? "music" : undefined);
  const operation = input.action;
  const hasOnly = (keys: string[]) => Object.keys(input).every(key => keys.includes(key));
  if (channel === "focus") {
    if (!hasOnly(operation === "adjust" ? ["channel", "action", "seconds"] : ["channel", "action"])) return false;
    const shape = operation === "adjust"
      ? Number.isSafeInteger(input.seconds) && Number(input.seconds) !== 0 && Math.abs(Number(input.seconds)) <= 10800
      : ["status", "pause", "resume", "stop"].includes(String(operation));
    return shape;
  }
  if (channel === "music") {
    const baseKeys = legacy ? ["action"] : ["channel", "action"];
    if (operation === "search") return hasOnly([...baseKeys, "query"]) && typeof input.query === "string" &&
      input.query.trim().length >= 1 && input.query.length <= 80;
    if (operation === "select") return hasOnly([...baseKeys, "trackName"]) && typeof input.trackName === "string" &&
      !!resolveMusicTrack(input.trackName);
    if (["status", "play", "pause", "next", "previous"].includes(String(operation))) return hasOnly(baseKeys);
    if (operation === "volume") return hasOnly([...baseKeys, "value"]) && Number.isSafeInteger(input.value) && Number(input.value) >= 0 && Number(input.value) <= 100;
    if (operation === "volumeAdjust") return hasOnly([...baseKeys, "value"]) && Number.isSafeInteger(input.value) && Number(input.value) !== 0 && Math.abs(Number(input.value)) <= 100;
    if (operation === "seek") return hasOnly([...baseKeys, "value"]) && Number.isSafeInteger(input.value) && Number(input.value) >= 0 && Number(input.value) <= 86400;
    if (operation === "shuffle") return hasOnly([...baseKeys, "enabled"]) && typeof input.enabled === "boolean";
    if (operation === "repeat") return hasOnly([...baseKeys, "mode"]) && ["off", "one", "all"].includes(String(input.mode));
    return false;
  }
  if (channel === "ambience") return operation === "status" ? hasOnly(["channel", "action"]) :
    operation === "volume" ? hasOnly(["channel", "action", "key", "value"]) &&
      ["rain", "fire", "wind", "ocean", "master"].includes(String(input.key)) &&
      Number.isSafeInteger(input.value) && Number(input.value) >= 0 && Number(input.value) <= 100 :
      (operation === "ambience_on" || operation === "ambience_off") && hasOnly(["channel", "action", "key"]) &&
        ["rain", "fire", "wind", "ocean"].includes(String(input.key));
  return false;
}

export function parseRoutineDeviceAction(value: unknown): RoutineDeviceAction | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const action = value as Record<string, unknown>;
  if (typeof action.actionId !== "string" || !UUID.test(action.actionId) ||
      typeof action.operationId !== "string" || !(/^[a-f0-9]{64}$/i.test(action.operationId) || /^routine_[a-zA-Z0-9_-]{8,100}$/.test(action.operationId)) ||
      !Number.isSafeInteger(action.ordinal) || Number(action.ordinal) < 1 ||
      (action.capabilityId !== "focus.start" && action.capabilityId !== "focus.wait_for_completion" && action.capabilityId !== "audio.music.control" &&
        action.capabilityId !== "focus.break-reminder" && action.capabilityId !== "sync.outbox.inspect" && action.capabilityId !== "sync.conflict.resolve") ||
      !action.input || typeof action.input !== "object" || Array.isArray(action.input)) return null;
  const input = action.input as Record<string, unknown>;
  if (action.capabilityId === "focus.start") {
    if (Object.keys(input).some(key => !["minutes", "taskSelection", "taskId", "taskTitle"].includes(key)) ||
        !Number.isSafeInteger(Number(input.minutes)) || Number(input.minutes) < 1 || Number(input.minutes) > 180 ||
        (input.taskSelection !== "none" && input.taskSelection !== "highest_priority") ||
        (input.taskSelection === "highest_priority" && (typeof input.taskId !== "string" || !input.taskId || typeof input.taskTitle !== "string" || !input.taskTitle)) ||
        (input.taskId !== undefined && (typeof input.taskId !== "string" || !input.taskId || typeof input.taskTitle !== "string" || !input.taskTitle))) return null;
  } else if (action.capabilityId === "focus.wait_for_completion") {
    if (Object.keys(input).length !== 1 || typeof input.sessionId !== "string" || !UUID.test(input.sessionId)) return null;
  } else if (action.capabilityId === "audio.music.control") {
    if (!isValidRoutineAudioInput(input)) return null;
  } else if (action.capabilityId === "sync.outbox.inspect") {
    if (Object.keys(input).length !== 0) return null;
  } else if (action.capabilityId === "sync.conflict.resolve") {
    if (Object.keys(input).some(key => key !== "clientMutationId" && key !== "resolution") ||
        typeof input.clientMutationId !== "string" || !/^[a-zA-Z0-9_-]{8,100}$/.test(input.clientMutationId) ||
        (input.resolution !== "keep_server" && input.resolution !== "force_local" && input.resolution !== "discard_rejected")) return null;
  } else if (Object.keys(input).length !== 0) return null;
  const canonicalInput = action.capabilityId === "audio.music.control" && input.channel === undefined
    ? { ...input, channel: "music" } : input;
  return { actionId: action.actionId, operationId: action.operationId, ordinal: Number(action.ordinal),
    capabilityId: action.capabilityId, input: canonicalInput };
}

export function validRoutineDeviceReceipt(value: unknown): value is RoutineDeviceReceipt {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const receipt = value as Record<string, unknown>;
  return typeof receipt.actionId === "string" && UUID.test(receipt.actionId) &&
    Number.isSafeInteger(receipt.ordinal) && Number(receipt.ordinal) >= 1 && typeof receipt.success === "boolean" &&
    typeof receipt.message === "string" && receipt.message.trim().length > 0 && receipt.message.length <= 300 &&
    (receipt.state === undefined || (!!receipt.state && typeof receipt.state === "object" && !Array.isArray(receipt.state))) &&
    (receipt.appliedSeconds === undefined || Number.isSafeInteger(receipt.appliedSeconds)) &&
    (receipt.previousDurationSeconds === undefined || Number.isSafeInteger(receipt.previousDurationSeconds));
}

/** A positive receipt must prove the requested effect in the mounted platform state. */
export function validRoutineDeviceReceiptForAction(action: RoutineDeviceAction, receipt: RoutineDeviceReceipt): boolean {
  if (!receipt.success) return true;
  if (action.capabilityId === "focus.break-reminder") return true;
  const state = receipt.state;
  if (!state) return false;
  const number = (value: unknown) => typeof value === "number" && Number.isFinite(value);
  if (action.capabilityId === "sync.outbox.inspect") {
    return Object.keys(state).every(key => key === "conflicts" || key === "hasMore") && typeof state.hasMore === "boolean" &&
      Array.isArray(state.conflicts) && state.conflicts.length <= 8 && state.conflicts.every(value => {
      if (!value || typeof value !== "object" || Array.isArray(value)) return false;
      const conflict = value as Record<string, unknown>;
      return Object.keys(conflict).every(key => ["clientMutationId", "operation", "entityId", "localTitle", "serverTitle", "rejected", "canKeepServer", "canReapply"].includes(key)) &&
        typeof conflict.clientMutationId === "string" && /^[a-zA-Z0-9_-]{8,100}$/.test(conflict.clientMutationId) &&
        ["CREATE_TASK", "UPDATE_TASK", "DELETE_TASK", "COMPLETE_TASK", "UNCOMPLETE_TASK", "SKIP_HABIT_OCCURRENCE", "RESTORE_HABIT_OCCURRENCE"].includes(String(conflict.operation)) &&
        typeof conflict.canReapply === "boolean" &&
        (conflict.entityId === undefined || typeof conflict.entityId === "string") &&
        (conflict.localTitle === undefined || typeof conflict.localTitle === "string") &&
        (conflict.serverTitle === undefined || typeof conflict.serverTitle === "string") &&
        (conflict.rejected === undefined || typeof conflict.rejected === "boolean") &&
        typeof conflict.canKeepServer === "boolean";
    });
  }
  if (action.capabilityId === "sync.conflict.resolve") {
    return Object.keys(state).every(key => ["applied", "mutationId", "resolution", "replacementMutationId", "syncState", "pendingCount", "serverConfirmed", "taskTitle", "reason"].includes(key)) &&
      typeof state.applied === "boolean" && state.mutationId === action.input.clientMutationId &&
      state.resolution === action.input.resolution && typeof state.syncState === "string" &&
      Number.isSafeInteger(state.pendingCount) && Number(state.pendingCount) >= 0 && typeof state.serverConfirmed === "boolean" &&
      (state.replacementMutationId === null || typeof state.replacementMutationId === "string") &&
      (state.taskTitle === undefined || typeof state.taskTitle === "string") &&
      (state.applied || typeof state.reason === "string");
  }
  if (action.capabilityId === "focus.wait_for_completion") {
    return state.state === "complete" && state.sessionId === action.input.sessionId &&
      Number.isSafeInteger(state.endedAt) && number(state.endedAt) && Number(state.endedAt) <= Date.now();
  }
  if (action.capabilityId === "focus.start") {
    return state.state === "running" && number(state.remainingSeconds) && Number(state.remainingSeconds) > 0 &&
      state.durationSeconds === Number(action.input.minutes) * 60 &&
      typeof state.sessionId === "string" && UUID.test(state.sessionId) &&
      (typeof action.input.taskId === "string" ? state.taskId === action.input.taskId && state.taskTitle === action.input.taskTitle
        : state.taskId === null && state.taskTitle === null);
  }
  const { channel, action: operation, value, seconds, key } = action.input;
  if (channel === "focus") {
    if (operation === "adjust") {
      const requested = Number(seconds);
      const applied = Number(receipt.appliedSeconds);
      const before = Number(receipt.previousDurationSeconds);
      return Number.isSafeInteger(applied) && applied !== 0 && Math.sign(applied) === Math.sign(requested) &&
        Math.abs(applied) <= Math.abs(requested) && Number.isSafeInteger(before) && before >= 60 && before <= 10_800 &&
        number(state.durationSeconds) && state.durationSeconds === before + applied &&
        ["running", "paused"].includes(String(state.state)) && Number.isSafeInteger(state.remainingSeconds) &&
        Number(state.remainingSeconds) >= 0 && Number(state.remainingSeconds) <= Number(state.durationSeconds);
    }
    const allowedState = operation === "pause" ? state.state === "paused" : operation === "resume" ? state.state === "running" :
      operation === "stop" ? state.state === "idle" :
        ["running", "paused", "idle", "complete"].includes(String(state.state));
    return allowedState && Number.isSafeInteger(state.remainingSeconds) && Number(state.remainingSeconds) >= 0 &&
      Number.isSafeInteger(state.durationSeconds) && Number(state.durationSeconds) >= 60 && Number(state.durationSeconds) <= 10800 &&
      Number(state.remainingSeconds) <= Number(state.durationSeconds);
  }
  if (channel === "ambience") {
    if (operation === "status") return ["rain", "fire", "wind", "ocean"].every(name => typeof state[name] === "boolean");
    if (operation === "volume") {
      const levels = state.ambientVolumes && typeof state.ambientVolumes === "object" && !Array.isArray(state.ambientVolumes)
        ? state.ambientVolumes as Record<string, unknown> : {};
      return (key === "master" ? state.masterVolume : levels[String(key)]) === value && Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) <= 100;
    }
    return typeof key === "string" && state[key] === (operation === "ambience_on");
  }
  if (channel !== "music") return false;
  if (operation === "search") return state.query === action.input.query && Array.isArray(state.matches) && state.matches.length <= 8 &&
    state.matches.every(match => !!match && typeof match === "object" && !Array.isArray(match) &&
      Number.isSafeInteger((match as Record<string, unknown>).index) && typeof (match as Record<string, unknown>).name === "string" &&
      typeof (match as Record<string, unknown>).artist === "string");
  if (typeof state.playing !== "boolean") return false;
  if (operation === "status") return true;
  if (operation === "select") {
    const track = typeof action.input.trackName === "string" ? resolveMusicTrack(action.input.trackName) : null;
    return !!track && state.playing === true && typeof state.asset === "string" && state.asset.endsWith(track.src);
  }
  if (operation === "pause") return state.playing === false;
  if (operation === "play" || operation === "next" || operation === "previous") return state.playing === true && typeof state.asset === "string" && state.asset.length > 0;
  if (operation === "volume") return number(state.volume) && state.volume === value;
  if (operation === "volumeAdjust") return number(state.volume) && Number(state.volume) >= 0 && Number(state.volume) <= 100;
  if (operation === "seek") return number(state.currentTime) && Math.abs(Number(state.currentTime) - Number(value)) <= 1;
  if (operation === "shuffle") return state.shuffle === action.input.enabled;
  if (operation === "repeat") return state.repeatMode === action.input.mode;
  return false;
}
