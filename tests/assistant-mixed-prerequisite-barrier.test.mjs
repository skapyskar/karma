import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {registerHooks} from 'node:module';
import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
registerHooks({resolve(s,c,n){if(s.startsWith('.')&&!s.endsWith('.ts')&&c.parentURL&&existsSync(fileURLToPath(new URL(`${s}.ts`,c.parentURL))))return n(`${s}.ts`,c);return n(s,c);}});
const {installWorkflowIndexedDbModel}=await import('./fixtures/workflow-indexeddb-model.mjs');
const {parseLocalWorkflow,resolveLocalWorkflow}=await import('../src/lib/assistant/localWorkflow.ts');
const {actionPlannerQuestion,backgroundActionToProposal}=await import('../src/lib/assistant/backgroundActionPlan.ts');
const {completionDrafts,describeCompletionDraft}=await import('../src/lib/assistant/durableCompletion.ts');
const {commitReviewedWorkflow}=await import('../src/lib/assistant/localWorkflowCommit.ts');
const {decodeWorkflowReceipt,readLatestWorkflowStatus,reconcileWorkflowAck,formatWorkflowStatus,WORKFLOW_RECEIPT_PREFIX}=await import('../src/lib/offline/workflowReceipts.ts');
const {inspectReviewedFocus,inspectAutomaticFocus,executeAccountFocus,executeAlarmFencedFocus}=await import('../src/lib/assistant/focusAuthority.ts');
const {claimFocusHandoff}=await import('../src/lib/assistant/focusWorkflowHandoff.ts');
const {inspectWorkerAutomaticFocus,executeWorkerAutomaticFocus}=await import('../src/lib/assistant/workerAutomaticFocus.ts');
const {setMeta,getMeta,getOutbox,putTasks,localTransaction,clearAccountData}=await import('../src/lib/offline/db.ts');
const head='rename DSA to Algorithms and set OS to tier A',read=head+' and then report the confirmed changes',focus=head+' and then automatically start focus for 25 minutes in background';
const id=randomUUID;
test('two distinct edits and one explicit terminal; no partial or invented model plan',()=>{
 const plan=parseLocalWorkflow(focus);assert.equal(plan.steps.length,2);assert.equal(plan.backgroundAutomaticFocus,true);assert.deepEqual(parseLocalWorkflow(plan.command),plan);assert.equal(actionPlannerQuestion(focus),null);
 assert.equal(parseLocalWorkflow(read).readAfter,'confirmed_change');
 for(const q of [head+' and then report the confirmed change',head+' and then start focus for 25 minutes in background',head+' and then set DBMS to tier A and then start focus for 25 minutes',head+' and then start focus for 25 minutes and play music','rename DSA to Algorithms and set DSA to tier A and then report the confirmed changes']) assert.equal(parseLocalWorkflow(q),null,q);
 const q='Change the name of DSA to Algorithms and give OS a high priority and then automatically begin a 25-minute focus session in the background';
 const steps=[{kind:'rename',target:'DSA',title:'Algorithms'},{kind:'prioritize',target:'OS',tier:'A'},{kind:'focus_start',minutes:25,mode:'background'}];
 const compile=steps=>backgroundActionToProposal(JSON.stringify({kind:'mixed',steps}),q);
 assert.equal(actionPlannerQuestion(q),q);assert.deepEqual(compile(steps),plan);
 assert.equal(compile([steps[0],steps[2]]),null);assert.equal(compile([steps[1],steps[0],steps[2]]),null);assert.equal(compile([steps[0],steps[1],{...steps[2],mode:'foreground'}]),null);
 assert.deepEqual(backgroundActionToProposal(JSON.stringify({kind:'mixed',steps:[...steps.slice(0,2),{kind:'confirmed_change'}]}),'Change the name of DSA to Algorithms and give OS a high priority and then report the confirmed changes'),parseLocalWorkflow(read));
});
async function fixture(command,run){const restore=installWorkflowIndexedDbModel(),account=id(),nonce=id();try{
 const rows=[{id:'dsa',userId:account,title:'DSA',type:'DAILY',tier:'C',version:1},{id:'os',userId:account,title:'OS',type:'DAILY',tier:'C',version:2}];await setMeta(account,'userProfile',{id:account});await putTasks(account,rows);
 const plan=parseLocalWorkflow(command),targets=resolveLocalWorkflow(plan,rows),draft=await completionDrafts.saveWorkflow(account,nonce,id(),plan,targets,()=>true);assert.ok(draft);assert.match(describeCompletionDraft(draft),/all/);assert.equal(await commitReviewedWorkflow(account,nonce,draft.proof,id(),()=>true),'saved');const ms=await getOutbox(account);assert.equal(ms.length,2);
 const key=WORKFLOW_RECEIPT_PREFIX+draft.proof.proposalId,receipt=()=>getMeta(account,key),status=()=>readLatestWorkflowStatus(account);
 const ack=(i,status='APPLIED')=>reconcileWorkflowAck(account,ms[i],{clientMutationId:ms[i].clientMutationId,status,...(status==='APPLIED'&&{data:{...rows[i],...ms[i].payload,version:rows[i].version+1}})},()=>{});
 const scope=createHash('sha256').update(`${account}\0${nonce}`).digest('hex'),storage={getItem:k=>({'karma.mobile.account':account,'karma-wake-session-v1':nonce}[k]??null)},snapshot=async()=>({userProfile:{id:account},tasks:rows});
 await run({account,nonce,rows,ms,key,receipt,status,ack,scope,storage,snapshot,draft});
 }finally{await clearAccountData(account);restore();}}
