import type { V2IntentEvidence } from "./intentLedger";
import type { ValidatedWorkflowPlan } from "./workflowPlan";

const MAX_CHECKS = 8;
const MAX_ENUM_OPTIONS = 64;
const MAX_ENUM_OPTION_LENGTH = 100;
const MAX_TARGET_LENGTH = 200;
const TOKEN_CHAR = "[\\p{L}\\p{M}\\p{N}\\p{Pc}\\p{Join_Control}]";

export type CategoricalEvidenceCheck = Readonly<{
  stepId: string;
  capabilityId: string;
  /** Dot-separated registered input path; array positions are decimal indexes. */
  field: string;
  allowedValues: readonly string[];
  /** Null means the field was omitted. This value must be hidden from the independent reviewer. */
  proposedValue: string | null;
  currentValues: readonly string[];
  priorValues: readonly string[];
  /** A unique verbatim source-associated argument, not proof of the intended or stored entity. */
  targetEvidence?: string;
}>;
export type CategoricalEvidenceResult =
  | { ok: true; checks: CategoricalEvidenceCheck[] }
  | { ok: false; error: string };

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

const canonical = (value: string) => value.normalize("NFKC").toLowerCase();
const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function containsToken(source: string, token: string): boolean {
  return !!token && new RegExp(`(?<!${TOKEN_CHAR})${escapeRegex(token)}(?!${TOKEN_CHAR})`, "u").test(source);
}

/** Short symbolic enums are case-sensitive unless the actual registered field
 * key is adjacent. This avoids mistaking ordinary one-letter words for a
 * requested option. Longer words remain case-insensitive. This is a lexical
 * review trigger only; the normal semantic reviewer still sees all wording. */
function containsEnumToken(source: string, token: string, field: string): boolean {
  const wire = source.normalize("NFKC"), symbol = token.normalize("NFKC");
  if ([...symbol].length !== 1) return containsToken(canonical(wire), canonical(symbol));
  if (containsToken(wire, symbol)) return true;
  if (!field || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(field)) return false;
  const name = escapeRegex(canonical(field)), value = escapeRegex(canonical(symbol));
  const separator = "[\\s:=\\-]+";
  return new RegExp(`(?<!${TOKEN_CHAR})(?:${name}${separator}${value}|${value}${separator}${name})(?!${TOKEN_CHAR})`, "u").test(canonical(wire));
}

function options(schema: Record<string, unknown>): string[] | undefined {
  if (!Array.isArray(schema.enum) || !schema.enum.every((value): value is string => typeof value === "string")) return;
  return schema.enum;
}

function referenceIds(value: unknown, result: Set<string>) {
  if (Array.isArray(value)) { for (const item of value) referenceIds(item, result); return; }
  const record = object(value);
  if (!record) return;
  const reference = object(record.$result);
  if (typeof reference?.stepId === "string") result.add(reference.stepId);
  for (const item of Object.values(record)) referenceIds(item, result);
}

/** A literal contextual argument may help the semantic reviewer associate
 * one enum field with one requested target. Capability schemas and validated
 * dependencies limit the candidate set. Never treat this as actual intent,
 * permission, or proof that an account record exists. */
function sourceAssociatedArguments(input: Record<string, unknown>, schema: Record<string, unknown>,
  sources: readonly string[], allowedValues: readonly string[]): Set<string> {
  const matched = new Set<string>();
  for (const [key, property] of Object.entries(object(schema.properties) ?? {})) {
    const child = object(property);
    const value = input[key];
    if (!child || child.enum !== undefined || typeof value !== "string" || value.length < 2 ||
        value.length > MAX_TARGET_LENGTH || value.trim() !== value ||
        allowedValues.some(option => canonical(option) === canonical(value))) continue;
    // Exact source literal, no normalization introduced into the review text.
    if (sources.some(source => containsToken(source, value))) matched.add(value);
  }
  return matched;
}

