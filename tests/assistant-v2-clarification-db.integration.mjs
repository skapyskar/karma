import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createJiti } from "./prisma-jiti.mjs";
import { Pool } from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import { qualificationDatabaseUrl, verifyQualificationDatabase } from "../scripts/qualification-db-identity.mjs";

function testCategoricalMetadata(createCategoricalClarification) {
  const read={id:"tasks.search",policy:"read",risk:"read",tool:{parameters:{type:"object",properties:{query:{type:"string"}}}}};
  const update={id:"tasks.update",policy:"preview",risk:"significant",tool:{parameters:{type:"object",properties:{tier:{type:"string",enum:["B","S"]}}}}};
  const plan={version:1,constraints:{maxSteps:8,validateAllBeforeExecution:true},steps:[
    {id:"find",capabilityId:read.id,capability:read,input:{query:"Gym"},dependsOn:[]},
    {id:"edit",capabilityId:update.id,capability:update,input:{taskId:{$result:{stepId:"find",path:"tasks.0.id"}},tier:"B"},dependsOn:["find"]},
  ]};
  const ledger={requested:[{id:"edit-op",capabilityId:update.id,stepId:"edit",evidenceSource:"current"}],prerequisites:[{stepId:"find",forRequestedId:"edit-op"}]};
  return createCategoricalClarification(plan,{stepId:"edit",capabilityId:update.id,field:"tier",allowedValues:["B","S"],proposedValue:"B",currentValues:["B","S"],priorValues:[]},ledger,"Change Gym to B, then S.");
}

