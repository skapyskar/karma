import { createHash, randomBytes } from "node:crypto";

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
  pending: { accountId: string; turnId: string; question: string; planDigest: string; expiresAt: string };
  now: Date;
}): { clarificationId: string; clarificationExpiresAt: string; details: PendingClarification } | null {
  const {pending, now} = input;
  if (!validConversationId(input.sessionId) || !validConversationId(input.priorTurnId) ||
      pending.accountId !== input.accountId || pending.turnId !== input.priorTurnId ||
      !validClarificationId(pending.planDigest) || !isBoundedText(input.priorRequest,5000) ||
      !isBoundedText(pending.question,1000) || !Number.isFinite(now.getTime())) return null;
  const providerExpiry = Date.parse(pending.expiresAt);
  if (!Number.isFinite(providerExpiry) || providerExpiry <= now.getTime()) return null;
  const expiresAt = new Date(Math.min(providerExpiry,now.getTime()+V2_CLARIFICATION_TTL_MS)).toISOString();
  const clarificationId = randomBytes(32).toString("hex");
  return {clarificationId,clarificationExpiresAt:expiresAt,details:{
    version:1, accountId:input.accountId, sessionId:input.sessionId, priorTurnId:input.priorTurnId,
    priorRequest:input.priorRequest, question:pending.question, expiresAt,
    planDigest:pending.planDigest, tokenHash:clarificationTokenHash(clarificationId),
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
      typeof d.expiresAt!=="string" || !Number.isFinite(Date.parse(d.expiresAt))) return null;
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
  return {priorRequest:d.priorRequest,question:d.question,priorTurnId:d.priorTurnId,sessionId,expiresAt:d.expiresAt};
}