test('out-of-order read ACKs release exact historical result only after both, including duplicate replay',async()=>fixture(read,async f=>{
 assert.equal((await f.receipt()).terminalAfterAll,true);await f.ack(1);assert.deepEqual((await f.status()).steps.map(x=>x.state),['pending','applied','waiting']);assert.equal((await f.status()).confirmedChange,undefined);
 await f.ack(0);await f.ack(1);const status=await f.status();assert.equal(status.complete,true);assert.equal(status.confirmedChange,'DSA: Title: Algorithms; OS: Priority: tier A');assert.match(formatWorkflowStatus(status),/DSA: confirmed by server; OS: confirmed by server/);
}));
test('partial rejection is reported but never releases terminal capability',async()=>{for(const q of [read,focus])await fixture(q,async f=>{await f.ack(0);await f.ack(1,'REJECTED');const status=await f.status();assert.deepEqual(status.steps.map(s=>s.state),['applied','rejected','blocked']);assert.equal(status.complete,false);assert.equal(status.confirmedChange,undefined);assert.equal(await inspectReviewedFocus(f.account,f.nonce,25,()=>true),null);assert.equal(await claimFocusHandoff(f.account,f.nonce,25,()=>true),null);});});
test('automatic background execution requires every ACK and executes exactly once',async()=>fixture(focus,async f=>{
 const port={reserve:async()=>id(),recover:async()=>null,finish:async(t,d)=>({token:t,deadline:d,status:d?'scheduled':'cancelled'}),repair:async()=>null};assert.equal((await executeAlarmFencedFocus(f.account,{kind:'set-focus-cue',mode:'persistent',enabled:true},()=>true,port)).ok,true);
 const inspect=()=>inspectWorkerAutomaticFocus(f.scope,f.storage,f.snapshot,()=>true),execute=proof=>executeWorkerAutomaticFocus(f.scope,proof,f.storage,f.snapshot,{account:f.account,current:()=>true,alarmPort:()=>port});
 await f.ack(1);assert.equal(await inspect(),null);assert.equal(await inspectReviewedFocus(f.account,f.nonce,25,()=>true),null);assert.equal(await claimFocusHandoff(f.account,f.nonce,25,()=>true),null);await f.ack(0);const proof=await inspect();assert.equal(proof,f.draft.proof.proposalId+':25');
 const results=await Promise.all([execute(proof),execute(proof)]);assert.equal(results.filter(r=>r.status==='automatic_focus_started').length,1);assert.equal((await f.status()).complete,true);assert.equal((await executeAccountFocus(f.account,{kind:'status'},()=>true)).state.state,'running');assert.equal(await inspect(),null);
}));
test('contradictory outbox and malformed receipt cannot bypass all-prerequisite gate',async()=>fixture(focus,async f=>{
 await f.ack(0);const partial=await f.receipt();for(const bad of [{...partial,terminalAfterAll:undefined},{...partial,steps:[partial.steps[0]]},{...partial,focusAfter:{...partial.focusAfter,state:'started',claimedAt:Date.now(),startedAt:Date.now()}}])assert.equal(decodeWorkflowReceipt(bad,partial.proposalId),null);
 await f.ack(1);await localTransaction(f.account,['outbox'],'readwrite',tx=>{tx.objectStore('outbox').put(f.ms[1]);return()=>undefined;});assert.equal(await inspectAutomaticFocus(f.account,f.nonce,()=>true,Date.now,true),null);assert.equal(await inspectReviewedFocus(f.account,f.nonce,25,()=>true),null);assert.equal(await claimFocusHandoff(f.account,f.nonce,25,()=>true),null);assert.equal((await f.status()).steps.at(-1).state,'uncertain');
}));
