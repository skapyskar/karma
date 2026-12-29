import test from 'node:test';
import assert from 'node:assert/strict';
import {createJiti} from './prisma-jiti.mjs';
const jiti=createJiti(import.meta.url);
const {createScopeConfirmation:create,validScopeConfirmation:valid,parseScopeConfirmationChoice:parse,
  compileScopeConfirmationDecision:compile,validateScopeConfirmationChoice:validate}=
  await jiti.import('../src/lib/assistant/v2ScopeConfirmation.ts');
const {ASSISTANT_CAPABILITY_METADATA,deriveCapabilityPreconditions}=await jiti.import('../src/lib/assistant/capabilityRegistry.ts');
const anchor={timeZone:'Asia/Kolkata',localDate:'2030-01-01'};
function capability(name){
  const registered=ASSISTANT_CAPABILITY_METADATA[name];
  const fields=[...Object.keys(registered.scopeConfirmationDefaults??{}),...(name==='create_task'?['title']:name==='update_task'?['taskId']:[])];
  return {...registered,tool:{name,description:name,parameters:{type:'object',properties:Object.fromEntries(fields.map(field=>[field,{type:'string'}]))}},
    preconditions:deriveCapabilityPreconditions(registered),outputSchemaStatus:'declared',outputSchema:{type:'object'},recovery:'none'};
}
const search=capability('search_tasks'),update=capability('update_task'),createTask=capability('create_task');
const step=(id,cap,input,dependsOn=[],when)=>({id,capabilityId:cap.id,capability:cap,input,dependsOn,...(when&&{when})});
const plan=(...steps)=>({version:1,objective:'Model-authored text not trusted',userConstraints:['Not authority'],constraints:{maxSteps:8,validateAllBeforeExecution:true},steps});
const requested=(stepId,capabilityId,id='r')=>({id,stepId,capabilityId,evidenceSource:'current'});
const ledger=(entries,prerequisites=[])=>({requested:entries,prerequisites});
const editGraph=(query='Morning Resistance Training',tier='A')=>plan(
  step('find',search,{query,list:'all',status:'all'}),step('change',update,{taskId:{$result:{stepId:'find',path:'tasks.0.id'}},tier},['find']));
const editLedger=ledger([requested('change',update.id)],[{stepId:'find',forRequestedId:'r'}]);
const make=(graph=editGraph(),coverage=editLedger,loc=anchor,action='PLAN',bound)=>create(graph,coverage,'Change task tier A.',bound,action,loc);
function hydrate(decision,original){return {...decision.plan,steps:decision.plan.steps.map((s,i)=>({...s,capability:original.steps[i].capability}))};}

test('full exact scoped search and update displays every field, defaults, reference and approval, canonical compiler only',()=>{
  const graph=editGraph();
  const result=make(graph);assert.ok(result);assert.ok(result.question.length<=1000);
  for(const text of ['Morning Resistance Training','list: "all"','status: "all"','tier: "A"','result from step 1, field tasks.0.id','after steps: 1','condition: none','category, tier = no filter','limit = 10','offset = 0','sortBy = priority','all other omitted fields = unchanged','BACKLOG','separate approval','2030-01-01','Asia/Kolkata','CONFIRM SCOPE'])assert.ok(result.question.includes(text),text);
  assert.equal(result.metadata.kind,'scope-confirmation-v1');
  assert.equal(Object.hasOwn(result.metadata.draft.plan,'objective'),false);
  assert.equal(Object.hasOwn(result.metadata.draft.plan,'userConstraints'),false);
  assert.equal(Object.hasOwn(result.metadata.draft.plan.steps[0],'capability'),false);
  for(const x of ['YES','confirm scope','CONFIRM SCOPE.','CONFIRM SCOPE and delete',''])assert.equal(parse(result.metadata,x),false);
  assert.equal(parse(result.metadata,' CONFIRM SCOPE '),true);
  const compiled=compile(result.metadata,'CONFIRM SCOPE');
  assert.equal(compiled.action,'PLAN');assert.equal(compiled.message,'');
  assert.deepEqual(compiled.plan.steps[1].input,{taskId:{$result:{stepId:'s0',path:'tasks.0.id'}},tier:'A'});
  assert.deepEqual(compiled.intentLedger,{requested:[{id:'r0',capabilityId:update.id,stepId:'s1',evidenceSource:'current',priorEvidenceSource:'prior'}],prerequisites:[{stepId:'s0',forRequestedId:'r0'}]});
  assert.equal(validate(result.metadata,'CONFIRM SCOPE',hydrate(compiled,graph),anchor),true);
  compiled.plan.steps[0].input.query='Altered';assert.equal(result.metadata.draft.plan.steps[0].input.query,'Morning Resistance Training');
  assert.equal(validate(result.metadata,'CONFIRM SCOPE',hydrate(compiled,graph),anchor),false);
});

