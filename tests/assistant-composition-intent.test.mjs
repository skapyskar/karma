import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
registerHooks({resolve(s,c,n){if(s.startsWith('.')&&!s.endsWith('.ts')&&c.parentURL?.startsWith('file:')&&existsSync(fileURLToPath(new URL(`${s}.ts`,c.parentURL))))return n(`${s}.ts`,c);return n(s,c);}});
const {explicitCreationIntent,resolveCreationClarification,creationIntentRequest,creationPlanMismatch,unresolvedMutationConstraint}=await import('../src/lib/assistant/compositionIntent.ts');
const {parseLocalCommand}=await import('../src/lib/assistant/localCommands.ts');
const {registerAssistantCapabilities}=await import('../src/lib/assistant/capabilityRegistry.ts');
const {validateWorkflowPlan,executeValidatedWorkflowPlan}=await import('../src/lib/assistant/workflowPlan.ts');
const capabilities=registerAssistantCapabilities([
 {name:'create_task',description:'Create',parameters:{type:'object',required:['title'],properties:{title:{type:'string'},tier:{type:'string',enum:['S','A','B','C']},type:{type:'string',enum:['DAILY','BACKLOG','WEEKLY']},onlyIfAbsent:{type:'boolean'},scheduledDate:{type:'string'},repeatDays:{type:'string'}}}},
 {name:'search_tasks',description:'Search',parameters:{type:'object',properties:{query:{type:'string'}}}},
 {name:'update_task',description:'Update',parameters:{type:'object',required:['taskId'],properties:{taskId:{type:'string'},tier:{type:'string',enum:['S','A','B','C']}}}}
]);
const creation=(id,title,tier)=>({id,capabilityId:'tasks.create',input:{title,tier,type:'DAILY'},dependsOn:[]});
const full=[creation('a','DSA','A'),creation('b','Routine study','C')];
const plan=steps=>({version:1,constraints:{maxSteps:8,validateAllBeforeExecution:true},steps});
const message='Create DSA as Tier A and Routine study as Tier C';
test('named tier batch is parsed as distinct primitive calls and bypasses local one-action parsing',()=>{const intent=explicitCreationIntent(message);assert.deepEqual(intent,{kind:'create',tasks:[{title:'DSA',tier:'A',type:'DAILY'},{title:'Routine study',tier:'C',type:'DAILY'}]});assert.equal(creationPlanMismatch(intent,full),null);assert.equal(parseLocalCommand(message),null);assert.equal(explicitCreationIntent('Make a task for DSA as Tier A and make a task for Routine study as Tier C').kind,'create');});
test('unambiguous Hindi and Hinglish tiered task batches bind literal titles and tiers',()=>{for(const text of ['DSA ko Tier A ka task banao aur Routine study ko Tier C ka task banao','DSA को Tier A का task बनाओ और Routine study को Tier C का task बनाओ','DSA को Tier A और Routine study को Tier C के tasks बनाओ']){const intent=explicitCreationIntent(text);assert.deepEqual(intent,{kind:'create',tasks:[{title:'DSA',tier:'A',type:'DAILY'},{title:'Routine study',tier:'C',type:'DAILY'}]},text);assert.equal(creationPlanMismatch(intent,full),null,text);assert.ok(creationPlanMismatch(intent,[creation('a','DSA','C'),creation('b','Routine study','A')]),text);}});
test('incomplete, extra, swapped, repeated or over-specified creations fail the whole plan',()=>{const intent=explicitCreationIntent(message);for(const steps of [[full[0]],[...full,creation('c','Extra','B')],[creation('a','DSA','C'),creation('b','Routine study','A')],[full[0],full[0]],[{...full[0],input:{...full[0].input,scheduledDate:'2027-01-01'}},full[1]]])assert.ok(creationPlanMismatch(intent,steps));});
test('unassigned tiers and repeated names require clarification',()=>{assert.equal(explicitCreationIntent('Create DSA and Routine study, assign one Tier A and the other Tier C').kind,'clarify');assert.equal(explicitCreationIntent('Create DSA Tier A and DSA Tier C').kind,'clarify');assert.equal(explicitCreationIntent('DSA aur Routine study ke tasks banao, ek ko Tier A aur dusre ko Tier C do').kind,'clarify');});
test('tier clarification answers bind only to the immediately preceding named task request',()=>{
 for(const [request,answer] of [
  ['Create DSA and Routine study, assign one Tier A and the other Tier C','DSA Tier A and Routine study Tier C'],
  ['DSA aur Routine study ke tasks banao, ek ko Tier A aur dusre ko Tier C do','DSA ko Tier A aur Routine study ko Tier C'],
 ]){
  const clarification=explicitCreationIntent(request);assert.equal(clarification.kind,'clarify');
  const history=[{role:'user',content:request},{role:'assistant',content:clarification.reply}];
  const intent=resolveCreationClarification(history,answer);
  assert.deepEqual(intent,{kind:'create',tasks:[{title:'DSA',type:'DAILY',tier:'A'},{title:'Routine study',type:'DAILY',tier:'C'}]});
  assert.equal(creationPlanMismatch(intent,full),null);
  assert.equal(explicitCreationIntent(creationIntentRequest(intent)).kind,'create');
 }
});
test('clarification binding rejects substituted titles, incomplete/extra assignments, conditions and stale context',()=>{
 const request='Create DSA and Routine study, assign one Tier A and the other Tier C';
 const clarification=explicitCreationIntent(request);
 const history=[{role:'user',content:request},{role:'assistant',content:clarification.reply}];
 for(const answer of ['DSA Tier A and Other Tier C','DSA Tier A','DSA Tier A and Routine study Tier C and Notes Tier B','If DSA Tier A then Routine study Tier C']){
  assert.equal(resolveCreationClarification(history,answer),null,answer);
 }
 assert.equal(resolveCreationClarification([{role:'user',content:request},{role:'assistant',content:'Which list should I show?'}],'DSA Tier A and Routine study Tier C'),null);
 assert.equal(resolveCreationClarification(history.slice(0,1),'DSA Tier A and Routine study Tier C'),null);
});
test('explicit absence condition cannot be dropped, invented, deferred, or combined with another step',()=>{const intent=explicitCreationIntent("Create a task called DSA only if it doesn't already exist");assert.equal(intent.tasks[0].onlyIfAbsent,true);const step={id:'a',capabilityId:'tasks.create',input:{title:'DSA',onlyIfAbsent:true},dependsOn:[]};assert.equal(creationPlanMismatch(intent,[step]),null);assert.ok(creationPlanMismatch(intent,[{...step,input:{title:'DSA'}}]));assert.ok(creationPlanMismatch(null,[step]));assert.equal(validateWorkflowPlan(plan([step]),capabilities).valid,true);assert.equal(validateWorkflowPlan(plan([step,full[1]]),capabilities).valid,false);assert.equal(validateWorkflowPlan(plan([{...step,input:{title:'DSA',onlyIfAbsent:false}}]),capabilities).valid,false);});
test('unsupported future conditions do not become local immediate mutations',()=>{const msg='Complete my task DSA when the focus timer ends';assert.equal(unresolvedMutationConstraint(msg),true);assert.equal(parseLocalCommand(msg),null);assert.equal(validateWorkflowPlan({...plan(full),trigger:{event:'focus.completed'}},capabilities).valid,false);assert.equal(validateWorkflowPlan({...plan(full),constraints:{...plan(full).constraints,condition:true}},capabilities).valid,false);});
test('unsupported Hindi/Hinglish conditions are not reduced to immediate writes',()=>{for(const msg of ['Agar focus timer khatam ho to DSA task complete kar do','जब timer खत्म हो, तब task पूरा कर दो'])assert.equal(unresolvedMutationConstraint(msg),true,msg);});
test('independent ambiguous read blocks earlier unrelated creation before any mutation',async()=>{const steps=[full[0],{id:'find',capabilityId:'tasks.search',input:{query:'notes'},dependsOn:[]},{id:'edit',capabilityId:'tasks.update',input:{taskId:{$result:{stepId:'find',path:'tasks.0.id'}},tier:'C'},dependsOn:['find']}];const checked=validateWorkflowPlan(plan(steps),capabilities);assert.equal(checked.valid,true,checked.error);const calls=[];const result=await executeValidatedWorkflowPlan({plan:checked.plan,execute:async step=>{calls.push(step.id);return {ok:true,result:{tasks:[{id:'x'},{id:'y'}],hasMore:false,offset:0}};}});assert.equal(result.status,'FAILED');assert.deepEqual(calls,['find']);});
test('two named priority updates reject fuzzy or ambiguous matches before either dispatch',async()=>{const steps=['DSA','Notes'].flatMap((title,i)=>[{id:`find${i}`,capabilityId:'tasks.search',input:{query:title},dependsOn:[]},{id:`edit${i}`,capabilityId:'tasks.update',input:{taskId:{$result:{stepId:`find${i}`,path:'tasks.0.id'}},tier:i?'C':'A'},dependsOn:[`find${i}`]}]);const checked=validateWorkflowPlan(plan(steps),capabilities);assert.equal(checked.valid,true,checked.error);const calls=[];const result=await executeValidatedWorkflowPlan({plan:checked.plan,execute:async step=>{calls.push(step.id);return {ok:true,result:{tasks:[{id:step.id,title:step.id==='find0'?'DSA':'Other notes'}],hasMore:false,offset:0}};}});assert.equal(result.status,'FAILED');assert.deepEqual(calls,['find0','find1']);});

test('mixed literal creation retains the remaining action clauses without inventing a combined tool',()=>{
 const intent=explicitCreationIntent('Create DSA as Tier A and Routine study as Tier C and start a focus timer for 30 minutes and play music');
 assert.deepEqual(intent,{kind:'create',tasks:[{title:'DSA',tier:'A',type:'DAILY'},{title:'Routine study',tier:'C',type:'DAILY'}],remainingClauses:['start a focus timer for 30 minutes','play music']});
 assert.equal(parseLocalCommand('Create DSA as Tier A and start a focus timer for 30 minutes'),null);
 assert.equal(creationIntentRequest(intent),null);
 assert.notEqual(explicitCreationIntent('Create DSA as Tier A and do not start a focus timer')?.kind,'create');
});
test('explicit task creation without a tier can compose with independent device actions',()=>{
 const intent=explicitCreationIntent('Create a task called DSA and start a focus timer for 30 minutes');
 assert.deepEqual(intent,{kind:'create',tasks:[{title:'DSA',type:'DAILY'}],remainingClauses:['start a focus timer for 30 minutes']});
 assert.equal(explicitCreationIntent('Create a task called DSA and complete task OS'),null);
 assert.equal(explicitCreationIntent('Create a task called DSA'),null);
});
