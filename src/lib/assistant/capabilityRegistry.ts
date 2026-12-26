import type { ToolSchema } from "./tools";
import type { AssistantContextDomain } from "./contextPolicy";
import { isValidRoutineAudioInput } from "./routineDeviceAction";

export type CapabilityRisk = "read" | "low" | "significant" | "destructive";
export type CapabilityPolicy = "read" | "direct" | "preview" | "approval";

export interface AssistantCapability {
  id: string;
  version: 1;
  target: "server" | "device";
  offline: "unavailable" | "available";
  requiredPermissions: string[];
  /** User-data domains that must be explicitly selected for this capability. */
  contextDomains: AssistantContextDomain[];
  risk: CapabilityRisk;
  policy: CapabilityPolicy;
  reversible: boolean;
  tool: ToolSchema;
  /** Canonical result shape for safe plan references; absent paths cannot be referenced. */
  outputSchema?: Record<string, unknown>;
  recovery?: "none" | "idempotent" | "compensate" | "receipt-reconcile" | "device-receipt";
}

const CAPABILITY_EXECUTION_CONTRACTS: Record<string, Pick<AssistantCapability, "outputSchema" | "recovery">> = {
  "tasks.search": { recovery: "none", outputSchema: { type: "object", properties: {
    tasks: { type: "array", items: { type: "object", properties: { id: { type: "string" }, title: { type: "string" }, version: { type: "integer" } } } },
    hasMore: { type: "boolean" }, nextOffset: { type: "integer" },
  } } },
  "tasks.create": { recovery: "compensate", outputSchema: { type: "object", properties: {
    id: { type: "string" }, title: { type: "string" },
  } } },
  "tasks.habit.occurrence.set": { recovery: "idempotent", outputSchema: { type: "object", properties: {
    success: { type: "boolean" }, alreadyApplied: { type: "boolean" }, task: { type: "object", properties: {
      id: { type: "string" }, title: { type: "string" }, isSkipped: { type: "boolean" }, version: { type: "integer" },
    } },
  } } },
  "assistant.reminders.create": { recovery: "receipt-reconcile", outputSchema: { type: "object", properties: {
    saved: { type: "boolean" }, reused: { type: "boolean" }, title: { type: "string" },
    scheduledAt: { type: "string" }, timeZone: { type: "string" }, scheduleState: { type: "string" },
  } } },
  "tasks.update": { recovery: "receipt-reconcile", outputSchema: { type: "object", properties: {
    requiresConfirmation: { type: "boolean" }, approvalId: { type: "string" },
  } } },
};

const weekdayIndex: Record<string, number> = {
  sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2,
  wed: 3, wednesday: 3, thu: 4, thur: 4, thurs: 4, thursday: 4,
  fri: 5, friday: 5, sat: 6, saturday: 6,
};

/** Normalize natural and model-emitted weekday names to the app's Sunday=0 contract. */
export function normalizeWeekdaySet(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const text = value.trim().toLowerCase().replace(/\bthrough\b|\bto\b/g, "-").replace(/\s*-\s*/g, "-")
    .replace(/\band\b/g, ",").replace(/[;|]/g, ",");
  const days = new Set<number>();
  for (const raw of text.split(/[\s,]+/).filter(Boolean)) {
    const token = raw.replace(/[.]$/, "");
    if (token === "weekdays") { [1, 2, 3, 4, 5].forEach(day => days.add(day)); continue; }
    if (token === "weekends") { [0, 6].forEach(day => days.add(day)); continue; }
    const range = token.split(/[-–]/);
    const resolve = (part: string) => /^\d$/.test(part) && Number(part) <= 6 ? Number(part) : weekdayIndex[part];
    const start = resolve(range[0]);
    if (start === undefined) return null;
    if (range.length === 1) { days.add(start); continue; }
    if (range.length !== 2) return null;
    const end = resolve(range[1]);
    if (end === undefined || end < start) return null;
    for (let day = start; day <= end; day++) days.add(day);
  }
  return days.size ? [...days].sort((a, b) => a - b).join(",") : null;
}

