import test from "node:test";
import assert from "node:assert/strict";
import {summarizePlannerWire,summarizeReviewWire,summarizeRoute,fieldParity,correctionCategory} from "../scripts/qualification-safe-trace.mjs";

const secret="DO_NOT_EMIT_SECRET_TITLE_34679";
const actual="Create the private task "+secret;
test("planner trace exposes only fixed schema shape, counts and match booleans",()=>{
  const decision={action:"PLAN",message:secret,plan:{version:1,objective:secret,userConstraints:[secret],constraints:{maxSteps:8,validateAllBeforeExecution:true},steps:[
    {id:secret,capabilityId:"tasks.create",input:{title:secret,tier:"B",[secret]:secret},dependsOn:[]},
    {id:"later",capabilityId:secret,input:{taskId:{$result:{stepId:secret,path:secret}}},dependsOn:[secret]},
  ]},intentLedger:{requested:[{id:secret,capabilityId:"tasks.create",evidenceQuote:actual,stepId:secret},{id:"second",capabilityId:secret,evidenceQuote:secret+"invalid",stepId:"later"}],prerequisites:[]},[secret]:secret};
  const response={model:"glm5.3-flash",choices:[{finish_reason:"stop",message:{content:JSON.stringify(decision)}}],usage:{prompt_tokens:12,completion_tokens:27,completion_tokens_details:{reasoning_tokens:3}}};
  const trace=summarizePlannerWire(response,{model:"glm5.3-flash"},{currentRequest:actual,allowedCapabilities:["tasks.create"]});
  assert.equal(trace.action,"PLAN");assert.equal(trace.exactTopKeys,false);assert.equal(trace.topUnknownFields,1);
  assert.equal(trace.planShape.steps[0].input.unknownFields,1);
  assert.equal(trace.planShape.steps[1].capabilityId,"other");assert.equal(trace.planShape.steps[1].input.fields[0].reference,"other");
  assert.equal(trace.ledgerShape.currentQuoteMatchCount,1);assert.equal(trace.reasoningTokens,3);
  assert.doesNotMatch(JSON.stringify(trace),new RegExp(secret));
});
test("correction category uses fixed feedback only and no raw text",()=>{
  const body={messages:[{role:"user",content:"The prior V2 decision was rejected before any action ran. <planner_validation_error_untrusted>Each requested operation needs a literal quote. "+secret+"</planner_validation_error_untrusted>"}]};
  assert.equal(correctionCategory(body),"intent-ledger");
  assert.equal(correctionCategory({messages:[{role:"user",content:secret}]}),null);
  assert.doesNotMatch(JSON.stringify(summarizePlannerWire({choices:[]},body)),new RegExp(secret));
});
test("review trace reports only known labels and validated probability gate",()=>{
  const request={state:JSON.stringify({reviewPhase:"post-read",private:secret}),questions:{reply_grounding:{criteria:{acceptable:"ok",fabricated_state_or_effect:"bad"}}}};
  const ok=summarizeReviewWire({model:"sarvam-prism",answers:{reply_grounding:{type:"choice",choice:"acceptable",confidence:.9,probabilities:{acceptable:.9,fabricated_state_or_effect:.1}}}},request);
  assert.equal(ok.reviewPhase,"post-read");assert.equal(ok.gatePassed,true);
  const bad=summarizeReviewWire({model:"sarvam-prism",answers:{reply_grounding:{type:"choice",choice:secret,confidence:.9,probabilities:{[secret]:1}}}},request);
  assert.equal(bad.gatePassed,false);assert.equal(bad.stage,"invalid-answer");assert.doesNotMatch(JSON.stringify(bad),new RegExp(secret));
});
test("route and field parity summaries redact arbitrary issue, ID and values",()=>{
  const trace=summarizeRoute({issue:secret,plannerStage:"ledger",workflowStatus:"FAILED",clarificationId:secret,toolResults:[{tool:secret,ok:false,result:{title:secret},logId:secret}]},200,"route",2);
  assert.equal(trace.issue,"other");assert.equal(trace.plannerStage,"ledger");assert.equal(trace.turn,2);assert.equal(trace.tools[0].tool,"other");assert.equal(trace.tools[0].receipt,true);
  const parity=fieldParity({title:secret,tier:"C",[secret]:"private"},{title:secret,tier:"A",plannedDate:"2032-03-10"});
  assert.deepEqual(parity.fields.map(x=>[x.field,x.match]),[["plannedDate",false],["tier",false],["title",true]]);
  assert.equal(parity.unexpectedFieldCount,1);assert.doesNotMatch(JSON.stringify({trace,parity}),new RegExp(secret));
});
