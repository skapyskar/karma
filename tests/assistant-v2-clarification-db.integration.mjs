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
  assert.equal(await db.task.count({where:{userId:{in:[a.id,b.id]}}}),0);
  console.log("PASS: real PostgreSQL clarification token owner/session/expiry, atomic concurrent claim, replay rejection and bounded redaction; zero task writes.");
} finally {
  if(users.length)await db.user.deleteMany({where:{id:{in:users.map(user=>user.id)}}});
  await db.$disconnect();await pool.end();
}
