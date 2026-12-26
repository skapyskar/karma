import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {registerHooks} from 'node:module';
import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
registerHooks({resolve(s,c,n){if(s.startsWith('.')&&!s.endsWith('.ts')&&c.parentURL&&existsSync(fileURLToPath(new URL(`${s}.ts`,c.parentURL))))return n(`${s}.ts`,c);return n(s,c);}});
const {installWorkflowIndexedDbModel}=await import('./fixtures/workflow-indexeddb-model.mjs');
const {parseLocalWorkflow,resolveLocalWorkflow,localWorkflowCandidate}=await import('../src/lib/assistant/localWorkflow.ts');
const {actionPlannerQuestion,backgroundActionToProposal}=await import('../src/lib/assistant/backgroundActionPlan.ts');
const {completionDrafts,describeCompletionDraft}=await import('../src/lib/assistant/durableCompletion.ts');
const {commitReviewedWorkflow,workflowQueuedReply}=await import('../src/lib/assistant/localWorkflowCommit.ts');
const {decodeWorkflowReceipt,readLatestWorkflowStatus,reconcileWorkflowAck,formatWorkflowStatus,WORKFLOW_RECEIPT_PREFIX,cancelPendingWorkflowContinuation,LATEST_WORKFLOW_KEY}=await import('../src/lib/offline/workflowReceipts.ts');
const {claimAudioHandoff,continueReviewedAudio,explicitAudioHandoff,reservedAudioHandoff}=await import('../src/lib/assistant/audioWorkflowHandoff.ts');
const {dispatchAudioCommandVerified}=await import('../src/lib/assistant/audioCommands.ts');
const {setMeta,getMeta,getOutbox,putTasks,localTransaction,clearAccountData}=await import('../src/lib/offline/db.ts');
const id=randomUUID, single='rename DSA to Algorithms and then pause music', multi='rename DSA to Algorithms and set OS to tier A and then pause music';
const current=()=>true, success=async()=>({success:true,state:{playing:false}});
async function fixture(command,run,options={}){const restore=installWorkflowIndexedDbModel(options),account=id(),nonce=id();try{
 const rows=[{id:'dsa',userId:account,title:'DSA',type:'DAILY',tier:'C',version:1},{id:'os',userId:account,title:'OS',type:'DAILY',tier:'C',version:2}];await setMeta(account,'userProfile',{id:account});await putTasks(account,rows);
 const plan=parseLocalWorkflow(command),targets=resolveLocalWorkflow(plan,rows),draft=await completionDrafts.saveWorkflow(account,nonce,id(),plan,targets,current);assert.ok(draft);assert.match(describeCompletionDraft(draft),/No automatic or background playback control/);assert.equal(await commitReviewedWorkflow(account,nonce,draft.proof,id(),current),'saved');const ms=await getOutbox(account);assert.equal(ms.length,plan.steps.length);
 const key=WORKFLOW_RECEIPT_PREFIX+draft.proof.proposalId,receipt=()=>getMeta(account,key),status=()=>readLatestWorkflowStatus(account);
 const ack=(i,status='APPLIED')=>reconcileWorkflowAck(account,ms[i],{clientMutationId:ms[i].clientMutationId,status,...(status==='APPLIED'&&{data:{...rows[i],...ms[i].payload,version:rows[i].version+1}})},()=>{});
 const cancel=()=>cancelPendingWorkflowContinuation(account,nonce,current,()=>{}),runPause=(execute=success,live=current)=>continueReviewedAudio(account,nonce,live,execute);
 await run({account,nonce,rows,ms,key,receipt,status,ack,cancel,runPause,draft});
 }finally{await clearAccountData(account);restore();}}
