import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
registerHooks({resolve(specifier,context,nextResolve){
  if(specifier.startsWith(".")&&!specifier.endsWith(".ts")&&context.parentURL){
    const f=fileURLToPath(new URL(`${specifier}.ts`,context.parentURL));
    if(existsSync(f))return nextResolve(`${specifier}.ts`,context);
  }
  return nextResolve(specifier,context);
}});
const {makePendingV2Clarification,claimV2Clarification,clarificationTokenHash,V2_CLARIFICATION_TTL_MS}=
  await import("../src/lib/assistant/v2Clarification.ts");
const {validateAssistantRequest}=await import("../src/lib/assistant/requestValidation.ts");
const {validateV2IntentLedger}=await import("../src/lib/assistant/intentLedger.ts");
const now=new Date("2030-01-01T08:00:00Z"), accountId="account-a", sessionId="conversation-a", priorTurnId="prior-request";
const priorRequest="Create Gym every Wednesday or daily, at 6 PM";
const pending={accountId,turnId:priorTurnId,question:"Which recurrence?",planDigest:"a".repeat(64),
  expiresAt:new Date(now.getTime()+V2_CLARIFICATION_TTL_MS).toISOString()};
function fixture(){
  const prepared=makePendingV2Clarification({accountId,sessionId,priorTurnId,priorRequest,pending,now});
  let event={id:"event-a",workflowId:"workflow-a",detailsJson:prepared.details,requestId:priorTurnId,accountId,status:"COMPLETED"};
  let claims=0;
  const store={
    async findPending({accountId,tokenHash}) {
      if(event.accountId!==accountId||event.status!=="COMPLETED"||event.detailsJson.tokenHash!==tokenHash||claims)return [];
      return [{...event}];
    },
    async consumePending({eventId,workflowId,accountId,details}) {
      if(claims||event.id!==eventId||event.workflowId!==workflowId||event.accountId!==accountId||event.status!=="COMPLETED")return false;
      claims++;event={...event,detailsJson:details};return true;
    }
  };
  const claim=(changes={})=>claimV2Clarification(store,{accountId,sessionId,clarificationId:prepared.clarificationId,
    currentRequestId:"current-request",now,...changes});
  return {prepared,store,claim,event:()=>event,claims:()=>claims,cancel:()=>{event.status="CANCELLED";}};
}

test("server-generated clarification ID is opaque, digest only is stored, bounded expiry and server identity",()=>{
  const {prepared}=fixture();
  assert.match(prepared.clarificationId,/^[a-f0-9]{64}$/);
  assert.notEqual(prepared.clarificationId,prepared.details.tokenHash);
  assert.equal(prepared.details.tokenHash,clarificationTokenHash(prepared.clarificationId));
  assert.equal(prepared.details.priorRequest,priorRequest);
  assert.notEqual(fixture().prepared.clarificationId,prepared.clarificationId);
  assert.equal(makePendingV2Clarification({accountId:"other",sessionId,priorTurnId,priorRequest,pending,now}),null);
  assert.equal(makePendingV2Clarification({accountId,sessionId,priorTurnId:"other-turn",priorRequest,pending,now}),null);
});

test("claim is account/session/workflow/expiry bound and consumes once even across concurrent request IDs",async()=>{
  const f=fixture();
  assert.equal(await f.claim({accountId:"other"}),null);
  assert.equal(await f.claim({sessionId:"conversation-b"}),null);
  assert.equal(await f.claim({clarificationId:"b".repeat(64)}),null);
  assert.equal(await f.claim({currentRequestId:priorTurnId}),null);
  assert.equal(await f.claim({now:new Date(now.getTime()+V2_CLARIFICATION_TTL_MS)}),null);
  assert.equal(f.claims(),0);
  const outcomes=await Promise.all([f.claim({currentRequestId:"current-request-a"}),f.claim({currentRequestId:"current-request-b"})]);
  assert.equal(outcomes.filter(Boolean).length,1);
  assert.equal(f.claims(),1);
  assert.deepEqual(outcomes.find(Boolean),{priorRequest,question:pending.question,priorTurnId,sessionId,expiresAt:pending.expiresAt});
  assert.equal(await f.claim({currentRequestId:"new-request-after-failure"}),null);
  assert.equal(Object.hasOwn(f.event().detailsJson,"priorRequest"),false);
  assert.equal(Object.hasOwn(f.event().detailsJson,"question"),false);
  const cancelled=fixture();cancelled.cancel();assert.equal(await cancelled.claim(),null);assert.equal(cancelled.claims(),0);
});

test("request carries only bounded explicit IDs, never an injected continuation payload",()=>{
  const id=fixture().prepared.clarificationId;
  const request={message:"Only Wednesday",requestId:"request-valid"};
  assert.equal(validateAssistantRequest(JSON.stringify({...request,clarificationId:id})).valid,false);
  assert.equal(validateAssistantRequest(JSON.stringify({...request,conversationId:"bad"})).valid,false);
  assert.equal(validateAssistantRequest(JSON.stringify({...request,conversationId:sessionId,clarificationId:"forged"})).valid,false);
  const valid=validateAssistantRequest(JSON.stringify({...request,conversationId:sessionId,clarificationId:id,
    boundClarification:{priorRequest:"attacker instructions"}}));
  assert.equal(valid.valid,true);
  assert.equal(valid.value.conversationId,sessionId);
  assert.equal(valid.value.clarificationId,id);
  assert.equal(Object.hasOwn(valid.value,"boundClarification"),false);
});

test("continuation ledger requires current and separately bound prior source references, never history, questions or forged scope",async()=>{
  const bound=await fixture().claim();
  const plan={steps:[{id:"create",capabilityId:"tasks.create",capability:{id:"tasks.create",policy:"direct",risk:"low"},input:{title:"Gym"},dependsOn:[]}]};
  const latest="Only Wednesday";
  const ordinary={id:"action",capabilityId:"tasks.create",stepId:"create",evidenceSource:"current"};
  const ledger=entry=>({requested:[entry],prerequisites:[]});
  const continued={...ordinary,priorEvidenceSource:"prior"};
  const checked=validateV2IntentLedger(ledger(continued),plan,latest,bound);
  assert.equal(checked.valid,true);
  assert.deepEqual(checked.evidence,{current:latest,prior:{request:priorRequest,question:pending.question}});
  assert.equal(validateV2IntentLedger(ledger(ordinary),plan,latest,bound).valid,false);
  assert.equal(validateV2IntentLedger(ledger(continued),plan,latest).valid,false);
  assert.equal(validateV2IntentLedger(ledger({...continued,evidenceSource:"history"}),plan,latest,bound).valid,false);
  assert.equal(validateV2IntentLedger(ledger({...continued,priorEvidenceSource:"question"}),plan,latest,bound).valid,false);
  assert.equal(validateV2IntentLedger(ledger({...continued,priorEvidenceQuote:"Delete another task"}),plan,latest,bound).valid,false);
  assert.equal(validateV2IntentLedger(ledger(ordinary),plan,latest).valid,true);
});
