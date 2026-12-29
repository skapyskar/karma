import { createHash, randomBytes } from "node:crypto";
import type { ValidatedWorkflowPlan } from "./workflowPlan";
import type { CategoricalEvidenceCheck } from "./categoricalIntentEvidence";

export type CategoricalClarification = {
  kind: "categorical-option-v1";
  capabilityId: string;
  stepIndex: number;
  field: string;
  options: string[];
  graphFingerprint: string;
};

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
const validFieldPath = (path: unknown): path is string =>
  typeof path === "string" && path.length <= 120 && /^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*$/.test(path) &&
  !path.split(".").some(part => ["__proto__", "prototype", "constructor"].includes(part));

/** Only locally constructed metadata, from a trusted validated plan, is
 * persisted. Validate again at read time; never accept it from client history. */
function validCategoricalClarification(value: unknown): value is CategoricalClarification {
  const row = object(value);
  return !!row && Object.keys(row).length === 6 &&
    row.kind === "categorical-option-v1" && typeof row.capabilityId === "string" &&
    /^[a-zA-Z0-9_.-]{1,100}$/.test(row.capabilityId) && typeof row.stepIndex === "number" &&
    Number.isInteger(row.stepIndex) && row.stepIndex >= 0 && row.stepIndex < 8 && validFieldPath(row.field) &&
    Array.isArray(row.options) && row.options.length >= 2 && row.options.length <= 64 &&
    row.options.every(option => typeof option === "string" && option.length > 0 && option.length <= 100 && option.trim() === option) &&
    new Set(row.options.map(option => option.normalize("NFKC").toLowerCase())).size === row.options.length &&
    typeof row.graphFingerprint === "string" && /^[a-f0-9]{64}$/.test(row.graphFingerprint);
}

function fieldSchema(step: ValidatedWorkflowPlan["steps"][number], field: string): Record<string, unknown> | undefined {
  if (!validFieldPath(field)) return;
  let node: Record<string, unknown> | undefined = step.capability.tool.parameters;
  for (const key of field.split(".")) {
    if (!node) return;
    node = node.type === "array" && /^(?:0|[1-9][0-9]*)$/.test(key)
      ? object(node.items) : object(object(node.properties)?.[key]);
  }
  return node;
}

function graphValue(value: unknown, ids: Map<string, string>): unknown {
  if (Array.isArray(value)) return value.map(item => graphValue(item, ids));
  const row = object(value);
  if (!row) return value;
  const ref = object(row.$result);
  if (Object.keys(row).length === 1 && ref && Object.keys(ref).length === 2 &&
      typeof ref.stepId === "string" && typeof ref.path === "string") {
    const stepId = ids.get(ref.stepId);
    if (!stepId) throw Error("Unknown graph reference");
    return { $result: { stepId, path: ref.path } };
  }
  return Object.fromEntries(Object.keys(row).sort().map(key => [key, graphValue(row[key], ids)]));
}

/** Bind every graph effect and dependency except the one unresolved field.
 * Step names are model-local symbols and can change; order, capabilities,
 * target queries, all other inputs, references, conditions and constraints
 * cannot. The fingerprint never establishes actual stored-record identity. */
function maskedGraphFingerprint(plan: ValidatedWorkflowPlan, stepIndex: number, field: string): string | null {
  if (!validFieldPath(field) || plan.steps.length < 1 || plan.steps.length > 8 || !plan.steps[stepIndex]) return null;
  const ids = new Map(plan.steps.map((step,index) => [step.id, String(index)]));
  if (ids.size !== plan.steps.length || !fieldSchema(plan.steps[stepIndex], field)) return null;
  try {
    const steps = plan.steps.map((step,index) => {
      const input = graphValue(step.input, ids) as Record<string, unknown>;
      if (index === stepIndex) {
        const parts = field.split(".");
        const final = parts.pop()!;
        let parent: unknown = input;
        for (const part of parts) {
          if (!parent || typeof parent !== "object" || !Object.hasOwn(parent,part)) throw Error("Missing field parent");
          parent = (parent as Record<string,unknown>)[part];
        }
        if (!parent || typeof parent !== "object") throw Error("Invalid field parent");
        if (Array.isArray(parent)) {
          if (!/^(?:0|[1-9][0-9]*)$/.test(final) || !Object.hasOwn(parent,final)) throw Error("Invalid field index");
          parent[Number(final)] = null;
        } else delete (parent as Record<string,unknown>)[final];
      }
      const dependsOn = step.dependsOn.map(id => {
        const canonicalId = ids.get(id);
        if (canonicalId === undefined) throw Error("Unknown dependency");
        return canonicalId;
      }).sort();
      return {capabilityId:step.capabilityId,input,dependsOn,
        ...(step.when && {when:graphValue(step.when,ids)})};
    });
    const canonical = graphValue({version:plan.version,constraints:plan.constraints,steps}, new Map([...ids.values()].map(id=>[id,id])));
    return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
  } catch { return null; }
}