test('manual pause has canonical plan and cannot be promoted by the model',()=>{
 for(const q of [single,multi]) {const p=parseLocalWorkflow(q);assert.equal(p.audioAfter,'pause_music');assert.deepEqual(parseLocalWorkflow(p.command),p);assert.equal(actionPlannerQuestion(q),null);assert.match(workflowQueuedReply(p.command),/No playback change is confirmed yet/);}
 for(const tail of ['automatically pause music','pause music in background','pause music and play rain','pause music if possible','play music','stop music']){const q='rename DSA to Algorithms and then '+tail;assert.equal(parseLocalWorkflow(q),null,q);assert.equal(localWorkflowCandidate(q),true);}
 const q='Change the name of DSA to Algorithms and then pause the music', steps=[{kind:'rename',target:'DSA',title:'Algorithms'},{kind:'audio_pause'}];
 assert.equal(actionPlannerQuestion(q),q);assert.deepEqual(backgroundActionToProposal(JSON.stringify({kind:'mixed',steps}),q),parseLocalWorkflow(single));
 for(const altered of [{kind:'audio_pause',mode:'background'},{kind:'audio_pause',mode:'foreground'},{kind:'focus_start',minutes:25,mode:'manual'},{kind:'confirmed_change'}])assert.equal(backgroundActionToProposal(JSON.stringify({kind:'mixed',steps:[steps[0],altered]}),q),null);
 assert.ok(explicitAudioHandoff('pause reviewed music'));assert.ok(reservedAudioHandoff('pause reviewed music and play rain'));assert.equal(explicitAudioHandoff('pause reviewed music and play rain'),false);
});
test('two prerequisites and duplicate requests permit exactly one verified playback handoff',async()=>fixture(multi,async f=>{
 let calls=0;const run=()=>f.runPause(async()=>{calls++;return success();});await f.ack(1);assert.match(await run(),/No matching/);assert.equal(calls,0);assert.equal((await f.status()).steps.at(-1).state,'waiting');
 await f.ack(0);assert.equal((await f.status()).steps.at(-1).state,'ready');const results=await Promise.all([run(),run()]);assert.equal(calls,1);assert.equal(results.filter(r=>r.includes('acknowledged and recorded')).length,1);assert.equal((await f.status()).complete,true);assert.match(formatWorkflowStatus(await f.status()),/historical, not current playback/);assert.equal(await f.cancel(),'not_cancellable');
}));
test('rejection and contradictory outbox evidence block handoff',async()=>{
 await fixture(multi,async f=>{await f.ack(0);await f.ack(1,'REJECTED');assert.equal(await claimAudioHandoff(f.account,f.nonce,current),null);assert.equal((await f.status()).steps.at(-1).state,'blocked');});
 await fixture(single,async f=>{await f.ack(0);await localTransaction(f.account,['outbox'],'readwrite',tx=>{tx.objectStore('outbox').put(f.ms[0]);return()=>undefined;});assert.equal(await claimAudioHandoff(f.account,f.nonce,current),null);assert.equal((await f.status()).steps.at(-1).state,'uncertain');});
});
test('cancellation and claim serialize; cancelled continuation cannot be dispatched',async()=>fixture(single,async f=>{
 await f.ack(0);const [cancel,claim]=await Promise.all([f.cancel(),claimAudioHandoff(f.account,f.nonce,current)]);assert.ok(cancel==='cancelled'&&claim===null||cancel==='not_cancellable'&&claim?.audioAfter.state==='claimed');assert.match(await f.runPause(),/No matching/);assert.equal((await f.status()).complete,false);
}));
test('wrong session, expired consent and replaced latest proposal are denied',async()=>fixture(single,async f=>{
 await f.ack(0);assert.equal(await claimAudioHandoff(f.account,id(),current),null);assert.equal(await claimAudioHandoff(f.account,f.nonce,()=>false),null);
 const r=await f.receipt();await setMeta(f.account,f.key,{...r,audioAfter:{...r.audioAfter,expires:Date.now()-1}});assert.equal(await claimAudioHandoff(f.account,f.nonce,current),null);
 await setMeta(f.account,f.key,r);await setMeta(f.account,LATEST_WORKFLOW_KEY,id());assert.equal(await claimAudioHandoff(f.account,f.nonce,current),null);
}));
test('lost acknowledgement, unverified player or session revocation never replay',async()=>{
 for(const execute of [async()=>{throw Error('lost ack');},async()=>({success:true,state:{playing:true}}),async()=>({success:false,state:{playing:false}})])await fixture(single,async f=>{await f.ack(0);assert.match(await f.runPause(execute),/will not replay/);assert.equal((await f.receipt()).audioAfter.state,'claimed');assert.match(await f.runPause(),/No matching/);assert.equal((await f.status()).steps.at(-1).state,'uncertain');});
 await fixture(single,async f=>{await f.ack(0);let live=true;assert.match(await f.runPause(async()=>{live=false;return success();},()=>live),/will not replay/);assert.equal((await f.receipt()).audioAfter.state,'claimed');});
});
test('claim rollback prevents playback; acknowledgement rollback retains uncertain claim',async()=>{
 for(const stage of ['claimed','acknowledged'])await fixture(single,async f=>{await f.ack(0);let calls=0;assert.match(await f.runPause(async()=>{calls++;return success();}),/will not replay/);assert.equal(calls,stage==='claimed'?0:1);assert.equal((await f.receipt()).audioAfter.state,stage==='claimed'?'waiting':'claimed');},{beforePut:v=>{if(v.value?.audioAfter?.state===stage)throw Error('fault');}});
});
test('malformed receipt cannot combine device actions or fabricate acknowledgement',async()=>fixture(single,async f=>{
 const r=await f.receipt();for(const raw of [{...r,audioAfter:{...r.audioAfter,action:'play_music'}},{...r,readAfter:'confirmed_change'},{...r,focusAfter:{minutes:25}},{...r,audioAfter:{...r.audioAfter,state:'acknowledged',claimedAt:Date.now(),acknowledgedAt:Date.now()}}])assert.equal(decodeWorkflowReceipt(raw,r.proposalId),null);
}));
test('verified player dispatch rechecks authorization after async snapshot before pause',async()=>{
 const original=globalThis.window;let live=true,calls=0;
 try{globalThis.window={dispatchEvent(event){event.detail.handled=true;event.detail.snapshot=async()=>{live=false;return {playing:true};};event.detail.execute=async()=>{calls++;return 'paused';};return true;}};
 assert.equal((await dispatchAudioCommandVerified({kind:'music',action:'pause'},()=>live)).success,false);assert.equal(calls,0);
 }finally{if(original===undefined)delete globalThis.window;else globalThis.window=original;}
});

test('shared acknowledgement rejects cross-capability evidence and contradictory outbox after claim',async()=>fixture(single,async f=>{
 const {acknowledgeDeviceWorkflow}=await import('../src/lib/assistant/deviceWorkflowAdmission.ts');await f.ack(0);
 const claimed=await claimAudioHandoff(f.account,f.nonce,current);assert.ok(claimed);
 assert.equal(await acknowledgeDeviceWorkflow(f.account,claimed,{kind:'focus',at:Date.now()},current),false);
 await localTransaction(f.account,['outbox'],'readwrite',tx=>{tx.objectStore('outbox').put(f.ms[0]);return()=>undefined;});
 assert.equal(await acknowledgeDeviceWorkflow(f.account,claimed,{kind:'audio',at:Date.now()},current),false);
 assert.equal((await f.receipt()).audioAfter.state,'claimed');assert.match(await f.runPause(),/No matching/);
}));
