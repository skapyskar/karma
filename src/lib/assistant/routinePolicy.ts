import { normalizeCapabilityArguments, validateCapabilityInput, type AssistantCapability } from "./capabilityRegistry";
import { validateWorkflowPlan } from "./workflowPlan";

export const ASSISTANT_ROUTINE_MAX_STEPS = 8;
export const ASSISTANT_ROUTINE_MAX_BYTES = 12_000;

const PRIORITY_RESOLVER: AssistantCapability = {
  id: "tasks.priority.resolve", version: 1, target: "server", offline: "unavailable",
  requiredPermissions: [], contextDomains: ["tasks"], risk: "read", policy: "read", reversible: false,
  recovery: "none", outputSchema: { type: "object", properties: { task: { type: "object", properties: {
    id: { type: "string" }, title: { type: "string" },
  } } } },
  tool: { name: "resolve_priority_task", description: "At run time, resolve the highest-priority unfinished daily or backlog task from the signed-in account.",
    parameters: { type: "object", properties: {} } },
};

const DEVICE_ROUTINE_CAPABILITIES: AssistantCapability[] = [
  { id: "focus.start", version: 1, target: "device", offline: "unavailable", requiredPermissions: [], contextDomains: ["tasks"],
    risk: "low", policy: "direct", reversible: true,
    recovery: "device-receipt", outputSchema: { type: "object", required: ["accepted", "state"], properties: {
      accepted: { type: "boolean" }, state: { type: "object", required: ["state", "remainingSeconds", "durationSeconds", "taskId", "taskTitle"] },
    } },
    tool: { name: "start_focus_session", description: "Start a Focus timer on this device after the routine is confirmed.", parameters: {
      type: "object", required: ["minutes", "taskSelection"], properties: {
        minutes: { type: "integer", minimum: 1, maximum: 180 }, taskSelection: { type: "string", enum: ["none", "highest_priority"] },
        taskId: { type: "string", minLength: 1, maxLength: 100 }, taskTitle: { type: "string", minLength: 1, maxLength: 200 },
      },
    } } },
  { id: "audio.music.control", version: 1, target: "device", offline: "unavailable", requiredPermissions: [], contextDomains: [],
    risk: "low", policy: "direct", reversible: true,
    recovery: "device-receipt", outputSchema: { type: "object", required: ["accepted", "state"], properties: {
      accepted: { type: "boolean" }, action: { type: "string" }, state: { type: "object", properties: {
        query: { type: "string" }, matches: { type: "array", items: { type: "object", properties: {
          index: { type: "integer" }, name: { type: "string" }, artist: { type: "string" },
        } } }, playing: { type: "boolean" }, asset: { type: "string" }, volume: { type: "number" },
        currentTime: { type: "number" }, shuffle: { type: "boolean" }, repeatMode: { type: "string" },
      } },
    } },
    tool: { name: "control_music", description: "Control or query this device's Focus timer, music, or supported ambience. Search the bundled playlist first, then select only an exact canonical track title returned by search. Device actions require the applicable workflow confirmation.", parameters: {
      type: "object", required: ["channel", "action"], properties: {
        channel: { type: "string", enum: ["focus", "music", "ambience"] },
        action: { type: "string", enum: ["status", "search", "select", "pause", "resume", "stop", "adjust", "play", "next", "previous", "volume", "volumeAdjust", "seek", "shuffle", "repeat", "ambience_on", "ambience_off"] },
        query: { type: "string", minLength: 1, maxLength: 80 }, trackName: { type: "string", minLength: 1, maxLength: 120 },
        seconds: { type: "integer", minimum: -10800, maximum: 10800 },
        value: { type: "integer", minimum: -100, maximum: 86400 },
        enabled: { type: "boolean" }, mode: { type: "string", enum: ["off", "one", "all"] },
        key: { type: "string", enum: ["rain", "fire", "wind", "ocean"] },
      },
    } } },
  { id: "focus.break-reminder", version: 1, target: "device", offline: "unavailable", requiredPermissions: ["notifications"], contextDomains: [],
    risk: "low", policy: "direct", reversible: true,
    recovery: "device-receipt", outputSchema: { type: "object", properties: { accepted: { type: "boolean" }, notificationId: { type: "string" } } },
    tool: { name: "schedule_focus_break_cue", description: "Schedule an Android notification for the end of the active Focus session after the routine is confirmed.", parameters: {
      type: "object", properties: {},
    } } },
];


// Routine steps are deliberately narrower than chat tools: every operation is
// deterministic and schema checked; destructive or approval-only tools cannot
// be hidden inside an unattended reusable routine.
const ROUTINE_CAPABILITIES = new Set([
  "context.application.read",
  "productivity.history.read",
  "tasks.create",
  "tasks.priority.resolve",
  "focus.start",
  "audio.music.control",
  "focus.break-reminder",
]);

export function routineCapabilities(capabilities: AssistantCapability[]) {
  return [...capabilities.filter(capability => ROUTINE_CAPABILITIES.has(capability.id) && capability.id !== PRIORITY_RESOLVER.id &&
    !DEVICE_ROUTINE_CAPABILITIES.some(deviceCapability => deviceCapability.id === capability.id)), PRIORITY_RESOLVER, ...DEVICE_ROUTINE_CAPABILITIES];
}

