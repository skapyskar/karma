import test from "node:test";
import assert from "node:assert/strict";
import { reviewCategoricalArguments } from "../src/lib/assistant/semanticReview.ts";

const apiKey = "synthetic-only-key";
const originalRequest = "Change Gym to tier B, actually make it A.";
const check = {
  stepId: "candidate-edit-local-id",
  capabilityId: "tasks.update",
  field: "tier",
  allowedValues: ["S", "A", "B", "C"],
  proposedValue: "B",
  currentValues: ["A", "B"],
  priorValues: [],
  targetEvidence: "Gym",
};
function envelope(body, selections, p = .95) {
  return {model:"sarvam-prism",answers:Object.fromEntries(Object.entries(body.questions).map(([name, question]) => {
    const choice = selections[name], options=Object.keys(question.criteria);
    return [name,{type:"choice",choice,confidence:.99,probabilities:Object.fromEntries(options.map(option => [option, option===choice?p:(1-p)/(options.length-1)]))}];
  }))};
}

test("contrastive questions conceal the proposed enum, local step and trigger values; exact canonical option determines mismatch", async () => {
  let calls=0;
  const result=await reviewCategoricalArguments({apiKey,originalRequest,checks:[check],fetcher:async(url,init)=>{
    calls++;
    assert.equal(url,"https://api.sarvam.ai/v2/systemone");
    assert.equal(init.redirect,"error");
    const body=JSON.parse(init.body),state=JSON.parse(body.state);
    assert.deepEqual(state,{reviewPhase:"categorical-intent",source:{current:originalRequest},
      checks:{categorical_0:{capabilityId:"tasks.update",field:"tier",targetEvidence:"Gym"}}});
    assert.deepEqual(Object.keys(body.questions),["categorical_0"]);
    const q=body.questions.categorical_0;
    assert.deepEqual(Object.keys(q.criteria),["option_0","option_1","option_2","option_3","ambiguous","unspecified"]);
    assert.equal(q.criteria.option_0,'The intended registered value is "S".');
    assert.equal(q.criteria.option_1,'The intended registered value is "A".');
    assert.equal(q.criteria.option_2,'The intended registered value is "B".');
    assert.equal(q.criteria.option_3,'The intended registered value is "C".');
    assert.match(q.instructions,/latest explicit correction wins/);
    assert.match(q.instructions,/inside an entity title/);
    assert.match(q.instructions,/not proof of an entity or of this field's value/);
    assert.ok(!init.body.includes(check.stepId));
    assert.ok(!init.body.includes("proposedValue"));
    assert.ok(!init.body.includes("currentValues"));
    assert.ok(!init.body.includes("priorValues"));
    return Response.json(envelope(body,{categorical_0:"option_1"}));
  }});
  assert.equal(calls,1);
  assert.deepEqual(result,{ok:true,findings:[{stepId:check.stepId,field:"tier",expected:"A",disposition:"mismatch"}]});
});

test("a bound clarification uses ordered raw prior request/question and current answer; neither a proposed input nor old history becomes evidence", async () => {
  const boundClarification={priorRequest:"Move Gym to the schedule tier B",question:"Which tier should I use?"};
  const result=await reviewCategoricalArguments({apiKey,originalRequest:"Actually A",boundClarification,
    checks:[{...check,proposedValue:null}],fetcher:async(_url,init)=>{
      const body=JSON.parse(init.body),state=JSON.parse(body.state);
      assert.deepEqual(Object.keys(state.source),["prior","current"]);
      assert.deepEqual(state.source,{prior:{request:boundClarification.priorRequest,question:boundClarification.question},current:"Actually A"});
      assert.equal(state.checks.categorical_0.targetEvidence,"Gym");
      assert.match(body.questions.categorical_0.instructions,/short answer can resolve/);
      return Response.json(envelope(body,{categorical_0:"option_1"}));
    }});
  assert.deepEqual(result,{ok:true,findings:[{stepId:check.stepId,field:"tier",expected:"A",disposition:"mismatch"}]});
});

test("matching values, explicit absence and unresolved categories stay distinct; no proposed value is substituted", async () => {
  const controls=[
    ["option_2","B","match","B"],
    ["option_1",null,"mismatch","A"],
    ["unspecified",null,"match",undefined],
    ["unspecified","B","unspecified",undefined],
    ["ambiguous",null,"ambiguous",undefined],
    ["ambiguous","B","ambiguous",undefined],
  ];
  for(const [choice,proposedValue,disposition,expected] of controls){
    const result=await reviewCategoricalArguments({apiKey,originalRequest,checks:[{...check,proposedValue}],
      fetcher:async(_url,init)=>Response.json(envelope(JSON.parse(init.body),{categorical_0:choice},.8))});
    assert.deepEqual(result,{ok:true,findings:[{stepId:check.stepId,field:"tier",...(expected&&{expected}),disposition}]});
  }
});

test("low probability, malformed or unknown selected option cannot supply any correction finding", async () => {
  for(const mode of ["low","unknown","wrong-options","extra-answer","wrong-model"]) {
    let calls=0;
    const result=await reviewCategoricalArguments({apiKey,originalRequest,checks:[check],fetcher:async(_url,init)=>{
      calls++;
      const body=JSON.parse(init.body);
      const payload=envelope(body,{categorical_0:"option_1"},mode==="low"?.79999:.95);
      if(mode==="unknown")payload.answers.categorical_0.choice="invented";
      if(mode==="wrong-options")payload.answers.categorical_0.probabilities.extra=.01;
      if(mode==="extra-answer")payload.answers.fake=payload.answers.categorical_0;
      if(mode==="wrong-model")payload.model="other";
      return Response.json(payload);
    }});
    assert.equal(calls,1);
    assert.equal(result.ok,false);
    assert.equal(result.findings,undefined);
  }
});

test("all categorical findings are validated before exposing any; nested registered paths and multiple targets map by index", async () => {
  const second={...check,stepId:"second-local-id",capabilityId:"tasks.bulk.move",field:"requests.0.destination",
    allowedValues:["DAILY","BACKLOG","WEEKLY"],proposedValue:"BACKLOG",targetEvidence:"Yoga"};
  const text="For Gym set tier A not B, move Yoga to DAILY not BACKLOG.";
  for (const lowSecond of [false,true]) {
    let calls=0;
    const result=await reviewCategoricalArguments({apiKey,originalRequest:text,checks:[check,second],fetcher:async(_url,init)=>{
      calls++;
      const body=JSON.parse(init.body),state=JSON.parse(body.state);
      assert.deepEqual(Object.keys(state.checks),["categorical_0","categorical_1"]);
      assert.deepEqual(state.checks.categorical_1,{capabilityId:"tasks.bulk.move",field:"requests.0.destination",targetEvidence:"Yoga"});
      const payload=envelope(body,{categorical_0:"option_1",categorical_1:"option_0"});
      if(lowSecond)payload.answers.categorical_1.probabilities={option_0:.79,option_1:.06,option_2:.05,ambiguous:.05,unspecified:.05};
      return Response.json(payload);
    }});
    assert.equal(calls,1);
    if(lowSecond){assert.equal(result.ok,false);assert.equal(result.findings,undefined);}
    else assert.deepEqual(result,{ok:true,findings:[
      {stepId:check.stepId,field:"tier",expected:"A",disposition:"mismatch"},
      {stepId:second.stepId,field:second.field,expected:"DAILY",disposition:"mismatch"},
    ]});
  }
});

test("invalid descriptors, ungrounded contextual literals and empty check sets never contact Prism", async () => {
  let calls=0;
  const fetcher=async()=>{calls++;throw Error("must not call");};
  const base={apiKey,originalRequest,fetcher};
  const empty=await reviewCategoricalArguments({...base,checks:[]});
  assert.deepEqual(empty,{ok:true,findings:[]});
  const invalid=[
    [check,check],
    [{...check,targetEvidence:"Invented target"}],
    [{...check,field:"../tier"}],
    [{...check,proposedValue:"UNKNOWN"}],
    [{...check,allowedValues:["A","A"]}],
    [Object.assign({},check,{stepId:"private\nunsafe"})],
    Array(9).fill(check),
  ];
  for(const checks of invalid)assert.equal((await reviewCategoricalArguments({...base,checks})).ok,false);
  assert.equal(calls,0);
});

test("a single registered enum choice remains distinct from unspecified or ambiguous evidence", async () => {
  const descriptor={...check,allowedValues:["A"],proposedValue:null,currentValues:["A"],priorValues:[]};
  for(const [choice,expectedDisposition] of [["option_0","mismatch"],["unspecified","match"],["ambiguous","ambiguous"]]){
    const result=await reviewCategoricalArguments({apiKey,originalRequest,checks:[descriptor],
      fetcher:async(_url,init)=>{
        const body=JSON.parse(init.body);
        assert.deepEqual(Object.keys(body.questions.categorical_0.criteria),["option_0","ambiguous","unspecified"]);
        return Response.json(envelope(body,{categorical_0:choice}));
      }});
    assert.deepEqual(result,{ok:true,findings:[{stepId:check.stepId,field:check.field,
      ...(choice==="option_0"&&{expected:"A"}),disposition:expectedDisposition}]});
  }
});