/** Find *possible* enum conflicts independently of model-authored arguments.
 * Literal mentions are only a reason to ask a separate contrastive question:
 * titles, quoted text, negation, unrelated operations and articles may all
 * contain enum-like tokens. No token order, lexical count, or match supplies
 * mutation authority or determines which option the user actually intended. */
export function detectCategoricalIntentEvidence(plan: ValidatedWorkflowPlan, evidence: V2IntentEvidence): CategoricalEvidenceResult {
  const checks: CategoricalEvidenceCheck[] = [];
  const sources = [evidence.current, ...(evidence.prior ? [evidence.prior.request] : [])];
  const [current, prior = ""] = sources;
  const byId = new Map(plan.steps.map(step => [step.id, step]));
  const fail = (): CategoricalEvidenceResult => ({ ok: false, error: "The categorical intent evidence exceeds safe independent review bounds." });
  for (const step of plan.steps) {
    if (step.capability.policy === "read" && step.capability.risk === "read") continue;
    const schema = step.capability.tool.parameters;
    const references = new Set<string>();
    referenceIds(step.input, references);
    const dependencies = [...references].flatMap(id => {
      const source = byId.get(id);
      return source && step.dependsOn.includes(id) ? [source] : [];
    });
    let exceeded = false;
    function walk(input: unknown, node: Record<string, unknown>, path: string[], parent?: {input: Record<string, unknown>; schema: Record<string, unknown>}): void {
      if (exceeded) return;
      const allowedValues = options(node);
      if (allowedValues && allowedValues.length > 0) {
        if (allowedValues.length > MAX_ENUM_OPTIONS || allowedValues.some(value => !value || value.length > MAX_ENUM_OPTION_LENGTH) ||
            new Set(allowedValues.map(canonical)).size !== allowedValues.length) { exceeded = true; return; }
        // A result reference cannot be supplied as a literal enum input; its
        // actual value remains subject to existing typed reference validation.
        if (input !== undefined && typeof input !== "string") return;
        const currentValues = allowedValues.filter(value => containsEnumToken(current, value, path.at(-1) ?? ""));
        const priorValues = allowedValues.filter(value => containsEnumToken(prior, value, path.at(-1) ?? ""));
        const mentioned = new Set([...currentValues, ...priorValues]);
        const compared = typeof input === "string" ? input : typeof node.default === "string" && allowedValues.includes(node.default) ? node.default : null;
        if (mentioned.size === 0 || mentioned.size === 1 && compared !== null && mentioned.has(compared)) return;
        if (checks.length >= MAX_CHECKS || !path.length || path.some(part => !/^[a-zA-Z0-9_-]+$/.test(part))) { exceeded = true; return; }
        const candidateContext = parent ? sourceAssociatedArguments(parent.input, parent.schema, sources, allowedValues) : new Set<string>();
        if (candidateContext.size === 0) {
          for (const source of dependencies) for (const candidate of sourceAssociatedArguments(source.input, source.capability.tool.parameters, sources, allowedValues)) candidateContext.add(candidate);
        }
        checks.push(Object.freeze({ stepId: step.id, capabilityId: step.capabilityId, field: path.join("."),
          allowedValues: Object.freeze([...allowedValues]), proposedValue: typeof input === "string" ? input : null,
          currentValues: Object.freeze(currentValues), priorValues: Object.freeze(priorValues),
          ...(candidateContext.size === 1 && { targetEvidence: [...candidateContext][0] }) }));
        return;
      }
      const record = object(input);
      const properties = object(node.properties);
      if (record && properties) {
        for (const [key, property] of Object.entries(properties)) {
          const child = object(property);
          if (child) walk(record[key], child, [...path, key], { input: record, schema: node });
          if (exceeded) return;
        }
      } else if (Array.isArray(input)) {
        const item = object(node.items);
        if (item) for (const [index, value] of input.entries()) {
          walk(value, item, [...path, String(index)], parent);
          if (exceeded) return;
        }
      }
    }
    walk(step.input, schema, []);
    if (exceeded) return fail();
  }
  return { ok: true, checks };
}
