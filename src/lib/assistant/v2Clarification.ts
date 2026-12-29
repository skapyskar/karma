import { createHash, randomBytes } from "node:crypto";
import type { ValidatedWorkflowPlan, WorkflowPlan } from "./workflowPlan";
import type { CategoricalEvidenceCheck } from "./categoricalIntentEvidence";
import { validateV2IntentLedger } from "./intentLedger";
import { validScopeConfirmation, type ScopeConfirmation } from "./v2ScopeConfirmation";
import { SCOPE_CONFIRMATION_QUESTION_MAX_LENGTH } from "./chatLimits";

type DraftLedger = {
  requested: Array<{ id: string; capabilityId: string; stepId: string }>;
  prerequisites: Array<{ stepId: string; forRequestedId: string }>;
};
type MaskedDraft = { plan: WorkflowPlan; ledger: DraftLedger };
export type CategoricalClarification = {
  kind: "categorical-option-v2";
  capabilityId: string;
  stepIndex: number;
  field: string;
  options: string[];
  graphFingerprint: string;
  draft: MaskedDraft;
  draftDigest: string;
};
type CategoricalDecision = {
  action: "PLAN"; message: ""; plan: WorkflowPlan;
  intentLedger: { requested: Array<DraftLedger["requested"][number] & {evidenceSource:"current"; priorEvidenceSource:"prior"}>; prerequisites: DraftLedger["prerequisites"] };
};

const MAX_DRAFT_BYTES = 16 * 1024;
function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
const protectedKeys = new Set(["__proto__","prototype","constructor","apikey","password","secret","credentials","authorization","cookie","token"]);
const validFieldPath = (path: unknown): path is string =>
  typeof path === "string" && path.length <= 120 && /^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*$/.test(path) &&
  !path.split(".").some(part => protectedKeys.has(part.toLowerCase()));
function exact(row: unknown, keys: string[]): row is Record<string,unknown> {
  const value=object(row);
  return !!value && Object.keys(value).length===keys.length && keys.every(key=>Object.hasOwn(value,key));
}
const identifier = (value: unknown): value is string => typeof value==="string" && /^[a-zA-Z0-9_-]{1,64}$/.test(value);
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

