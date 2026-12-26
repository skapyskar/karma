import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createHash, randomUUID } from "node:crypto";
registerHooks({resolve(s,c,n){if(s.startsWith('.')&&!s.endsWith('.ts')&&c.parentURL&&existsSync(fileURLToPath(new URL(`${s}.ts`,c.parentURL))))return n(`${s}.ts`,c);return n(s,c);}});
const {actionPlannerQuestion,compoundActionCandidate,parseBackgroundActionPlan,backgroundActionToProposal,isBackgroundActionRequest}=await import('../src/lib/assistant/backgroundActionPlan.ts');
const {parseLocalWorkflow}=await import('../src/lib/assistant/localWorkflow.ts');
const {requestBackgroundText}=await import('../src/lib/assistant/backgroundTextProvider.ts');
const {prepareWorkerCompletion}=await import('../src/lib/assistant/workerCompletionProposal.ts');
const {completionDrafts}=await import('../src/lib/assistant/durableCompletion.ts');
const {commitReviewedWorkflow}=await import('../src/lib/assistant/localWorkflowCommit.ts');
const {readLatestWorkflowStatus,reconcileWorkflowAck,WORKFLOW_RECEIPT_PREFIX}=await import('../src/lib/offline/workflowReceipts.ts');
const {executeAccountFocus,executeAlarmFencedFocus}=await import('../src/lib/assistant/focusAuthority.ts');
const {inspectWorkerAutomaticFocus,executeWorkerAutomaticFocus}=await import('../src/lib/assistant/workerAutomaticFocus.ts');
const {setMeta,getMeta,getOutbox,putTasks,clearAccountData}=await import('../src/lib/offline/db.ts');
const {installWorkflowIndexedDbModel}=await import('./fixtures/workflow-indexeddb-model.mjs');
const edit={kind:'rename',target:'DSA',title:'Algorithms'}, first='Change the name of DSA to Algorithms';
const read={kind:'confirmed_change'}, focus=(mode='manual',minutes=25)=>({kind:'focus_start',mode,minutes});
const mixed=(tail,head=edit)=>({kind:'mixed',steps:[head,tail]});
const compile=(q,p)=>backgroundActionToProposal(JSON.stringify(p),q);
const canonical='rename DSA to Algorithms and then ';
const cases=[
 ['tell me the confirmed change',read,'report the confirmed change'],
 ['tell me what changed once confirmed',read,'report the confirmed change'],
 ['begin a 25-minute focus session',focus(),'start focus for 25 minutes'],
 ['automatically begin a 25 minute focus timer',focus('foreground'),'automatically start focus for 25 minutes'],
 ['automatically start a focus session for 25 minutes in the background',focus('background'),'automatically start focus for 25 minutes in background'],
];
test('mixed task/read/device plans share one canonical contract; canonical task edits need no AI',()=>{
 for(const [tail,p,end] of cases){const q=first+' and then '+tail;assert.ok(compoundActionCandidate(q),q);assert.ok(isBackgroundActionRequest(q));
  for(const prefix of ['', 'Review action: ', 'Ask AI: '])assert.equal(actionPlannerQuestion(prefix+q),q);
  const local=parseLocalWorkflow(canonical+end);assert.ok(local);assert.deepEqual(compile(q,mixed(p)),local);
  assert.deepEqual(parseLocalWorkflow(canonical+tail),local);assert.equal(actionPlannerQuestion(canonical+tail),null);
  assert.deepEqual(parseLocalWorkflow(local.command),local);if(tail!==end)assert.equal(parseLocalWorkflow('workflow edit '+canonical+tail),null);
 }
 const q='Could you postpone DSA until tomorrow and then begin a 25-minute focus session?';assert.equal(actionPlannerQuestion(q),q);
 assert.deepEqual(compile(q,mixed(focus(),{kind:'move',target:'DSA',day:'tomorrow'})),parseLocalWorkflow('move DSA to tomorrow and then start focus for 25 minutes'));
 assert.deepEqual(compile('Give DSA a high priority and then tell me the confirmed change',mixed(read,{kind:'prioritize',target:'DSA',tier:'A'})),parseLocalWorkflow('set DSA to tier A and then report the confirmed change'));
});
test('model cannot escalate consent, swap capability, change duration, target, order or add arguments',()=>{
 const q=first+' and then begin a 25-minute focus session';
 for(const bad of [mixed(focus('foreground')),mixed(focus('background')),mixed(focus('manual',26)),mixed(read),mixed({...focus(),dependsOn:[0]}),mixed({...focus(),taskId:'dsa'}),mixed(focus(),{...edit,target:'OS'}),{kind:'mixed',steps:[focus(),edit]},{kind:'mixed',steps:[edit]},{kind:'mixed',steps:[edit,focus(),read]},{...mixed(focus()),execute:true},edit,{kind:'workflow',steps:[edit,focus()]}])assert.equal(compile(q,bad),null,JSON.stringify(bad));
 assert.equal(compile(first+' and then automatically begin a 25-minute focus session',mixed(focus('background'))),null);
 assert.equal(compile(first+' and then automatically begin a 25-minute focus session in the background',mixed(focus('foreground'))),null);
 assert.equal(compile(first+' and then tell me the confirmed change',mixed({...read,live:true})),null);
 assert.equal(compile(q,{kind:'none'}),null);
});
test('unsupported or ambiguous mixed requests cannot be partially interpreted as a valid action',()=>{
 for(const tail of ['and start focus for 25 minutes','and then start focus for 0 minutes','and then start focus for 181 minutes','and then start focus for 025 minutes','and then start focus for 25 minutes in background','and then start focus for 25 minutes on DSA','and then start focus for 25 minutes if possible','and then start focus for 25 minutes and play music','and then show its current state','and then delete OS','and then start focus for 25 minutes and then stop focus']){
  const q=first+' '+tail;assert.equal(actionPlannerQuestion(q),null,q);assert.equal(compile(q,mixed(focus())),null,q);assert.equal(compile(q,edit),null,q);assert.ok(compoundActionCandidate(q),q);
 }
 assert.equal(compile('Change the name of it to Algorithms and then begin a 25-minute focus session',mixed(focus(),{...edit,target:'it'})),null);
});
test('provider validates entire mixed plan and uses only one tool-free call',async()=>{
 const q=first+' and then automatically begin a 25-minute focus session in the background',p=mixed(focus('background'));
 const config={provider:'openrouter',model:'test',apiKey:'synthetic',endpoint:'https://provider.invalid'};let calls=0;
 const result=await requestBackgroundText(config,q,async(_url,init)=>{calls++;const b=JSON.parse(init.body);assert.deepEqual(Object.keys(b).sort(),['messages','model','stream']);assert.equal(b.messages.length,2);assert.equal(b.messages[1].content,q);assert.match(b.messages[0].content,/focus_start/);return Response.json({choices:[{message:{content:JSON.stringify(p)}}]});},undefined,[],'action-plan-v1');
 assert.equal(calls,1);assert.deepEqual(result.toolResults,[]);assert.deepEqual(JSON.parse(result.reply),p);assert.deepEqual(parseBackgroundActionPlan(result.reply,q),p);
 assert.equal((await requestBackgroundText(config,q,async()=>Response.json({choices:[{message:{content:JSON.stringify(mixed(focus()))}}]}),undefined,[],'action-plan-v1')).issue,'invalid-action-plan');
});
async function fixture(tail,continuation,run){
 const restore=installWorkflowIndexedDbModel(),account=randomUUID(),nonce=randomUUID();try{
 const row={id:'dsa',userId:account,title:'DSA',type:'DAILY',tier:'C',version:1};await setMeta(account,'userProfile',{id:account});await putTasks(account,[row]);
 const q=first+' and then '+tail,plan=compile(q,mixed(continuation));assert.ok(plan);
 const scope=createHash('sha256').update(`${account}\0${nonce}`).digest('hex'),storage={getItem:k=>({'karma.mobile.account':account,'karma-wake-session-v1':nonce}[k]??null)},snapshot=async()=>({userProfile:{id:account},tasks:[row]});
 const proposed=await prepareWorkerCompletion(scope,q,plan.command,randomUUID(),storage,snapshot,async()=> 'saved',completionDrafts,()=>true);
 assert.equal(proposed.status,'read_complete');assert.match(proposed.text,/Nothing has changed/);assert.deepEqual(await getOutbox(account),[]);
 const proof=JSON.parse(proposed.completionProposal);assert.equal(proof.targets.length,1);assert.equal(await completionDrafts.claim(account,nonce,proof,()=>true),null);
 assert.equal(await commitReviewedWorkflow(account,nonce,proof,randomUUID(),()=>true),'saved');const [m]=await getOutbox(account);assert.equal(m.payload.title,'Algorithms');
 const key=WORKFLOW_RECEIPT_PREFIX+proof.proposalId;
 await run({account,nonce,scope,storage,snapshot,proof,receipt:()=>getMeta(account,key),status:()=>readLatestWorkflowStatus(account),apply:()=>reconcileWorkflowAck(account,m,{clientMutationId:m.clientMutationId,status:'APPLIED',data:{...row,title:'Algorithms',version:2}},()=>{})});
 }finally{await clearAccountData(account);restore();}
}
test('AI read workflow follows durable confirmation and historical server acknowledgement',async()=>fixture('tell me the confirmed change',read,async f=>{
 assert.equal((await f.status()).confirmedChange,undefined);assert.equal((await f.status()).complete,false);await f.apply();assert.equal((await f.status()).confirmedChange,'Title: Algorithms');assert.equal((await f.status()).complete,true);
}));
test('AI-planned background workflow is admitted only with its explicit consent, then starts exactly once after the ACK',async()=>fixture('automatically begin a 25-minute focus session in the background',focus('background'),async f=>{
 let token=null;const port={reserve:async()=>{token=randomUUID();return token;},recover:async()=>null,finish:async(t,d)=>{assert.equal(t,token);return {token:t,deadline:d,status:d?'scheduled':'cancelled'};},repair:async()=>null};
 // Match the existing native port's return contract rather than a new scheduler.
 const migrated=await executeAlarmFencedFocus(f.account,{kind:'set-focus-cue',mode:'persistent',enabled:true},()=>true,port);assert.equal(migrated.ok,true);
 const permitted=(a,n)=>a===f.account&&n===f.nonce;const inspect=()=>inspectWorkerAutomaticFocus(f.scope,f.storage,f.snapshot,permitted);
 const execute=p=>executeWorkerAutomaticFocus(f.scope,p,f.storage,f.snapshot,{account:f.account,current:()=>true,alarmPort:()=>port});
 assert.equal(await inspect(),null);assert.equal((await executeAccountFocus(f.account,{kind:'status'},()=>true)).state.state,'idle');await f.apply();const p=await inspect();assert.equal(p,f.proof.proposalId+':25');
 const results=await Promise.all([execute(p),execute(p)]);assert.equal(results.filter(r=>r.status==='automatic_focus_started').length,1);assert.equal((await f.receipt()).focusAfter.state,'started');assert.equal((await executeAccountFocus(f.account,{kind:'status'},()=>true)).state.state,'running');
}));