const url=qualificationDatabaseUrl(process.env.KARMA_TEST_DATABASE_URL);
const disposableMarker=process.env.KARMA_QUALIFICATION_DB_MARKER;
const jiti=createJiti(import.meta.url,{alias:{"@":fileURLToPath(new URL("../src",import.meta.url))}});
const {PrismaClient}=await jiti.import("../prisma/generated/client.ts");
const pool=new Pool({connectionString:url.href});
const db=new PrismaClient({adapter:new PrismaPg(pool)});
globalThis.prisma=db;
const users=[];
try {
  await verifyQualificationDatabase(pool,disposableMarker);
  for(let i=0;i<2;i++)users.push(await db.user.create({data:{email:`${randomUUID()}@example.invalid`}}));
  const [a,b]=users;
  const {clarificationStore,redactPendingClarifications,admitV2ConversationTurn,persistV2ConversationClarification}=
    await jiti.import("../src/lib/assistant/v2ClarificationStore.ts");
  const {createCategoricalClarification,makePendingV2Clarification,claimV2Clarification,V2_CLARIFICATION_PENDING,V2_CLARIFICATION_CONSUMED,V2_CLARIFICATION_EXPIRED,V2_CLARIFICATION_TTL_MS}=
    await jiti.import("../src/lib/assistant/v2Clarification.ts");
  const now=new Date(),sessionId=randomUUID(),priorRequest="Create a weekly task Graph revision at 6 PM; clarify day";
  const categorical=testCategoricalMetadata(createCategoricalClarification);assert.ok(categorical);
  async function seed({expired=false,status="COMPLETED",thread=sessionId,owner=a,typed=false}={}){
    const priorTurnId=randomUUID(),issued=expired?new Date(now.getTime()-V2_CLARIFICATION_TTL_MS-100):now;
    const pending={accountId:owner.id,turnId:priorTurnId,question:"Which weekday?",planDigest:"a".repeat(64),
      expiresAt:new Date(issued.getTime()+V2_CLARIFICATION_TTL_MS).toISOString(),...(typed&&{categorical})};
    const prepared=makePendingV2Clarification({accountId:owner.id,sessionId:thread,priorTurnId,priorRequest,pending,now:issued});
    const workflow=await db.assistantWorkflow.create({data:{userId:owner.id,requestId:priorTurnId,inputFingerprint:"fixture",status}});
    const event=await db.assistantWorkflowEvent.create({data:{workflowId:workflow.id,state:"EXECUTING",code:V2_CLARIFICATION_PENDING,
      detailsJson:prepared.details,createdAt:issued}});
    return {prepared,event};
  }
  const f=await seed({typed:true});
  const claim=(target=f,changes={})=>claimV2Clarification(clarificationStore,{
    accountId:a.id,sessionId,clarificationId:target.prepared.clarificationId,currentRequestId:randomUUID(),now,...changes});
  assert.equal(await claim(f,{accountId:b.id}),null);
  assert.equal(await claim(f,{sessionId:randomUUID()}),null);
  assert.equal((await db.assistantWorkflowEvent.findUniqueOrThrow({where:{id:f.event.id}})).code,V2_CLARIFICATION_PENDING);
  const results=await Promise.all(Array.from({length:8},()=>claim()));
  assert.equal(results.filter(Boolean).length,1,"Exactly one concurrent database CAS succeeds.");
  assert.equal(results.find(Boolean).priorRequest,priorRequest);
  assert.deepEqual(results.find(Boolean).categorical,categorical);
  const consumed=await db.assistantWorkflowEvent.findUniqueOrThrow({where:{id:f.event.id}});
  assert.equal(consumed.code,V2_CLARIFICATION_CONSUMED);
  assert.equal(Object.hasOwn(consumed.detailsJson,"priorRequest"),false);
  assert.equal(Object.hasOwn(consumed.detailsJson,"question"),false);
  assert.equal(Object.hasOwn(consumed.detailsJson,"categorical"),false);
  assert.equal(await claim(),null,"Even a fresh request ID cannot replay a consumed clarification.");
  const stale=await seed({expired:true,typed:true});
  const cancelled=await seed({status:"CANCELLED"});
  assert.equal(await claim(stale),null);
  assert.equal(await claim(cancelled),null);
  const other=await seed({expired:true,owner:b});
  await redactPendingClarifications(a.id,sessionId,now,false);
  const expired=await db.assistantWorkflowEvent.findUniqueOrThrow({where:{id:stale.event.id}});
  assert.equal(expired.code,V2_CLARIFICATION_EXPIRED);
  assert.equal(Object.hasOwn(expired.detailsJson,"categorical"),false);
  assert.equal((await db.assistantWorkflowEvent.findUniqueOrThrow({where:{id:other.event.id}})).code,V2_CLARIFICATION_PENDING,
    "Account-only housekeeping never touches another account.");
  const abandoned=await seed();
  await redactPendingClarifications(a.id,sessionId,now,true);
  const redacted=await db.assistantWorkflowEvent.findUniqueOrThrow({where:{id:abandoned.event.id}});
  assert.equal(redacted.code,V2_CLARIFICATION_EXPIRED);
  assert.equal(Object.hasOwn(redacted.detailsJson,"priorRequest"),false);
  assert.equal(await claim(abandoned),null);
  // Real generation fence: an older provider output races a newer freshly
  // admitted request in the same conversation. Only the current generation
  // may publish, and only one new request may consume that token.
  const fenceSession=randomUUID();
  async function newExecuting(){
    const requestId=randomUUID();
    return db.assistantWorkflow.create({data:{userId:a.id,requestId,inputFingerprint:"fence-fixture",status:"EXECUTING"}});
  }
  function admission(workflow,clarificationId){
    return admitV2ConversationTurn({accountId:a.id,sessionId:fenceSession,workflowId:workflow.id,
      currentRequestId:workflow.requestId,now:new Date(),...(clarificationId&&{clarificationId})});
  }
  function proposed(workflow){
    return makePendingV2Clarification({accountId:a.id,sessionId:fenceSession,priorTurnId:workflow.requestId,priorRequest,
      pending:{accountId:a.id,turnId:workflow.requestId,question:"Which day?",planDigest:"c".repeat(64),
        expiresAt:new Date(Date.now()+V2_CLARIFICATION_TTL_MS).toISOString()},now:new Date()});
  }
  function publish(workflow,proposal){
    return persistV2ConversationClarification({accountId:a.id,sessionId:fenceSession,workflowId:workflow.id,details:proposal.details});
  }
  const older=await newExecuting(),newer=await newExecuting();
  assert.equal((await admission(older)).admitted,true);
  const oldProposal=proposed(older);
  assert.equal((await admission(newer)).admitted,true);
  assert.equal(await publish(older,oldProposal),false,"Older provider cannot recreate superseded pending event.");
  assert.equal(await db.assistantWorkflowEvent.count({where:{workflowId:older.id,code:V2_CLARIFICATION_PENDING}}),0);
  const newerProposal=proposed(newer);
  assert.equal(await publish(newer,newerProposal),true);
  await db.assistantWorkflow.update({where:{id:newer.id},data:{status:"COMPLETED"}});
  const next=await Promise.all(Array.from({length:6},newExecuting));
  const concurrent=await Promise.all(next.map(w=>admission(w,newerProposal.clarificationId)));
  assert.equal(concurrent.filter(result=>result.admitted).length,1);
  const winning=concurrent.find(result=>result.admitted);
  assert.equal(winning.boundClarification.priorRequest,priorRequest);
  assert.equal(await db.assistantWorkflowEvent.count({where:{workflow:{userId:a.id},code:"assistant_v2_conversation_latest",
    detailsJson:{path:["sessionId"],equals:fenceSession}}}),1);
  // Scope confirmation may replace a different consumed clarification on the
  // winning generation, but its full draft is transient and account-bound.
  const {createScopeConfirmation,parseScopeConfirmationChoice}=await jiti.import("../src/lib/assistant/v2ScopeConfirmation.ts");
  const {ASSISTANT_CAPABILITIES}=await jiti.import("../src/lib/assistant/tools.ts");
  const {validateWorkflowPlan}=await jiti.import("../src/lib/assistant/workflowPlan.ts");
  const checkedScope=validateWorkflowPlan({version:1,constraints:{maxSteps:8,validateAllBeforeExecution:true},steps:[
    {id:"create",capabilityId:"tasks.create",input:{title:"Graph revision",type:"WEEKLY",repeatDays:"2",
      plannedDate:"2027-01-05",plannedStartTime:"2027-01-05T18:00:00+05:30",plannedEndTime:"2027-01-05T18:30:00+05:30"},dependsOn:[]},
  ]},ASSISTANT_CAPABILITIES);
  assert.equal(checkedScope.valid,true,checkedScope.error);
  const ledger={requested:[{id:"create-op",capabilityId:"tasks.create",stepId:"create",evidenceSource:"current",priorEvidenceSource:"prior"}],prerequisites:[]};
  const scope=createScopeConfirmation(checkedScope.plan,ledger,"Tuesday",winning.boundClarification,"PLAN",{timeZone:"Asia/Kolkata",localDate:"2026-12-30"})?.metadata;
  assert.ok(scope,"A canonical bounded validated scope fixture must be constructible.");
  const scopeWorkflow=next[concurrent.indexOf(winning)];
  function scopeProposal(workflow,thread=fenceSession,overrides={}){
    return makePendingV2Clarification({accountId:a.id,sessionId:thread,priorTurnId:workflow.requestId,priorRequest:"Tuesday",
      pending:{accountId:a.id,turnId:workflow.requestId,question:scope.question,planDigest:"e".repeat(64),
        expiresAt:new Date(Date.now()+V2_CLARIFICATION_TTL_MS).toISOString(),scopeConfirmation:scope,...overrides},now:new Date()});
  }
  assert.equal(scopeProposal(scopeWorkflow,fenceSession,{question:scope.question+" extra"}),null,"Displayed question must exactly describe stored scope.");
  assert.equal(scopeProposal(scopeWorkflow,fenceSession,{categorical}),null,"Scope and categorical handles are mutually exclusive.");
  assert.equal(scopeProposal(scopeWorkflow,fenceSession,{scopeConfirmation:{...scope,digest:"0".repeat(64)}}),null);
  const scopePending=scopeProposal(scopeWorkflow);assert.ok(scopePending);
  assert.equal(await publish(scopeWorkflow,scopePending),true);
  await db.assistantWorkflow.update({where:{id:scopeWorkflow.id},data:{status:"COMPLETED"}});
  const scopeEvent=await db.assistantWorkflowEvent.findFirstOrThrow({where:{workflowId:scopeWorkflow.id,code:V2_CLARIFICATION_PENDING}});
  assert.equal(await claimV2Clarification(clarificationStore,{accountId:b.id,sessionId:fenceSession,
    clarificationId:scopePending.clarificationId,currentRequestId:randomUUID(),now:new Date()}),null);
  assert.equal(await claimV2Clarification(clarificationStore,{accountId:a.id,sessionId:randomUUID(),
    clarificationId:scopePending.clarificationId,currentRequestId:randomUUID(),now:new Date()}),null);
  assert.equal((await db.assistantWorkflowEvent.findUniqueOrThrow({where:{id:scopeEvent.id}})).code,V2_CLARIFICATION_PENDING);
  const scopeNext=await newExecuting(),scopeAdmitted=await admission(scopeNext,scopePending.clarificationId);
  assert.equal(scopeAdmitted.admitted,true);
  assert.deepEqual(scopeAdmitted.boundClarification.scopeConfirmation,scope);
  assert.equal(scopeAdmitted.boundClarification.priorRequest,"Tuesday");
  assert.equal(parseScopeConfirmationChoice(scopeAdmitted.boundClarification.scopeConfirmation,"CONFIRM SCOPE"),true);
  assert.equal(parseScopeConfirmationChoice(scopeAdmitted.boundClarification.scopeConfirmation,"CONFIRM SCOPE and more"),false);
  const scopeConsumed=await db.assistantWorkflowEvent.findUniqueOrThrow({where:{id:scopeEvent.id}});
  assert.equal(scopeConsumed.code,V2_CLARIFICATION_CONSUMED);
  for(const key of ["scopeConfirmation","categorical","priorRequest","question","draft"])assert.equal(Object.hasOwn(scopeConsumed.detailsJson,key),false);
  assert.equal((await admission(await newExecuting(),scopePending.clarificationId)).admitted,false,"Consumed scope cannot replay in a newer generation.");
  // Corrupt persistence fails closed; expiration redacts the entire malformed draft.
  const malformedSession=randomUUID(),malformedWorkflow=await newExecuting(),malformedPending=scopeProposal(malformedWorkflow,malformedSession);
  const malformedEvent=await db.assistantWorkflowEvent.create({data:{workflowId:malformedWorkflow.id,state:"EXECUTING",code:V2_CLARIFICATION_PENDING,
    detailsJson:{...malformedPending.details,scopeConfirmation:{...scope,digest:"0".repeat(64)}}}});
  await db.assistantWorkflow.update({where:{id:malformedWorkflow.id},data:{status:"COMPLETED"}});
  assert.equal(await claimV2Clarification(clarificationStore,{accountId:a.id,sessionId:malformedSession,
    clarificationId:malformedPending.clarificationId,currentRequestId:randomUUID(),now:new Date()}),null);
  await redactPendingClarifications(a.id,malformedSession,new Date(),true);
  const malformedRedacted=await db.assistantWorkflowEvent.findUniqueOrThrow({where:{id:malformedEvent.id}});
  assert.deepEqual(malformedRedacted.detailsJson,{version:1,redacted:true});
  assert.equal(await db.task.count({where:{userId:{in:[a.id,b.id]}}}),0);
  console.log("PASS: real PostgreSQL clarification token owner/session/expiry, atomic concurrent claim, replay rejection and bounded redaction; zero task writes.");
} finally {
  if(users.length)await db.user.deleteMany({where:{id:{in:users.map(user=>user.id)}}});
  await db.$disconnect();await pool.end();
}