export function selectHighestPriorityTask<T extends {
  id: string; tier: string; deadline?: Date | string | null; scheduledDate?: Date | string | null;
  plannedDate?: Date | string | null; isCompleted?: boolean; isSkipped?: boolean;
  frequency?: number; completedFrequency?: number;
}>(tasks: T[]): T | null {
  const tierRank: Record<string, number> = { S: 0, A: 1, B: 2, C: 3 };
  const active = tasks.filter(task => !task.isCompleted && !task.isSkipped &&
    (task.frequency === undefined || task.completedFrequency === undefined || task.completedFrequency < task.frequency));
  const timestamp = (value?: Date | string | null) => {
    if (!value) return Number.POSITIVE_INFINITY;
    const parsed = value instanceof Date ? value.getTime() : Date.parse(value);
    return Number.isFinite(parsed) ? parsed : Number.POSITIVE_INFINITY;
  };
  active.sort((a, b) => (tierRank[a.tier] ?? 4) - (tierRank[b.tier] ?? 4) ||
    timestamp(a.deadline) - timestamp(b.deadline) || timestamp(a.scheduledDate) - timestamp(b.scheduledDate) ||
    timestamp(a.plannedDate) - timestamp(b.plannedDate) || a.id.localeCompare(b.id));
  return active[0] ?? null;
}

export interface AssistantRoutineStep {
  capabilityId: string;
  input: Record<string, unknown>;
}

export interface AssistantRoutineDefinition {
  name: string;
  normalizedName: string;
  steps: AssistantRoutineStep[];
}

function serializedBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}

export function normalizeRoutineName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  if (/[\u0000-\u001f\u007f]/.test(value)) return null;
  const name = value.trim().replace(/\s+/g, " ");
  if (name.length < 2 || name.length > 50) return null;
  return name.toLocaleLowerCase("en-US");
}