export function createCategoricalClarification(plan: ValidatedWorkflowPlan, check: CategoricalEvidenceCheck): CategoricalClarification | null {
  const stepIndex = plan.steps.findIndex(step => step.id === check.stepId && step.capabilityId === check.capabilityId);
  const step = plan.steps[stepIndex];
  const schema = step && fieldSchema(step,check.field);
  if (!schema || !Array.isArray(schema.enum) || !check.currentValues.every(value => (schema.enum as unknown[]).includes(value))) return null;
  const graphFingerprint = maskedGraphFingerprint(plan,stepIndex,check.field);
  if (!graphFingerprint) return null;
  const candidate: CategoricalClarification = {kind:"categorical-option-v1",capabilityId:check.capabilityId,
    stepIndex,field:check.field,options:[...check.currentValues],graphFingerprint};
  return validCategoricalClarification(candidate) ? candidate : null;
}

/** The whole response must be exactly one listed canonical option. No
 * first/last-token heuristics, new clauses, history or free-form aliases. */
export function parseCategoricalClarificationChoice(metadata: CategoricalClarification, message: string): string | null {
  if (!validCategoricalClarification(metadata) || typeof message !== "string") return null;
  const choice = message.trim();
  return metadata.options.includes(choice) ? choice : null;
}

export function validateCategoricalClarificationChoice(metadata: CategoricalClarification, message: string,
  plan: ValidatedWorkflowPlan): boolean {
  const choice = parseCategoricalClarificationChoice(metadata,message);
  if (choice === null) return false;
  const step = plan.steps[metadata.stepIndex];
  if (!step || step.capabilityId !== metadata.capabilityId) return false;
  const schema = fieldSchema(step,metadata.field);
  if (!schema || !Array.isArray(schema.enum) || !metadata.options.every(option => (schema.enum as unknown[]).includes(option))) return false;
  let actual: unknown = step.input;
  for (const key of metadata.field.split(".")) {
    if (!actual || typeof actual !== "object" || !Object.hasOwn(actual,key)) return false;
    actual = (actual as Record<string,unknown>)[key];
  }
  return actual === choice && maskedGraphFingerprint(plan,metadata.stepIndex,metadata.field) === metadata.graphFingerprint;
}

export const V2_CLARIFICATION_PENDING = "assistant_v2_clarification_pending";
export const V2_CLARIFICATION_CONSUMED = "assistant_v2_clarification_consumed";
export const V2_CLARIFICATION_EXPIRED = "assistant_v2_clarification_expired";
export const V2_CLARIFICATION_TTL_MS = 15 * 60_000;

export interface BoundV2Clarification {
  priorRequest: string;
  question: string;
  priorTurnId: string;
  sessionId: string;
  expiresAt: string;
  categorical?: CategoricalClarification;
}

interface PendingClarification extends BoundV2Clarification {
  version: 1;
  accountId: string;
  tokenHash: string;
  planDigest: string;
}

export const validClarificationId = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
export const validConversationId = (value: unknown): value is string => typeof value === "string" && /^[a-zA-Z0-9_-]{8,100}$/.test(value);
export function clarificationTokenHash(token: string) {
  return createHash("sha256").update(token).digest("hex");
}
const isBoundedText = (value: unknown,max: number): value is string =>
  typeof value === "string" && !!value.trim() && value.length <= max;