/** Canonicalize recurrence arguments before validation, persistence, and idempotency hashing. */
export function normalizeCapabilityArguments(toolName: string, input: Record<string, unknown>): Record<string, unknown> {
  let normalized = input;
  if (["preview_routine_run", "draft_routine"].includes(toolName)) {
    const aliases = ["routineName", "routine_name", "routine"];
    const alias = aliases.find(key => typeof input[key] === "string");
    if (input.name === undefined && alias) {
      normalized = { ...normalized, name: String(input[alias]).trim().replace(/\s+/g, " ") };
      delete normalized[alias];
    }
    if (typeof normalized.name === "string") {
      normalized = { ...normalized, name: normalized.name.trim().replace(/\s+/g, " ") };
    }
    return normalized;
  }
  if (toolName === "search_tasks") {
    if (Number.isInteger(input.limit)) {
      normalized = { ...normalized, limit: Math.min(20, Math.max(1, input.limit as number)) };
    }
    if (Number.isInteger(input.offset)) {
      normalized = { ...normalized, offset: Math.min(1000, Math.max(0, input.offset as number)) };
    }
    const status = typeof input.status === "string" ? input.status.trim().toLowerCase() : "";
    if (["backlog", "dump"].includes(status) && (input.list === undefined || input.list === "backlog")) {
      normalized = { ...normalized, list: "backlog" };
      delete normalized.status;
    }
    return normalized;
  }
  if (!["create_task", "update_task"].includes(toolName)) return input;
  const status = typeof input.status === "string" ? input.status.trim().toLowerCase() : "";
  if (["backlog", "dump"].includes(status) && input.type === undefined) {
    normalized = { ...normalized, type: "BACKLOG" };
    delete normalized.status;
  }
  if (typeof input.repeatDays === "string") {
    const repeatDays = normalizeWeekdaySet(input.repeatDays);
    if (repeatDays) normalized = { ...normalized, repeatDays };
  }
  // A concrete recurrence set is authoritative: it cannot describe a one-off DAILY task.
  if (typeof normalized.repeatDays === "string" && normalized.repeatDays.length > 0 && normalized.type === "DAILY") {
    normalized = { ...normalized, type: "WEEKLY" };
  }
  return normalized;
}

export const ASSISTANT_CAPABILITY_METADATA: Record<string, Omit<AssistantCapability, "tool">> = {
  draft_routine: { id: "assistant.routines.draft", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["routines"], risk: "read", policy: "preview", reversible: false },
  preview_routine_run: { id: "assistant.routines.run.preview", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["routines"], risk: "read", policy: "preview", reversible: false },
  preview_vellore_timetable: { id: "schedule.vellore_timetable.preview", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["schedule"], risk: "significant", policy: "preview", reversible: true },
  preview_timetable: { id: "schedule.timetable.preview", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["schedule"], risk: "significant", policy: "preview", reversible: true },
  get_scene: { id: "context.application.read", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: [], risk: "read", policy: "read", reversible: false },
  search_tasks: { id: "tasks.search", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["tasks"], risk: "read", policy: "read", reversible: false },
  get_productivity: { id: "productivity.history.read", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["productivity"], risk: "read", policy: "read", reversible: false },
  list_reminders: { id: "assistant.reminders.read", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["reminders"], risk: "read", policy: "read", reversible: false },
  create_reminder: { id: "assistant.reminders.create", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["reminders"], risk: "low", policy: "direct", reversible: false },
  create_task: { id: "tasks.create", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["tasks"], risk: "low", policy: "direct", reversible: true },
  update_task: { id: "tasks.update", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["tasks"], risk: "significant", policy: "approval", reversible: true },
  preview_bulk_move: { id: "tasks.bulk_move.preview", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["tasks"], risk: "significant", policy: "approval", reversible: true },
  delete_task: { id: "tasks.delete", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["tasks"], risk: "destructive", policy: "approval", reversible: false },
  complete_task: { id: "tasks.complete", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["tasks"], risk: "significant", policy: "direct", reversible: true },
  uncomplete_task: { id: "tasks.progress.undo", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["tasks"], risk: "significant", policy: "approval", reversible: true },
  set_habit_occurrence: { id: "tasks.habit.occurrence.set", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["tasks"], risk: "low", policy: "direct", reversible: false },
  plan_schedule: { id: "schedule.plan.preview", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["schedule"], risk: "read", policy: "preview", reversible: false },
  apply_schedule_plan: { id: "schedule.plan.apply", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["schedule"], risk: "significant", policy: "approval", reversible: true },
  get_fam_info: { id: "fam.memberships.read", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["fam"], risk: "read", policy: "read", reversible: false },
  get_fam_analytics: { id: "fam.analytics.read", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["fam"], risk: "read", policy: "read", reversible: false },
  propose_fam_invite: { id: "fam.invites.propose", version: 1, target: "server", offline: "unavailable", requiredPermissions: ["fam.invite.create"], contextDomains: ["fam"], risk: "significant", policy: "preview", reversible: false },
  propose_fam_goal: { id: "fam.goals.propose", version: 1, target: "server", offline: "unavailable", requiredPermissions: ["fam.goal.propose"], contextDomains: ["fam"], risk: "significant", policy: "preview", reversible: false },
  propose_fam_goal_vote: { id: "fam.goals.vote.propose", version: 1, target: "server", offline: "unavailable", requiredPermissions: ["fam.goal.vote"], contextDomains: ["fam"], risk: "significant", policy: "preview", reversible: false },
  propose_fam_goal_contribution: { id: "fam.goals.contribute.propose", version: 1, target: "server", offline: "unavailable", requiredPermissions: ["fam.goal.contribute"], contextDomains: ["fam"], risk: "significant", policy: "preview", reversible: false },
  propose_fam_challenge: { id: "fam.challenges.propose", version: 1, target: "server", offline: "unavailable", requiredPermissions: ["fam.challenge.propose"], contextDomains: ["fam"], risk: "significant", policy: "preview", reversible: false },
  propose_fam_challenge_response: { id: "fam.challenges.respond.propose", version: 1, target: "server", offline: "unavailable", requiredPermissions: ["fam.challenge.respond"], contextDomains: ["fam"], risk: "significant", policy: "preview", reversible: false },
  propose_fam_challenge_contribution: { id: "fam.challenges.contribute.propose", version: 1, target: "server", offline: "unavailable", requiredPermissions: ["fam.challenge.contribute"], contextDomains: ["fam"], risk: "significant", policy: "preview", reversible: false },
  undo_last_action: { id: "actions.undo.last", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["tasks"], risk: "significant", policy: "approval", reversible: true },
};