export function validateAssistantRoutine(value: unknown, capabilities: AssistantCapability[]):
  | { valid: true; definition: AssistantRoutineDefinition; plan: import("./workflowPlan").ValidatedWorkflowPlan }
  | { valid: false; error: string } {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { valid: false, error: "Routine must be an object." };
  }
  const record = value as Record<string, unknown>;
  const normalizedName = normalizeRoutineName(record.name);
  if (!normalizedName) return { valid: false, error: "Routine names must be 2–50 characters." };
  if (!Array.isArray(record.steps) || record.steps.length < 1 || record.steps.length > ASSISTANT_ROUTINE_MAX_STEPS) {
    return { valid: false, error: `A routine must contain 1–${ASSISTANT_ROUTINE_MAX_STEPS} steps.` };
  }
  if (serializedBytes(record.steps) > ASSISTANT_ROUTINE_MAX_BYTES) {
    return { valid: false, error: "Routine steps are too large." };
  }
  const steps: AssistantRoutineStep[] = [];
  for (let index = 0; index < record.steps.length; index++) {
    const raw = record.steps[index];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { valid: false, error: `Step ${index + 1} must be an object.` };
    }
    const step = raw as Record<string, unknown>;
    if (Object.keys(step).some(key => key !== "capabilityId" && key !== "input") ||
        typeof step.capabilityId !== "string" || !step.input || typeof step.input !== "object" || Array.isArray(step.input)) {
      return { valid: false, error: `Step ${index + 1} has an invalid shape.` };
    }
    const capability = capabilities.find(item => item.id === step.capabilityId) ??
      (step.capabilityId === PRIORITY_RESOLVER.id ? PRIORITY_RESOLVER : undefined);
    if (!capability || !ROUTINE_CAPABILITIES.has(capability.id)) {
      return { valid: false, error: `Step ${index + 1} uses a capability that routines cannot run.` };
    }
    const rawInput = step.input as Record<string, unknown>;
    // Existing saved routines used an action-only music shape; its meaning was always music playback.
    const compatibleInput = capability.id === "audio.music.control" && rawInput.channel === undefined &&
      ["play", "pause", "next", "previous"].includes(String(rawInput.action)) ? { ...rawInput, channel: "music" } : rawInput;
    const canonicalInput = normalizeCapabilityArguments(capability.tool.name, compatibleInput);
    const valid = validateCapabilityInput(capability, canonicalInput);
    if (!valid.valid) return { valid: false, error: `Step ${index + 1}: ${valid.error}.` };
    if (capability.id === "tasks.create") {
      const args = canonicalInput;
      if (args.type === "WEEKLY" && typeof args.repeatDays !== "string") {
        return { valid: false, error: `Step ${index + 1}: weekly habits need repeat days.` };
      }
      if (args.repeatDays !== undefined && !/^[0-6](,[0-6]){0,6}$/.test(String(args.repeatDays))) {
        return { valid: false, error: `Step ${index + 1}: repeat days are invalid.` };
      }
      if (Number(args.frequency) > 50) return { valid: false, error: `Step ${index + 1}: frequency exceeds 50.` };
      if (["scheduledDate", "deadline"].some(key => key in args && !Number.isFinite(Date.parse(String(args[key]))))) {
        return { valid: false, error: `Step ${index + 1}: a task date is invalid.` };
      }
    }
    if (capability.id === "focus.start") {
      const args = canonicalInput;
      if (!Number.isSafeInteger(Number(args.minutes)) || Number(args.minutes) < 1 || Number(args.minutes) > 180) return { valid: false, error: `Step ${index + 1}: Focus duration must be 1–180 minutes.` };
      if ((args.taskId === undefined) !== (args.taskTitle === undefined)) {
        return { valid: false, error: `Step ${index + 1}: a linked Focus task needs both its ID and title.` };
      }
      if (args.taskSelection === "highest_priority" && !record.steps.slice(0, index).some(candidate =>
        candidate && typeof candidate === "object" && (candidate as Record<string, unknown>).capabilityId === "tasks.priority.resolve")) {
        return { valid: false, error: `Step ${index + 1}: resolve the highest-priority task before attaching Focus to it.` };
      }
    }
    if (capability.id === "audio.music.control") {
      const { channel, action, seconds, value, key, enabled, mode } = canonicalInput;
      const valid = channel === "focus"
        ? (action === "status" || action === "pause" || action === "resume" || action === "stop" ||
          (action === "adjust" && Number.isSafeInteger(seconds) && Number(seconds) !== 0)) && value === undefined && key === undefined && enabled === undefined && mode === undefined
        : channel === "music"
      ? (action === "status" || action === "play" || action === "pause" || action === "next" || action === "previous" ||
            (action === "search" && typeof canonicalInput.query === "string") ||
            (action === "select" && typeof canonicalInput.trackName === "string") ||
            (action === "volume" && Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) <= 100) ||
            (action === "volumeAdjust" && Number.isSafeInteger(value) && Number(value) !== 0 && Math.abs(Number(value)) <= 100) ||
            (action === "seek" && Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) <= 86400) ||
            (action === "shuffle" && typeof enabled === "boolean") ||
            (action === "repeat" && ["off", "one", "all"].includes(String(mode)))) && seconds === undefined && key === undefined &&
              (action === "shuffle" || enabled === undefined) && (action === "repeat" || mode === undefined)
          : channel === "ambience" && (action === "status" || ((action === "ambience_on" || action === "ambience_off") &&
            ["rain", "fire", "wind", "ocean"].includes(String(key)))) && seconds === undefined && value === undefined && enabled === undefined && mode === undefined;
      if (!valid) return { valid: false, error: `Step ${index + 1}: device control arguments do not match the selected channel.` };
    }
    if (capability.id === "focus.break-reminder" && !record.steps.slice(0, index).some(candidate =>
      candidate && typeof candidate === "object" && (candidate as Record<string, unknown>).capabilityId === "focus.start")) {
      return { valid: false, error: `Step ${index + 1}: start Focus before scheduling its break cue.` };
    }
    steps.push({ capabilityId: capability.id, input: canonicalInput });
  }
  const plan = validateWorkflowPlan({ version: 1, constraints: { maxSteps: 8, validateAllBeforeExecution: true },
    steps: steps.map((step, index) => ({ id: `step-${index + 1}`, capabilityId: step.capabilityId,
      input: step.input, dependsOn: index ? [`step-${index}`] : [] })) }, capabilities);
  if (!plan.valid) return { valid: false, error: `Routine plan: ${plan.error}` };
  const name = (record.name as string).trim().replace(/\s+/g, " ");
  return { valid: true, plan: plan.plan, definition: { name, normalizedName,
    steps: plan.plan.steps.map(({ capabilityId, input }) => ({ capabilityId, input })) } };
}

export function routinePreview(steps: AssistantRoutineStep[], capabilities: AssistantCapability[]) {
  return steps.map((step, index) => {
    const capability = capabilities.find(item => item.id === step.capabilityId) ?? PRIORITY_RESOLVER;
    return {
      order: index + 1,
      capabilityId: capability.id,
      description: capability.tool.description,
      risk: capability.risk,
      policy: capability.policy,
      input: step.input,
      requiredPermissions: capability.requiredPermissions,
    };
  });
}

export function isRoutineCommandCollision(name: string): boolean {
  return /^(today|tasks?|habits?|backlog|dump|focus|analysis|fam|assistant|settings|help|stop|cancel|skar)$/i.test(name.trim());
}

export function draftAssistantRoutine(value: unknown, capabilities: AssistantCapability[]) {
  const validated = validateAssistantRoutine(value, capabilities);
  if (!validated.valid) return validated;
  if (isRoutineCommandCollision(validated.definition.name)) {
    return { valid: false as const, error: "That routine name conflicts with a built-in Skar command. Choose a more specific name." };
  }
  return { valid: true as const, draft: {
    name: validated.definition.name,
    steps: validated.definition.steps,
    preview: routinePreview(validated.definition.steps, capabilities),
  } };
}