function boundedJson(value: unknown): boolean {
  let count=0;
  function visit(node: unknown, depth: number): boolean {
    if (++count>2048 || depth>16) return false;
    if (node===null || typeof node==="boolean") return true;
    if (typeof node==="string") return node.length<=5000;
    if (typeof node==="number") return Number.isFinite(node);
    if (Array.isArray(node)) return node.length<=100 && node.every(item=>visit(item,depth+1));
    const row=object(node);
    return !!row && (Object.getPrototypeOf(row)===Object.prototype || Object.getPrototypeOf(row)===null) &&
      Object.keys(row).length<=64 && Object.entries(row).every(([key,item])=>
        key.length>0 && key.length<=120 && !protectedKeys.has(key.toLowerCase().replace(/[-_]/g,"")) && !protectedKeys.has(key.toLowerCase()) && visit(item,depth+1));
  }
  try {return visit(value,0) && Buffer.byteLength(JSON.stringify(value),"utf8")<=MAX_DRAFT_BYTES;}
  catch {return false;}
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

function fieldParent(input: Record<string, unknown>, field: string): {parent: Record<string,unknown>|unknown[]; key:string} | null {
  const parts=field.split(".");
  const key=parts.pop()!;
  let parent:unknown=input;
  for (const part of parts) {
    if (!parent || typeof parent!=="object" || !Object.hasOwn(parent,part)) return null;
    parent=(parent as Record<string,unknown>)[part];
  }
  if (!parent || typeof parent!=="object" || (Array.isArray(parent) && (!/^(?:0|[1-9][0-9]*)$/.test(key) || !Object.hasOwn(parent,key)))) return null;
  return {parent:parent as Record<string,unknown>|unknown[],key};
}

/** Canonical draft deliberately excludes the unresolved enum and all model
 * objectives/constraints prose. The graph remains unapproved, unexecuted
 * evidence only; current registered schemas and semantic review still gate it. */
function maskedGraph(plan: WorkflowPlan, stepIndex: number, field: string): WorkflowPlan | null {
  if (!validFieldPath(field) || plan.steps.length<1 || plan.steps.length>8 || !plan.steps[stepIndex]) return null;
  const ids=new Map(plan.steps.map((step,index)=>[step.id,`s${index}`]));
  if(ids.size!==plan.steps.length)return null;
  try {
    const steps=plan.steps.map((step,index)=>{
      const input=graphValue(step.input,ids) as Record<string,unknown>;
      if(index===stepIndex){
        const location=fieldParent(input,field);
        if(!location)throw Error("Missing field parent");
        if(Array.isArray(location.parent))location.parent[Number(location.key)]=null;
        else delete location.parent[location.key];
      }
      const dependsOn=step.dependsOn.map(id=>{const canonicalId=ids.get(id);if(!canonicalId)throw Error("Unknown dependency");return canonicalId;}).sort();
      return {id:`s${index}`,capabilityId:step.capabilityId,input,dependsOn,
        ...(step.when && {when:graphValue(step.when,ids) as NonNullable<WorkflowPlan["steps"][number]["when"]>})};
    });
    const canonical=graphValue({version:plan.version,constraints:plan.constraints,steps},new Map([...ids.values()].map(id=>[id,id]))) as WorkflowPlan;
    return boundedJson(canonical)?canonical:null;
  }catch{return null;}
}

function draftLedger(ledger: unknown, plan: ValidatedWorkflowPlan): DraftLedger | null {
  if(!exact(ledger,["requested","prerequisites"]) || !Array.isArray(ledger.requested)||!Array.isArray(ledger.prerequisites))return null;
  const steps=new Map(plan.steps.map((step,index)=>[step.id,`s${index}`]));
  const requestedIds=new Map<string,string>();
  const requested:DraftLedger["requested"]=[];
  const prerequisites:DraftLedger["prerequisites"]=[];
  for(const entry of ledger.requested){
    if(!exact(entry,["id","capabilityId","stepId","evidenceSource"])||!identifier(entry.id)||!identifier(entry.stepId)||
      typeof entry.capabilityId!=="string"||entry.evidenceSource!=="current")return null;
    const stepId=steps.get(entry.stepId);
    if(!stepId||requestedIds.has(entry.id))return null;
    const id=`r${requested.length}`;requestedIds.set(entry.id,id);
    requested.push({id,capabilityId:entry.capabilityId,stepId});
  }
  for(const entry of ledger.prerequisites){
    if(!exact(entry,["stepId","forRequestedId"])||!identifier(entry.stepId)||!identifier(entry.forRequestedId))return null;
    const stepId=steps.get(entry.stepId),forRequestedId=requestedIds.get(entry.forRequestedId);
    if(!stepId||!forRequestedId)return null;
    prerequisites.push({stepId,forRequestedId});
  }
  return {requested,prerequisites};
}

function validDraft(value: unknown, stepIndex: number, field: string, capabilityId: string): value is MaskedDraft {
  if(!boundedJson(value)||!exact(value,["plan","ledger"])||!exact(value.plan,["version","constraints","steps"])||
    value.plan.version!==1||!exact(value.plan.constraints,["maxSteps","validateAllBeforeExecution"])||
    value.plan.constraints.maxSteps!==8||value.plan.constraints.validateAllBeforeExecution!==true||
    !Array.isArray(value.plan.steps)||value.plan.steps.length<1||value.plan.steps.length>8||
    !exact(value.ledger,["requested","prerequisites"])||!Array.isArray(value.ledger.requested)||!Array.isArray(value.ledger.prerequisites)||
    !value.ledger.requested.length||value.ledger.requested.length>8||value.ledger.prerequisites.length>8)return false;
  const steps=value.plan.steps;
  for(const [index,step] of steps.entries()){
    if(!exact(step,["id","capabilityId","input","dependsOn",...(object(step)?.when===undefined?[]:["when"])])||
      step.id!==`s${index}`||typeof step.capabilityId!=="string"||!/^[a-zA-Z0-9_.-]{1,100}$/.test(step.capabilityId)||
      !object(step.input)||!Array.isArray(step.dependsOn)||new Set(step.dependsOn).size!==step.dependsOn.length||
      step.dependsOn.some(dep=>typeof dep!=="string"||!steps.slice(0,index).some(prior=>prior.id===dep)))return false;
  }
  const target=steps[stepIndex];
  if(!target||target.capabilityId!==capabilityId)return false;
  const location=fieldParent(target.input,field);
  if(!location||(Array.isArray(location.parent)?location.parent[Number(location.key)]!==null:Object.hasOwn(location.parent,location.key)))return false;
  const covered=new Set<string>();
  const requestedIds=new Set<string>();
  for(const [index,entry] of value.ledger.requested.entries()){
    if(!exact(entry,["id","capabilityId","stepId"])||entry.id!==`r${index}`||!identifier(entry.stepId)||
      covered.has(entry.stepId)||!steps.some(step=>step.id===entry.stepId&&step.capabilityId===entry.capabilityId))return false;
    covered.add(entry.stepId);requestedIds.add(entry.id);
  }
  for(const entry of value.ledger.prerequisites){
    if(!exact(entry,["stepId","forRequestedId"])||!identifier(entry.stepId)||!identifier(entry.forRequestedId)||
      covered.has(entry.stepId)||!requestedIds.has(entry.forRequestedId)||!steps.some(step=>step.id===entry.stepId))return false;
    covered.add(entry.stepId);
  }
  return covered.size===steps.length;
}

function signedDraftShape(value: Omit<CategoricalClarification,"draftDigest">): unknown {
  const ids=new Map(value.draft.plan.steps.map(step=>[step.id,step.id]));
  return graphValue(value,ids);
}

/** Old categorical tokens without a masked draft cannot resume. Generic
 * untyped tokens are unchanged. Recheck metadata integrity at every use;
 * the digest detects corruption, not authority or permission. */
function validCategoricalClarification(value: unknown): value is CategoricalClarification {
  const row=object(value);
  if(!row||!exact(row,["kind","capabilityId","stepIndex","field","options","graphFingerprint","draft","draftDigest"])||
    row.kind!=="categorical-option-v2"||typeof row.capabilityId!=="string"||
    !/^[a-zA-Z0-9_.-]{1,100}$/.test(row.capabilityId)||typeof row.stepIndex!=="number"||!Number.isInteger(row.stepIndex)||
    row.stepIndex<0||row.stepIndex>=8||!validFieldPath(row.field)||!Array.isArray(row.options)||row.options.length<2||row.options.length>64||
    row.options.some(option=>typeof option!=="string"||!option.length||option.length>100||option.trim()!==option)||
    new Set(row.options.map(option=>option.normalize("NFKC").toLowerCase())).size!==row.options.length||
    typeof row.graphFingerprint!=="string"||!/^[a-f0-9]{64}$/.test(row.graphFingerprint)||
    typeof row.draftDigest!=="string"||!/^[a-f0-9]{64}$/.test(row.draftDigest)||
    !validDraft(row.draft,row.stepIndex,row.field,row.capabilityId))return false;
  const {draftDigest,...rest}=row as unknown as CategoricalClarification;
  try {
    const masked=maskedGraph(rest.draft.plan,rest.stepIndex,rest.field);
    return !!masked&&digest(masked)===rest.graphFingerprint&&digest(signedDraftShape(rest))===draftDigest;
  }catch{return false;}
}

export function createCategoricalClarification(plan: ValidatedWorkflowPlan, check: CategoricalEvidenceCheck,
  ledger: unknown, originalRequest: string): CategoricalClarification | null {
  const stepIndex=plan.steps.findIndex(step=>step.id===check.stepId&&step.capabilityId===check.capabilityId);
  const step=plan.steps[stepIndex],schema=step&&fieldSchema(step,check.field);
  if(!schema||!Array.isArray(schema.enum)||!check.currentValues.every(value=>(schema.enum as unknown[]).includes(value))||
    !validateV2IntentLedger(ledger,plan,originalRequest).valid)return null;
  const masked=maskedGraph(plan,stepIndex,check.field),coverage=draftLedger(ledger,plan);
  if(!masked||!coverage)return null;
  const partial:Omit<CategoricalClarification,"draftDigest">={kind:"categorical-option-v2",capabilityId:check.capabilityId,
    stepIndex,field:check.field,options:[...check.currentValues],graphFingerprint:digest(masked),draft:{plan:masked,ledger:coverage}};
  try{
    const candidate:CategoricalClarification={...partial,draftDigest:digest(signedDraftShape(partial))};
    return validCategoricalClarification(candidate)?candidate:null;
  }catch{return null;}
}

/** The whole response must be exactly one listed canonical option. No
 * first/last-token heuristics, new clauses, history or free-form aliases. */
export function parseCategoricalClarificationChoice(metadata: CategoricalClarification, message: string): string | null {
  if (!validCategoricalClarification(metadata) || typeof message !== "string") return null;
  const choice = message.trim();
  return metadata.options.includes(choice) ? choice : null;
}

/** Deterministic fresh decision only, not dispatch. The provider must run
 * the exact same strict graph, source-ledger, capability, account and scene
 * validation, independent semantic review and approval gates before effects. */
export function compileCategoricalClarificationDecision(metadata: CategoricalClarification, message: string): CategoricalDecision | null {
  const choice=parseCategoricalClarificationChoice(metadata,message);
  if(choice===null)return null;
  const plan=structuredClone(metadata.draft.plan),ledger=structuredClone(metadata.draft.ledger);
  const location=fieldParent(plan.steps[metadata.stepIndex].input,metadata.field);
  if(!location)return null;
  if(Array.isArray(location.parent))location.parent[Number(location.key)]=choice;
  else location.parent[location.key]=choice;
  // No model-authored prose or prior approval survives the clarification.
  plan.objective="Continue the explicitly resolved categorical request.";
  plan.userConstraints=[];
  return {action:"PLAN",message:"",plan,intentLedger:{
    requested:ledger.requested.map(entry=>({...entry,evidenceSource:"current",priorEvidenceSource:"prior"})),prerequisites:ledger.prerequisites,
  }};
}

export function validateCategoricalClarificationChoice(metadata: CategoricalClarification, message: string,
  plan: ValidatedWorkflowPlan): boolean {
  const choice=parseCategoricalClarificationChoice(metadata,message);
  if(choice===null)return false;
  const step=plan.steps[metadata.stepIndex];
  if(!step||step.capabilityId!==metadata.capabilityId)return false;
  const schema=fieldSchema(step,metadata.field);
  if(!schema||!Array.isArray(schema.enum)||!metadata.options.every(option=>(schema.enum as unknown[]).includes(option)))return false;
  const location=fieldParent(step.input,metadata.field);
  if(!location)return false;
  const actual=Array.isArray(location.parent)?location.parent[Number(location.key)]:location.parent[location.key];
  const masked=maskedGraph(plan,metadata.stepIndex,metadata.field);
  return actual===choice&&!!masked&&digest(masked)===metadata.graphFingerprint;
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
  scopeConfirmation?: ScopeConfirmation;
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
  pending: { accountId: string; turnId: string; question: string; planDigest: string; expiresAt: string; categorical?: CategoricalClarification; scopeConfirmation?: ScopeConfirmation };
  now: Date;
}): { clarificationId: string; clarificationExpiresAt: string; details: PendingClarification } | null {
  const {pending, now} = input;
  if (!validConversationId(input.sessionId) || !validConversationId(input.priorTurnId) ||
      pending.accountId !== input.accountId || pending.turnId !== input.priorTurnId ||
      !validClarificationId(pending.planDigest) || !isBoundedText(input.priorRequest,5000) ||
      !isBoundedText(pending.question,pending.scopeConfirmation !== undefined ? SCOPE_CONFIRMATION_QUESTION_MAX_LENGTH : 1000) || !Number.isFinite(now.getTime()) ||
      (pending.categorical !== undefined && !validCategoricalClarification(pending.categorical)) ||
      (pending.scopeConfirmation !== undefined && (pending.categorical !== undefined ||
        !validScopeConfirmation(pending.scopeConfirmation) || pending.question !== pending.scopeConfirmation.question))) return null;
  const providerExpiry = Date.parse(pending.expiresAt);
  if (!Number.isFinite(providerExpiry) || providerExpiry <= now.getTime()) return null;
  const expiresAt = new Date(Math.min(providerExpiry,now.getTime()+V2_CLARIFICATION_TTL_MS)).toISOString();
  const clarificationId = randomBytes(32).toString("hex");
  return {clarificationId,clarificationExpiresAt:expiresAt,details:{
    version:1, accountId:input.accountId, sessionId:input.sessionId, priorTurnId:input.priorTurnId,
    priorRequest:input.priorRequest, question:pending.question, expiresAt,
    planDigest:pending.planDigest, tokenHash:clarificationTokenHash(clarificationId),
    ...(pending.categorical && {categorical:structuredClone(pending.categorical)}),
    ...(pending.scopeConfirmation && {scopeConfirmation:structuredClone(pending.scopeConfirmation)}),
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
      !validConversationId(d.priorTurnId) || !isBoundedText(d.priorRequest,5000) || !isBoundedText(d.question,d.scopeConfirmation !== undefined ? SCOPE_CONFIRMATION_QUESTION_MAX_LENGTH : 1000) ||
      !validClarificationId(d.tokenHash) || !validClarificationId(d.planDigest) ||
      typeof d.expiresAt!=="string" || !Number.isFinite(Date.parse(d.expiresAt)) ||
      (d.categorical !== undefined && !validCategoricalClarification(d.categorical)) ||
      (d.scopeConfirmation !== undefined && (d.categorical !== undefined || !validScopeConfirmation(d.scopeConfirmation) ||
        d.question !== d.scopeConfirmation.question))) return null;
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
    ...(d.categorical && {categorical:structuredClone(d.categorical)}),
    ...(d.scopeConfirmation && {scopeConfirmation:structuredClone(d.scopeConfirmation)})};
}
