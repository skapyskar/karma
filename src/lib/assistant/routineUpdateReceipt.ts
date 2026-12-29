import { jsonObject } from "./providerReply";

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const object = jsonObject(value);
  if (object) return `{${Object.keys(object).sort().map(key => `${JSON.stringify(key)}:${canonical(object[key])}`).join(",")}}`;
  return JSON.stringify(value) ?? "undefined";
}

export function sameJsonValue(left: unknown, right: unknown): boolean {
  return canonical(left) === canonical(right);
}

export function routineDeletionStatus(payload: unknown, proposal: { id: string; version: number }): "absent" | "unchanged" | "stale" | "unknown" {
  const data = jsonObject(payload);
  if (!data || !Object.hasOwn(data, "routine")) return "unknown";
  if (data.routine === null) return "absent";
  const routine = jsonObject(data.routine);
  if (!routine || routine.id !== proposal.id || !Number.isSafeInteger(routine.version) || Number(routine.version) < 1) return "unknown";
  return routine.version === proposal.version ? "unchanged" : "stale";
}

export function routineCreationReceipt(draft: { name: string; steps: unknown[] }, payload: unknown): boolean {
  const routine = jsonObject(jsonObject(payload)?.routine);
  return !!routine && typeof routine.id === "string" && routine.id.length > 0 && routine.version === 1 &&
    routine.name === draft.name && Array.isArray(routine.steps) && canonical(routine.steps) === canonical(draft.steps);
}

/** A matching definition proves current state, never execution of the routine. */
export function routineUpdateReceipt(proposal: { id: string; currentVersion: number; currentName: string; name: string; steps: unknown[] },
  payload: unknown, checkOnly: boolean): "saved" | "unchanged" | "stale" | "unknown" {
  const data = jsonObject(payload);
  const routine = jsonObject(data?.routine);
  if (checkOnly && data?.routine === null) return "stale";
  if (!routine || routine.id !== proposal.id || !Number.isSafeInteger(routine.version) || !Array.isArray(routine.steps)) return "unknown";
  if (routine.name === proposal.name && routine.version === proposal.currentVersion + 1 && canonical(routine.steps) === canonical(proposal.steps)) return "saved";
  if (checkOnly && routine.version === proposal.currentVersion && routine.name === proposal.currentName) return "unchanged";
  return "stale";
}
