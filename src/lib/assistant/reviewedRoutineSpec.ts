/** Reviewed server-only routines deliberately exclude every device capability. */
const ALLOWED = new Set(["context.application.read", "productivity.history.read", "tasks.priority.resolve", "tasks.create"]);
export type ReviewedRoutineStep = { capabilityId: string; input: Record<string, unknown> };
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
export function reviewedRoutineSteps(raw: unknown): raw is ReviewedRoutineStep[] {
  return Array.isArray(raw) && raw.length >= 1 && raw.length <= 8 && raw.every(s => object(s) && Object.keys(s).sort().join(",") === "capabilityId,input" && typeof s.capabilityId === "string" && ALLOWED.has(s.capabilityId) && object(s.input)) && new TextEncoder().encode(JSON.stringify(raw)).length <= 12_000;
}
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  return object(value) ? Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])])) : value;
}
export function reviewedRoutineIdentity(id: string, name: string, version: number, steps: ReviewedRoutineStep[]): string {
  return JSON.stringify(canonical({id, name, version, steps}));
}
