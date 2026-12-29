import { prisma } from "@/lib/db";
import type { Prisma } from "../../../prisma/generated/client";
import { V2_CLARIFICATION_PENDING, V2_CLARIFICATION_CONSUMED, V2_CLARIFICATION_EXPIRED,
  V2_CLARIFICATION_TTL_MS, claimV2Clarification,
  type BoundV2Clarification, type V2ClarificationStore } from "./v2Clarification";

const CONVERSATION_LATEST = "assistant_v2_conversation_latest";
const CONVERSATION_SUPERSEDED = "assistant_v2_conversation_superseded";
type EventDb = Pick<Prisma.TransactionClient,"assistantWorkflowEvent">;


function storeFor(db:EventDb,latestWorkflowId?:string):V2ClarificationStore {
  return {
  async findPending({accountId,tokenHash,notBefore}) {
    const rows = await db.assistantWorkflowEvent.findMany({
      where:{code:V2_CLARIFICATION_PENDING,workflow:{userId:accountId,status:"COMPLETED"},
        ...(latestWorkflowId && {workflowId:latestWorkflowId}),
        createdAt:{gte:notBefore},detailsJson:{path:["tokenHash"],equals:tokenHash}},
      select:{id:true,workflowId:true,detailsJson:true,workflow:{select:{requestId:true}}},
      take:2,
    });
    return rows.map(row=>({...row,requestId:row.workflow.requestId}));
  },
  async consumePending({eventId,workflowId,accountId,notBefore,details}) {
    if(latestWorkflowId&&workflowId!==latestWorkflowId)return false;
    const changed=await db.assistantWorkflowEvent.updateMany({
      where:{id:eventId,workflowId,code:V2_CLARIFICATION_PENDING,createdAt:{gte:notBefore},
        workflow:{userId:accountId,status:"COMPLETED"},detailsJson:{path:["tokenHash"],equals:details.tokenHash}},
      data:{code:V2_CLARIFICATION_CONSUMED,detailsJson:details},
    });
    return changed.count===1;
  },
  };
}
export const clarificationStore = storeFor(prisma);
/** Keep transient raw question/request text out of long-term workflow history.
 * Bounded account-owned housekeeping; never delete unrelated workflow events.
 * Pending rows are redacted on claim or expiry, abandoned chat turns on the
 * next fresh request in that same conversation. */
async function redactWithDb(db:EventDb,accountId:string,sessionId:string,now:Date,abandonSession:boolean) {
  const stale = await db.assistantWorkflowEvent.findMany({
    where:{workflow:{userId:accountId},code:V2_CLARIFICATION_PENDING,
      OR:[{createdAt:{lte:new Date(now.getTime()-V2_CLARIFICATION_TTL_MS)}},
        {detailsJson:{path:["sessionId"],equals:sessionId}}]},
    select:{id:true,createdAt:true,detailsJson:true},orderBy:{createdAt:"asc"},take:24,
  });
  const ids=stale.filter(row=>{
    const details=row.detailsJson;
    const d=details && typeof details==="object" && !Array.isArray(details) ? details as Record<string,unknown> : {};
    const expiry=typeof d.expiresAt==="string"?Date.parse(d.expiresAt):NaN;
    return row.createdAt.getTime()<=now.getTime()-V2_CLARIFICATION_TTL_MS ||
      !Number.isFinite(expiry) || expiry<=now.getTime() || (abandonSession&&d.sessionId===sessionId);
  }).map(row=>row.id);
  if(ids.length)await db.assistantWorkflowEvent.updateMany({
    where:{id:{in:ids},workflow:{userId:accountId},code:V2_CLARIFICATION_PENDING},
    data:{code:V2_CLARIFICATION_EXPIRED,detailsJson:{version:1,redacted:true}},
  });
}




export const redactPendingClarifications=(accountId:string,sessionId:string,now:Date,abandonSession:boolean)=>
  redactWithDb(prisma,accountId,sessionId,now,abandonSession);

/** Serialize only the short event-generation transaction, using the same
 * account-first lock order as task writes. Provider and network calls occur
 * entirely outside this transaction. */
