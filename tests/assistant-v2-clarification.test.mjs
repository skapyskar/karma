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
const {makePendingV2Clarification,claimV2Clarification,clarificationTokenHash,V2_CLARIFICATION_TTL_MS,
  createCategoricalClarification,compileCategoricalClarificationDecision,parseCategoricalClarificationChoice,validateCategoricalClarificationChoice}=
  await import("../src/lib/assistant/v2Clarification.ts");
const {validateAssistantRequest}=await import("../src/lib/assistant/requestValidation.ts");
const {validateV2IntentLedger}=await import("../src/lib/assistant/intentLedger.ts");
const {SCOPE_CONFIRMATION_QUESTION_MAX_LENGTH}=await import("../src/lib/assistant/chatLimits.ts");
const {createScopeConfirmation,compileScopeConfirmationDecision}=await import("../src/lib/assistant/v2ScopeConfirmation.ts");
const {ASSISTANT_CAPABILITY_METADATA,deriveCapabilityPreconditions}=await import("../src/lib/assistant/capabilityRegistry.ts");
const now=new Date("2030-01-01T08:00:00Z"), accountId="account-a", sessionId="conversation-a", priorTurnId="prior-request";
const priorRequest="Create Gym every Wednesday or daily, at 6 PM";
const pending={accountId,turnId:priorTurnId,question:"Which recurrence?",planDigest:"a".repeat(64),
  expiresAt:new Date(now.getTime()+V2_CLARIFICATION_TTL_MS).toISOString()};