/** Build the validated model tool list and the coverage inventory from one source. */
export function registerAssistantCapabilities(tools: ToolSchema[]): AssistantCapability[] {
  const ids = new Set<string>();
  const names = new Set<string>();
  return tools.map(tool => {
    const metadata = ASSISTANT_CAPABILITY_METADATA[tool.name];
    if (!metadata) throw new Error(`Assistant tool has no policy metadata: ${tool.name}`);
    if (ids.has(metadata.id) || names.has(tool.name)) throw new Error(`Duplicate assistant capability: ${tool.name}`);
    ids.add(metadata.id);
    names.add(tool.name);
    return { ...metadata, ...CAPABILITY_EXECUTION_CONTRACTS[metadata.id], tool };
  });
}

/** Keep user-data read tools unavailable unless the matching context was selected. */
export function toolsForContext(
  capabilities: AssistantCapability[],
  domains: AssistantContextDomain[],
): ToolSchema[] {
  return capabilities.filter(capability => capabilityAvailableInContext(capability, domains))
    .map(({ tool }) => tool);
}

export function capabilityAvailableInContext(
  capability: AssistantCapability | undefined,
  domains: AssistantContextDomain[] | undefined,
): boolean {
  if (!capability) return false;
  const selected = new Set(domains ?? []);
  if (capability.tool.name === "get_scene" && selected.size === 0) return false;
  return capability.contextDomains.every(domain => selected.has(domain));
}