test('weekly explicit inputs and omitted creation defaults remain fully displayed without filling args',()=>{
  const graph=plan(step('new',createTask,{title:'Weekly Gym',type:'WEEKLY',repeatDays:'3',plannedDate:'2030-01-02',plannedStartTime:'2030-01-02T18:00:00+05:30',plannedEndTime:'2030-01-02T19:00:00+05:30'}));
  const result=make(graph,ledger([requested('new',createTask.id)]));
  assert.ok(result);for(const text of ['repeatDays: "3" (Wednesday)','plannedDate: "2030-01-02"','2030-01-02T18:00:00+05:30','tier = C','category = LIFE','frequency = 1','onlyIfAbsent = false','reversible direct change'])assert.ok(result.question.includes(text),text);
  const compiled=compile(result.metadata,'CONFIRM SCOPE');
  assert.deepEqual(compiled.plan.steps[0].input,graph.steps[0].input);
  const daily=plan(step('new',createTask,{title:'Read'}));
  const defaults=make(daily,ledger([requested('new',createTask.id)]));
  assert.ok(defaults);assert.ok(defaults.question.includes('type = DAILY'));assert.ok(defaults.question.includes('displayed local date if DAILY'));
});

test('scope anchor must remain exact and valid; SQL JSONB key order cannot change question',()=>{
  const graph=editGraph(),result=make(graph);assert.ok(result);
  function reorder(value){
    if(Array.isArray(value))return value.map(reorder);
    return value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort((a,b)=>b.length-a.length||b.localeCompare(a)).map(k=>[k,reorder(value[k])])):value;
  }
  const roundtrip=reorder(JSON.parse(JSON.stringify(result.metadata)));
  assert.equal(valid(roundtrip),true);assert.equal(roundtrip.question,result.question);
  assert.equal(validate(roundtrip,'CONFIRM SCOPE',graph,anchor),true);
  assert.equal(validate(roundtrip,'CONFIRM SCOPE',graph,{...anchor,localDate:'2030-01-02'}),false);
  assert.equal(validate(roundtrip,'CONFIRM SCOPE',graph,{...anchor,timeZone:'UTC'}),false);
  assert.equal(validate(roundtrip,'CONFIRM SCOPE',graph),false);
  for(const bad of [{timeZone:'not-a-zone',localDate:anchor.localDate},{...anchor,localDate:'2030-02-30'},null])assert.equal(make(graph,editLedger,bad),null);
  assert.equal(create(graph,editLedger,'Change task'),null);
});

test('fail closed for unregistered opt-in, device, sensitive, irreversible, opaque and policy drift',()=>{
  const graph=editGraph(),meta=make(graph).metadata;
  for(const delta of [{scopeConfirmable:false},{target:'device'},{risk:'destructive'},{reversible:false},{outputSchemaStatus:'opaque'},{requiredPermissions:['external']},{contextDomains:['fam']},{policy:'direct'}]){
    const altered=editGraph();altered.steps[1].capability={...update,...delta};
    assert.equal(make(altered),null);assert.equal(validate(meta,'CONFIRM SCOPE',altered,anchor),false);
  }
  const drift=editGraph();drift.steps[1].capability={...update,scopeConfirmationPolicyNote:'Different semantics'};
  assert.equal(validate(meta,'CONFIRM SCOPE',drift,anchor),false);
  const workflow=capability('resume_assistant_workflow');
  assert.equal(make(plan(step('resume',workflow,{})),ledger([requested('resume',workflow.id)])),null);
  const overdue=plan(step('search',search,{list:'overdue'}));
  assert.equal(make(overdue,ledger([requested('search',search.id)]),anchor,'READ'),null);
});

test('read-only scope is independently typed; effect plans cannot be reclassified as READ',()=>{
  const graph=plan(step('find',search,{query:'Yoga'})),coverage=ledger([requested('find',search.id)]);
  const result=make(graph,coverage,anchor,'READ');assert.ok(result);assert.equal(compile(result.metadata,'CONFIRM SCOPE').action,'READ');
  assert.equal(make(graph,coverage),null);
  assert.equal(make(editGraph(),editLedger,anchor,'READ'),null);
});

test('no omitted coverage, raw identifiers, markup, invisible control, sensitive input, huge or mixed effects',()=>{
  assert.equal(make(editGraph(),ledger([requested('change',update.id)])),null);
  for(const text of ['<img>','text\u202e','a@example.com','x'.repeat(1100),'CONFIRM SCOPE','abc12345-1234-1234-1234-123456789abc']){
    const graph=plan(step('new',createTask,{title:text}));
    assert.equal(make(graph,ledger([requested('new',createTask.id)])),null,text);
  }
  const raw=editGraph();raw.steps[1].input.taskId='raw-task-id';assert.equal(make(raw),null);
  const extra=editGraph();extra.steps.push(step('new',createTask,{title:'Also create'}));
  assert.equal(make(extra,ledger([...editLedger.requested,requested('new',createTask.id,'r2')],editLedger.prerequisites)),null);
  const corrupt=structuredClone(make().metadata);corrupt.draft.plan.steps[1].input.tier='B';assert.equal(valid(corrupt),false);
  const altered=structuredClone(make().metadata);altered.question+=' extra';assert.equal(valid(altered),false);
});

test('bound ordinary clarification requires both sources in the original ledger; compiler regenerates fixed source references',()=>{
  const bound={priorRequest:'Change task tier',question:'Which tier?',priorTurnId:'prior-turn',sessionId:'conversation-1',expiresAt:'2099-01-01T00:00:00Z'};
  assert.equal(make(editGraph(),editLedger,anchor,'PLAN',bound),null);
  const coverage=structuredClone(editLedger);coverage.requested[0].priorEvidenceSource='prior';
  const result=make(editGraph(),coverage,anchor,'PLAN',bound);assert.ok(result);
  assert.equal(compile(result.metadata,'CONFIRM SCOPE').intentLedger.requested[0].priorEvidenceSource,'prior');
});