function fixture(override={}){
  const prepared=makePendingV2Clarification({accountId,sessionId,priorTurnId,priorRequest,pending:{...pending,...override},now});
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

const enumSchema={type:"string",enum:["S","A","B","C"]};
const testCapability=(id,properties)=>({id,policy:"preview",risk:"significant",tool:{name:id,parameters:{type:"object",properties}}});
const lookup={...testCapability("tasks.search",{query:{type:"string"}}),policy:"read",risk:"read"};
const change=testCapability("tasks.update",{taskId:{type:"string"},tier:enumSchema,notes:{type:"string"}});
const makeGraph=(tier="B",query="Gym",suffix="")=>({version:1,constraints:{maxSteps:8,validateAllBeforeExecution:true},steps:[
  {id:"find"+suffix,capabilityId:lookup.id,capability:lookup,input:{query},dependsOn:[]},
  {id:"change"+suffix,capabilityId:change.id,capability:change,input:{taskId:{$result:{stepId:"find"+suffix,path:"tasks.0.id"}},tier},dependsOn:["find"+suffix]},
]});
const categoricalCheck={stepId:"change",capabilityId:change.id,field:"tier",allowedValues:enumSchema.enum,
  proposedValue:"B",currentValues:["S","B"],priorValues:[],targetEvidence:"Gym"};
function categoricalMeta(graph,check,ledger){
  const requestedStep=graph.steps.find(step=>step.id===check.stepId);
  const source=graph.steps.find(step=>step.id==="find");
  return createCategoricalClarification(graph,check,ledger??{
    requested:[{id:"req",capabilityId:requestedStep.capabilityId,stepId:requestedStep.id,evidenceSource:"current"}],
    prerequisites:source?[{stepId:source.id,forRequestedId:"req"}]:[],
  },"Change Gym to B then S.");
}


test("categorical option binds exact operation, target, other arguments and graph, independent of step symbol names",()=>{
  const graph=makeGraph();
  const meta=categoricalMeta(graph,categoricalCheck);
  assert.ok(meta);
  assert.deepEqual(meta.options,["S","B"]);
  assert.equal(parseCategoricalClarificationChoice(meta," S "),"S");
  for(const bad of ["s","tier S","S.","S or B","S then delete","A","1",""]) assert.equal(parseCategoricalClarificationChoice(meta,bad),null);
  assert.equal(validateCategoricalClarificationChoice(meta,"S",makeGraph("S","Gym","-renamed")),true);
  assert.equal(validateCategoricalClarificationChoice(meta,"B",makeGraph("B")),true);
  assert.equal(validateCategoricalClarificationChoice(meta,"S",makeGraph("B")),false);
  assert.equal(validateCategoricalClarificationChoice(meta,"S",makeGraph("S","Other task")),false);
  const extra=makeGraph("S");extra.steps[1].input.notes="new effect";
  assert.equal(validateCategoricalClarificationChoice(meta,"S",extra),false);
  const omitted=makeGraph("S");delete omitted.steps[1].input.tier;
  assert.equal(validateCategoricalClarificationChoice(meta,"S",omitted),false);
  const substituted=makeGraph("S");substituted.steps[1].input.taskId={$result:{stepId:"find",path:"tasks.1.id"}};
  assert.equal(validateCategoricalClarificationChoice(meta,"S",substituted),false);
  const extraStep=makeGraph("S");extraStep.steps.push({...extraStep.steps[1],id:"third"});
  assert.equal(validateCategoricalClarificationChoice(meta,"S",extraStep),false);
  assert.equal(categoricalMeta(graph,{...categoricalCheck,currentValues:["S"]}),null);
  assert.equal(categoricalMeta(graph,{...categoricalCheck,currentValues:["S","unknown"]}),null);
  assert.equal(categoricalMeta(graph,{...categoricalCheck,field:"__proto__.tier"}),null);
});

test("omitted field and nested array member accept only exact bound option, no collateral array change",()=>{
  const omitted=makeGraph();delete omitted.steps[1].input.tier;
  const meta=categoricalMeta(omitted,{...categoricalCheck,proposedValue:null});
  assert.equal(validateCategoricalClarificationChoice(meta,"S",makeGraph("S")),true);
  const capability=testCapability("test.nested",{items:{type:"array",items:{type:"object",properties:{name:{type:"string"},tier:enumSchema}}}});
  const nested={version:1,constraints:{maxSteps:8,validateAllBeforeExecution:true},steps:[{
    id:"change",capabilityId:capability.id,capability,input:{items:[{name:"Gym",tier:"B"},{name:"Yoga",tier:"A"}]},dependsOn:[],
  }]};
  const nestedMeta=categoricalMeta(nested,{...categoricalCheck,capabilityId:capability.id,field:"items.0.tier"});
  assert.ok(nestedMeta);
  const revised=structuredClone(nested);revised.steps[0].input.items[0].tier="S";
  assert.equal(validateCategoricalClarificationChoice(nestedMeta,"S",revised),true);
  revised.steps[0].input.items[1].tier="S";
  assert.equal(validateCategoricalClarificationChoice(nestedMeta,"S",revised),false);
});

test("typed categorical metadata persists only server-side, claims once and is discarded on consumption",async()=>{
  const meta=categoricalMeta(makeGraph(),categoricalCheck);
  const f=fixture({categorical:meta});
  assert.deepEqual(f.prepared.details.categorical,meta);
  assert.notEqual(f.prepared.details.categorical.options,meta.options);
  assert.equal(await f.claim({accountId:"other"}),null);
  assert.equal(await f.claim({sessionId:"conversation-b"}),null);
  const claimed=await f.claim();
  assert.deepEqual(claimed.categorical,meta);
  assert.equal(validateCategoricalClarificationChoice(claimed.categorical,"S",makeGraph("S")),true);
  assert.equal(Object.hasOwn(f.event().detailsJson,"categorical"),false);
  assert.equal(await f.claim({currentRequestId:"third-request"}),null);
  assert.equal(makePendingV2Clarification({accountId,sessionId,priorTurnId,priorRequest,
    pending:{...pending,categorical:{...meta,options:["S","S"]}},now}),null);
  assert.equal(makePendingV2Clarification({accountId,sessionId,priorTurnId,priorRequest,
    pending:{...pending,categorical:{...meta,graphFingerprint:"forged"}},now}),null);
});

test("compiled categorical draft fills only the exact chosen field and regenerates two authenticated source references",()=>{
  const graph=makeGraph();
  graph.objective="Set B";graph.userConstraints=["Wrong model prose"];
  const meta=categoricalMeta(graph,categoricalCheck);
  assert.ok(meta);
  assert.equal(meta.kind,"categorical-option-v2");
  assert.equal(Object.hasOwn(meta.draft.plan,"objective"),false);
  assert.equal(Object.hasOwn(meta.draft.plan,"userConstraints"),false);
  assert.equal(Object.hasOwn(meta.draft.plan.steps[1],"capability"),false);
  assert.equal(Object.hasOwn(meta.draft.plan.steps[1].input,"tier"),false);
  const compiled=compileCategoricalClarificationDecision(meta,"S");
  assert.ok(compiled);assert.equal(compiled.action,"PLAN");assert.equal(compiled.message,"");
  assert.deepEqual(compiled.plan.steps.map(step=>[step.id,step.input]),[
    ["s0",{query:"Gym"}],["s1",{taskId:{$result:{stepId:"s0",path:"tasks.0.id"}},tier:"S"}],
  ]);
  assert.deepEqual(compiled.intentLedger,{requested:[{id:"r0",capabilityId:"tasks.update",stepId:"s1",evidenceSource:"current",priorEvidenceSource:"prior"}],
    prerequisites:[{stepId:"s0",forRequestedId:"r0"}]});
  const registered={...compiled.plan,steps:compiled.plan.steps.map(step=>({...step,capability:step.capabilityId===lookup.id?lookup:change}))};
  assert.equal(validateCategoricalClarificationChoice(meta,"S",registered),true);
  assert.equal(validateV2IntentLedger(compiled.intentLedger,registered,"S",{priorRequest:"Change Gym to B then S.",question:"Choose B or S",
    priorTurnId,sessionId,expiresAt:"2099-01-01T00:00:00Z"}).valid,true);
  compiled.plan.steps[0].input.query="Changed";
  assert.equal(meta.draft.plan.steps[0].input.query,"Gym");
  assert.equal(compileCategoricalClarificationDecision(meta,"S then delete"),null);
  assert.equal(compileCategoricalClarificationDecision({...meta,kind:"categorical-option-v1"},"S"),null);
});

test("draft tamper, graph mutation, omitted ledger coverage and size/credential limits fail closed",()=>{
  const graph=makeGraph();const meta=categoricalMeta(graph,categoricalCheck);
  for(const change of [
    m=>{m.draft.plan.steps[0].input.query="Other task";},
    m=>{m.draft.plan.steps[1].input.tier="B";},
    m=>{m.draft.plan.steps[1].input.limit=1;},
    m=>{m.draft.ledger.prerequisites=[];},
    m=>{m.options=["B","C"];},
    m=>{m.draft.plan.steps[1].capability={id:"fake"};},
    m=>{m.draftDigest="f".repeat(64);},
  ]){
    const corrupt=structuredClone(meta);change(corrupt);
    assert.equal(compileCategoricalClarificationDecision(corrupt,"S"),null);
    assert.equal(makePendingV2Clarification({accountId,sessionId,priorTurnId,priorRequest,pending:{...pending,categorical:corrupt},now}),null);
  }
  assert.equal(categoricalMeta(graph,categoricalCheck,{requested:[{id:"req",capabilityId:change.id,stepId:"change",evidenceSource:"current"}],prerequisites:[]}),null);
  const giant=makeGraph();giant.steps[1].input.notes="x".repeat(17000);
  assert.equal(categoricalMeta(giant,categoricalCheck),null);
  const secret=makeGraph();secret.steps[1].input.apiKey="not a real secret";
  assert.equal(categoricalMeta(secret,categoricalCheck),null);
});


function longScope(description) {
  const registered=ASSISTANT_CAPABILITY_METADATA.create_task;
  const capability={...registered,tool:{name:"create_task",description:"Create task",parameters:{type:"object",
    properties:Object.fromEntries([...Object.keys(registered.scopeConfirmationDefaults),"title"].map(field=>[field,{type:"string"}]))}},
    preconditions:deriveCapabilityPreconditions(registered),outputSchemaStatus:"declared",outputSchema:{type:"object"},recovery:"none"};
  const graph={version:1,constraints:{maxSteps:8,validateAllBeforeExecution:true},steps:[
    {id:"create",capabilityId:capability.id,capability,input:{title:"Detailed study plan",description},dependsOn:[]},
  ]};
  const coverage={requested:[{id:"r",capabilityId:capability.id,stepId:"create",evidenceSource:"current"}],prerequisites:[]};
  const created=createScopeConfirmation(graph,coverage,"Create a detailed study plan with notes.",undefined,"PLAN",{timeZone:"Asia/Kolkata",localDate:"2030-01-01"});
  return {created,capability};
}

test("only app-authored scope confirmations may exceed the legacy 1000-character question cap",async()=>{
  const longQuestion="Which option? ".repeat(100);
  assert.ok(longQuestion.length>1000);
  const generic=question=>makePendingV2Clarification({accountId,sessionId,priorTurnId,priorRequest,pending:{...pending,question},now});
  assert.ok(generic("q".repeat(1000)));
  assert.equal(generic(longQuestion),null);
  const typed=categoricalMeta(makeGraph(),categoricalCheck);assert.ok(typed);
  assert.equal(makePendingV2Clarification({accountId,sessionId,priorTurnId,priorRequest,pending:{...pending,question:longQuestion,categorical:typed},now}),null);
  const {created,capability}=longScope("Review each course module and practice questions. ".repeat(25));
  assert.ok(created);assert.ok(created.question.length>1000 && created.question.length<=SCOPE_CONFIRMATION_QUESTION_MAX_LENGTH);
  const f=fixture({scopeConfirmation:created.metadata,question:created.question});
  // Canonical text survives issuance, JSONB serialization semantics and claim,
  // then the event contains neither the question nor full draft.
  assert.equal(f.prepared.details.question,created.question);
  assert.deepEqual(f.prepared.details.scopeConfirmation,created.metadata);
  const bound=await f.claim();assert.equal(bound.question,created.question);
  assert.deepEqual(bound.scopeConfirmation,created.metadata);
  assert.equal(Object.hasOwn(f.event().detailsJson,"scopeConfirmation"),false);
  assert.equal(Object.hasOwn(f.event().detailsJson,"question"),false);
  const compiled=compileScopeConfirmationDecision(bound.scopeConfirmation,"CONFIRM SCOPE");
  const registered={...compiled.plan,steps:compiled.plan.steps.map(step=>({...step,capability}))};
  const checked=validateV2IntentLedger(compiled.intentLedger,registered,"CONFIRM SCOPE",bound);
  assert.equal(checked.valid,true);assert.equal(checked.evidence.prior.question,created.question);
  assert.equal(validateV2IntentLedger(compiled.intentLedger,registered,"CONFIRM SCOPE",{...bound,scopeConfirmation:undefined}).valid,false);
  assert.equal(validateV2IntentLedger(compiled.intentLedger,registered,"CONFIRM SCOPE",{...bound,scopeConfirmation:{...bound.scopeConfirmation,question:created.question+"x"}}).valid,false);
});

test("app scope question has a strict shared 2400-character bound; never truncate excess",()=>{
  assert.equal(SCOPE_CONFIRMATION_QUESTION_MAX_LENGTH,2400);
  const baseline=longScope("note").created;assert.ok(baseline);
  const remaining=SCOPE_CONFIRMATION_QUESTION_MAX_LENGTH-baseline.question.length;
  const fill=" note".repeat(Math.floor(remaining/5))+"n".repeat(remaining%5);
  const phrase="note"+fill;
  assert.ok(phrase.length<=2000);
  const atLimit=longScope(phrase).created;assert.ok(atLimit);
  assert.equal(atLimit.question.length,SCOPE_CONFIRMATION_QUESTION_MAX_LENGTH);
  assert.ok(atLimit.question.includes(phrase));
  assert.ok(atLimit.question.endsWith("Reply exactly CONFIRM SCOPE, or restate your request."));
  assert.equal(longScope(phrase+"x").created,null);
  const invalid={...atLimit.metadata,question:atLimit.question+"x"};
  assert.equal(makePendingV2Clarification({accountId,sessionId,priorTurnId,priorRequest,pending:{...pending,question:invalid.question,scopeConfirmation:invalid},now}),null);
});