export function makePendingV2Clarification(input: {
  accountId: string; sessionId: string; priorTurnId: string; priorRequest: string;
  pending: { accountId: string; turnId: string; question: string; planDigest: string; expiresAt: string; categorical?: CategoricalClarification };
  now: Date;
}): { clarificationId: string; clarificationExpiresAt: string; details: PendingClarification } | null {
  const {pending, now} = input;
  if (!validConversationId(input.sessionId) || !validConversationId(input.priorTurnId) ||
      pending.accountId !== input.accountId || pending.turnId !== input.priorTurnId ||
      !validClarificationId(pending.planDigest) || !isBoundedText(input.priorRequest,5000) ||
      !isBoundedText(pending.question,1000) || !Number.isFinite(now.getTime()) ||
      (pending.categorical !== undefined && !validCategoricalClarification(pending.categorical))) return null;
  const providerExpiry = Date.parse(pending.expiresAt);
  if (!Number.isFinite(providerExpiry) || providerExpiry <= now.getTime()) return null;
  const expiresAt = new Date(Math.min(providerExpiry,now.getTime()+V2_CLARIFICATION_TTL_MS)).toISOString();
  const clarificationId = randomBytes(32).toString("hex");
  return {clarificationId,clarificationExpiresAt:expiresAt,details:{
    version:1, accountId:input.accountId, sessionId:input.sessionId, priorTurnId:input.priorTurnId,
    priorRequest:input.priorRequest, question:pending.question, expiresAt,
    planDigest:pending.planDigest, tokenHash:clarificationTokenHash(clarificationId),
    ...(pending.categorical && {categorical:{...pending.categorical,options:[...pending.categorical.options]}}),
  }};
}

interface PendingRow { id: string; workflowId: string; detailsJson: unknown; requestId: string }
export interface V2ClarificationStore {
  findPending(input:{ accountId:string; tokenHash:string; notBefore:Date }): Promise<PendingRow[]>;
  /** Compare-and-set on the same event ID, owner, workflow, pending code and
   * terminal completed status. Implementations must atomically change code
   * and discard the raw prior text. Never reissue a consumed token. */
  consumePending(input:{ eventId:string; workflowId:string; accountId:string; notBefore:Date;
    details:{version:1;tokenHash:string;sessionId:string;priorTurnId:string;expiresAt:string;claimedByRequestId:string;planDigest:string}
  }): Promise<boolean>;
}

function readPending(value:unknown): PendingClarification|null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const d=value as Record<string,unknown>;
  if (d.version!==1 || !isBoundedText(d.accountId,200) || !validConversationId(d.sessionId) ||
      !validConversationId(d.priorTurnId) || !isBoundedText(d.priorRequest,5000) || !isBoundedText(d.question,1000) ||
      !validClarificationId(d.tokenHash) || !validClarificationId(d.planDigest) ||
      typeof d.expiresAt!=="string" || !Number.isFinite(Date.parse(d.expiresAt)) ||
      (d.categorical !== undefined && !validCategoricalClarification(d.categorical))) return null;
  return d as unknown as PendingClarification;
}

/** Claim once, before the provider sees the prior request. The token binds
 * server-stored evidence, never permission, prior history or a plan. A failed
 * turn sacrifices the token; the user must state the request again. */
export async function claimV2Clarification(store:V2ClarificationStore,input:{
  accountId:string; sessionId:string; clarificationId:string; currentRequestId:string; now:Date;
}):Promise<BoundV2Clarification|null> {
  const {now,accountId,sessionId,currentRequestId}=input;
  if (!validConversationId(sessionId) || !validConversationId(currentRequestId) ||
      !validClarificationId(input.clarificationId) || !Number.isFinite(now.getTime())) return null;
  const tokenHash=clarificationTokenHash(input.clarificationId);
  const notBefore=new Date(now.getTime()-V2_CLARIFICATION_TTL_MS);
  const rows=await store.findPending({accountId,tokenHash,notBefore});
  if(rows.length!==1)return null;
  const row=rows[0],d=readPending(row.detailsJson);
  if(!d||d.accountId!==accountId||d.tokenHash!==tokenHash||d.sessionId!==sessionId||d.priorTurnId!==row.requestId||
     d.priorTurnId===currentRequestId||Date.parse(d.expiresAt)<=now.getTime())return null;
  if(!await store.consumePending({eventId:row.id,workflowId:row.workflowId,accountId,notBefore,
    details:{version:1,tokenHash,sessionId,priorTurnId:d.priorTurnId,expiresAt:d.expiresAt,
      claimedByRequestId:currentRequestId,planDigest:d.planDigest}}))return null;
  return {priorRequest:d.priorRequest,question:d.question,priorTurnId:d.priorTurnId,sessionId,expiresAt:d.expiresAt,
    ...(d.categorical && {categorical:{...d.categorical,options:[...d.categorical.options]}})};
}
