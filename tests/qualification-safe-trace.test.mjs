import test from "node:test";
import assert from "node:assert/strict";
import {summarizePlannerWire,summarizeReviewWire,summarizeRoute,fieldParity,correctionCategory} from "../scripts/qualification-safe-trace.mjs";

const secret="DO_NOT_EMIT_SECRET_TITLE_34679";
const actual="Create the private task "+secret;
test("planner trace exposes only fixed schema shape, counts and match booleans",()=>{
  const decision={action:"PLAN",message:secret,plan:{version:1,objective:secret,userConstraints:[secret],constraints:{maxSteps:8,validateAllBeforeExecution:true},steps:[
    {id:secret,capabilityId:"tasks.create",input:{title:secret,tier:"B",[secret]:secret},dependsOn:[]},
    {id:"later",capabilityId:secret,input:{taskId:{$result:{stepId:secret,path:secret}}},dependsOn:[secret]},
  ]},intentLedger:{requested:[{id:secret,capabilityId:"tasks.create",evidenceSource:"current",stepId:secret},{id:"second",capabilityId:secret,evidenceSource:secret,stepId:"later"}],prerequisites:[]},[secret]:secret};
  const response={model:"glm5.3-flash",choices:[{finish_reason:"stop",message:{content:JSON.stringify(decision)}}],usage:{prompt_tokens:12,completion_tokens:27,completion_tokens_details:{reasoning_tokens:3}}};
  const trace=summarizePlannerWire(response,{model:"glm5.3-flash"},{currentRequest:actual,allowedCapabilities:["tasks.create"]});
  assert.equal(trace.action,"PLAN");assert.equal(trace.exactTopKeys,false);assert.equal(trace.topUnknownFields,1);
  assert.equal(trace.planShape.steps[0].input.unknownFields,1);
  assert.equal(trace.planShape.steps[1].capabilityId,"other");assert.equal(trace.planShape.steps[1].input.fields[0].reference,"other");
  assert.equal(trace.ledgerShape.currentSourceMatchCount,1);assert.equal(trace.reasoningTokens,3);
  assert.doesNotMatch(JSON.stringify(trace),new RegExp(secret));
});
test("correction category uses fixed feedback only and no raw text",()=>{
  const body={messages:[{role:"system",content:"Static planner prompt.\n\nThe prior V2 decision was rejected before any action ran. <planner_validation_error_untrusted>Each requested operation needs a valid source. "+secret+"</planner_validation_error_untrusted>"}]};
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

test("read review scope is separate from mutation review and reports no extra labels",()=>{
  const choices={requested_scoped_read:"ok",omitted_requested_read:"omitted",unrequested_or_overbroad_read:"too broad",target_or_filter_mismatch:"wrong target",ambiguous_scope_or_unverified:"unclear"};
  const request={state:JSON.stringify({reviewPhase:"read-plan"}),questions:{read_scope:{criteria:choices}}};
  const answer=choice=>({model:"sarvam-prism",answers:{read_scope:{type:"choice",choice,confidence:1,probabilities:Object.fromEntries(Object.keys(choices).map(label=>[label,label===choice?1:0]))}}});
  assert.equal(summarizeReviewWire(answer("requested_scoped_read"),request).gatePassed,true);
  const reject=summarizeReviewWire(answer("unrequested_or_overbroad_read"),request);
  assert.equal(reject.reviewPhase,"read-plan");assert.equal(reject.gatePassed,false);
});

test("focused review reports only corroboration labels and fixed review kind",()=>{
  const request={state:JSON.stringify({reviewPhase:"targeted-corroboration",reviewKind:"mutation-plan",private:secret}),questions:{arguments:{criteria:{corroborated:"yes",not_corroborated:"no"}}}};
  const result=choice=>({model:"sarvam-prism",answers:{arguments:{type:"choice",choice,confidence:1,probabilities:{corroborated:choice==="corroborated"?1:0,not_corroborated:choice==="corroborated"?0:1}}}});
  const pass=summarizeReviewWire(result("corroborated"),request);
  assert.equal(pass.reviewPhase,"targeted-corroboration");assert.equal(pass.reviewKind,"mutation-plan");assert.equal(pass.gatePassed,true);
  assert.equal(summarizeReviewWire(result("not_corroborated"),request).gatePassed,false);
  assert.doesNotMatch(JSON.stringify(pass),new RegExp(secret));
});

test("categorical trace emits only generic option index and no source or target",()=>{
  const request={state:JSON.stringify({reviewPhase:"categorical-intent",source:{current:secret},checks:{categorical_0:{field:"tier",targetEvidence:secret}}}),questions:{categorical_0:{criteria:{option_0:secret,option_1:"known",ambiguous:"unclear",unspecified:"none"}}}};
  const response=choice=>({model:"sarvam-prism",answers:{categorical_0:{type:"choice",choice,confidence:1,probabilities:Object.fromEntries(Object.keys(request.questions.categorical_0.criteria).map(key=>[key,key===choice?1:0]))}}});
  const trace=summarizeReviewWire(response("option_1"),request);
  assert.equal(trace.reviewPhase,"categorical-intent");assert.equal(trace.gatePassed,true);assert.equal(trace.dimensions[0].choice,"option_1");assert.equal(trace.comparisonPerformedByApp,true);assert.doesNotMatch(JSON.stringify(trace),new RegExp(secret));
  assert.equal(summarizeReviewWire(response("ambiguous"),request).gatePassed,false);
});

test("route trace exposes only recognized local compiler provenance",()=>{
  assert.equal(summarizeRoute({plannerProvenance:"bound-categorical-compiler"},200,"route",2).plannerProvenance,"bound-categorical-compiler");
  const trace=summarizeRoute({plannerProvenance:secret},200,"route",2);
  assert.equal(trace.plannerProvenance,"other");
  assert.doesNotMatch(JSON.stringify(trace),new RegExp(secret));
});

test("scope confirmation provenance and kind are fixed allowlisted route labels",()=>{
  const trace=summarizeRoute({plannerProvenance:"bound-scope-compiler",clarificationKind:"scope-confirmation",clarificationId:secret},200,"route",3);
  assert.equal(trace.plannerProvenance,"bound-scope-compiler");
  assert.equal(trace.clarificationKind,"scope-confirmation");
  assert.equal(trace.clarificationIssued,true);
  assert.doesNotMatch(JSON.stringify(trace),new RegExp(secret));
  assert.equal(summarizeRoute({clarificationKind:secret},200,"route",1).clarificationKind,"other");
});