function validateValue(schema: Record<string, unknown>, value: unknown, path: string): string | null {
  if (Array.isArray(schema.anyOf)) {
    const options = schema.anyOf.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"));
    if (options.some(option => validateValue(option, value, path) === null)) return null;
    return `${path} does not match any allowed shape`;
  }
  const type = schema.type;
  if (type === "object") {
    if (!value || typeof value !== "object" || Array.isArray(value)) return `${path} must be an object`;
    const record = value as Record<string, unknown>;
    const properties = schema.properties && typeof schema.properties === "object"
      ? schema.properties as Record<string, Record<string, unknown>> : {};
    const required = Array.isArray(schema.required) ? schema.required.filter((item): item is string => typeof item === "string") : [];
    for (const key of required) if (record[key] == null) return `${path}.${key} is required`;
    for (const [key, item] of Object.entries(record)) {
      if (!Object.hasOwn(properties, key)) return `${path}.${key} is not allowed`;
      const error = validateValue(properties[key], item, `${path}.${key}`);
      if (error) return error;
    }
    return null;
  }
  if (type === "array") {
    if (!Array.isArray(value)) return `${path} must be an array`;
    const minItems = typeof schema.minItems === "number" ? schema.minItems : 0;
    if (value.length < minItems) return `${path} needs at least ${minItems} item${minItems === 1 ? "" : "s"}`;
    const maxItems = typeof schema.maxItems === "number" ? schema.maxItems : 100;
    if (value.length > maxItems) return `${path} has too many items`;
    const itemSchema = schema.items && typeof schema.items === "object" ? schema.items as Record<string, unknown> : null;
    if (itemSchema) for (let index = 0; index < value.length; index++) {
      const error = validateValue(itemSchema, value[index], `${path}[${index}]`);
      if (error) return error;
    }
    return null;
  }
  if (type === "string") {
    if (typeof value !== "string") return `${path} must be a string`;
    const minimum = typeof schema.minLength === "number" ? schema.minLength : 1;
    if (value.trim().length < minimum) return `${path} must contain at least ${minimum} character${minimum === 1 ? "" : "s"}`;
    const maximum = typeof schema.maxLength === "number" ? schema.maxLength : 500;
    if (value.length > maximum) return `${path} is too long`;
    if (Array.isArray(schema.enum) && !schema.enum.includes(value)) return `${path} is not an allowed value`;
    if (typeof schema.pattern === "string" && !new RegExp(schema.pattern).test(value)) return `${path} has an invalid format`;
    return null;
  }
  if (type === "number" || type === "integer") {
    if (typeof value !== "number" || !Number.isFinite(value)) return `${path} must be a number`;
    if ((type === "integer" || schema.integer === true) && !Number.isSafeInteger(value)) return `${path} must be an integer`;
    if (typeof schema.minimum === "number" && value < schema.minimum) return `${path} is below its minimum`;
    if (typeof schema.exclusiveMinimum === "number" && value <= schema.exclusiveMinimum) return `${path} must be greater than its minimum`;
    if (typeof schema.maximum === "number" && value > schema.maximum) return `${path} exceeds its maximum`;
    return null;
  }
  if (type === "boolean" && typeof value !== "boolean") return `${path} must be a boolean`;
  return null;
}

export function validateCapabilityInput(capability: AssistantCapability | undefined, input: unknown,
  options: { allowDeferredMusicTrack?: boolean } = {}): { valid: true } | { valid: false; error: string } {
  if (!capability) return { valid: false, error: "Unknown assistant capability" };
  const error = validateValue(capability.tool.parameters as unknown as Record<string, unknown>, input, "arguments");
  const deferredMusicTrack = options.allowDeferredMusicTrack && !!input && typeof input === "object" &&
    !Array.isArray(input) && (input as Record<string, unknown>).channel === "music" &&
    (input as Record<string, unknown>).action === "select" &&
    (input as Record<string, unknown>).trackName === "validated-result-reference";
  if (!error && capability.id === "audio.music.control" && !deferredMusicTrack && !isValidRoutineAudioInput(input)) {
    return { valid: false, error: "device control arguments do not match the selected channel" };
  }
  return error ? { valid: false, error } : { valid: true };
}

/** Validate task dates and paired schedule bounds before any DB access. */
export function validateTaskScheduleArguments(toolName: string, args: Record<string, unknown>): string | null {
  if (toolName !== "create_task" && toolName !== "update_task") return null;
  for (const key of ["scheduledDate", "plannedDate", "deadline", "deadlineTime", "plannedStartTime", "plannedEndTime"]) {
    const value = args[key];
    if (value === undefined || value === "") continue;
    if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) return `arguments.${key} must be a valid date or time`;
    if (["plannedStartTime", "plannedEndTime"].includes(key) && !/(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) {
      return `arguments.${key} must include an explicit timezone offset`;
    }
  }
  const suppliedStart = Object.hasOwn(args, "plannedStartTime");
  const suppliedEnd = Object.hasOwn(args, "plannedEndTime");
  if (suppliedStart !== suppliedEnd) return "plannedStartTime and plannedEndTime must be supplied or cleared together";
  if (suppliedStart && ((args.plannedStartTime === "") !== (args.plannedEndTime === ""))) {
    return "plannedStartTime and plannedEndTime must both be set or both cleared";
  }
  const hasStart = suppliedStart && args.plannedStartTime !== "";
  if (hasStart && Date.parse(String(args.plannedEndTime)) <= Date.parse(String(args.plannedStartTime))) {
    return "plannedEndTime must be later than plannedStartTime";
  }
  if (args.repeatDays !== undefined && args.repeatDays !== "") {
    const days = String(args.repeatDays).split(",");
    if (!/^[0-6](,[0-6]){0,6}$/.test(String(args.repeatDays)) || new Set(days).size !== days.length) {
      return "repeatDays must contain unique weekday numbers from 0 through 6";
    }
  }
  return null;
}