async function lockAccount(tx:Prisma.TransactionClient,accountId:string) {
  const rows=await tx.$queryRaw<{id:string}[]>`SELECT id FROM "User" WHERE id = ${accountId} FOR UPDATE`;
  if(rows.length!==1)throw new Error("Clarification account unavailable");
  // Account lock precedes the active-device lock, exactly as task writes.
  const {assertActiveDeviceTransaction}=await import("@/lib/activeDeviceRequest");
  await assertActiveDeviceTransaction(tx,accountId);
}

async function latestConversation(tx:Prisma.TransactionClient,accountId:string,sessionId:string) {
  const rows=await tx.assistantWorkflowEvent.findMany({
    where:{workflow:{userId:accountId},code:CONVERSATION_LATEST,detailsJson:{path:["sessionId"],equals:sessionId}},
    select:{id:true,workflowId:true},take:2,
  });
  if(rows.length>1)throw new Error("Conversation fence ambiguous");
  return rows[0];
}

/** Atomically claim a prior clarification only from the actual latest
 * conversation generation and advance to the current admitted request.
 * Concurrent older outputs cannot resurrect a token after a newer admission. */
export async function admitV2ConversationTurn(input:{accountId:string;sessionId:string;workflowId:string;
  currentRequestId:string;clarificationId?:string;now:Date}):
  Promise<{admitted:true;boundClarification?:BoundV2Clarification}|{admitted:false}> {
  return prisma.$transaction(async tx=>{
    await lockAccount(tx,input.accountId);
    const current=await tx.assistantWorkflow.findFirst({
      where:{id:input.workflowId,userId:input.accountId,requestId:input.currentRequestId,status:"EXECUTING"},select:{id:true},
    });
    if(!current)return {admitted:false};
    const latest=await latestConversation(tx,input.accountId,input.sessionId);
    // Redact expired rows even on an invalid attempt. A fresh turn abandons
    // pending questions in this same conversation; unrelated chats remain.
    await redactWithDb(tx,input.accountId,input.sessionId,input.now,!input.clarificationId);
    let boundClarification:BoundV2Clarification|undefined;
    if(input.clarificationId){
      if(!latest)return {admitted:false};
      const claimed=await claimV2Clarification(storeFor(tx,latest.workflowId),{accountId:input.accountId,
        sessionId:input.sessionId,clarificationId:input.clarificationId,currentRequestId:input.currentRequestId,now:input.now});
      if(!claimed)return {admitted:false};
      boundClarification=claimed;
    }
    if(latest){
      const advanced=await tx.assistantWorkflowEvent.updateMany({
        where:{id:latest.id,workflowId:latest.workflowId,code:CONVERSATION_LATEST,workflow:{userId:input.accountId}},
        data:{code:CONVERSATION_SUPERSEDED},
      });
      if(advanced.count!==1)throw new Error("Conversation generation changed");
    }
    await tx.assistantWorkflowEvent.create({data:{workflowId:input.workflowId,state:"EXECUTING",code:CONVERSATION_LATEST,
      detailsJson:{version:1,sessionId:input.sessionId,requestId:input.currentRequestId}}});
    return {admitted:true,...(boundClarification&&{boundClarification})};
  });
}

/** Publish the opaque clarification handle only while this current workflow
 * is the latest generation of this exact authenticated conversation. */
export async function persistV2ConversationClarification(input:{accountId:string;sessionId:string;
  workflowId:string;details:Prisma.InputJsonObject}):Promise<boolean>{
  return prisma.$transaction(async tx=>{
    await lockAccount(tx,input.accountId);
    const latest=await latestConversation(tx,input.accountId,input.sessionId);
    if(latest?.workflowId!==input.workflowId)return false;
    const current=await tx.assistantWorkflow.findFirst({where:{id:input.workflowId,userId:input.accountId,status:"EXECUTING"},select:{id:true}});
    if(!current)return false;
    await tx.assistantWorkflowEvent.create({data:{workflowId:input.workflowId,state:"EXECUTING",code:V2_CLARIFICATION_PENDING,detailsJson:input.details}});
    return true;
  });
}
