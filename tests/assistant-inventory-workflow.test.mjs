import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID as id} from 'node:crypto';
import {registerHooks} from 'node:module';
import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
registerHooks({resolve(s,c,n){if(s.startsWith('.')&&!s.endsWith('.ts')&&c.parentURL&&existsSync(fileURLToPath(new URL(`${s}.ts`,c.parentURL))))return n(`${s}.ts`,c);return n(s,c);}});
const {installWorkflowIndexedDbModel}=await import('./fixtures/workflow-indexeddb-model.mjs');
const {parseLocalWorkflow,resolveLocalWorkflow}=await import('../src/lib/assistant/localWorkflow.ts');
const {actionPlannerQuestion,backgroundActionToProposal}=await import('../src/lib/assistant/backgroundActionPlan.ts');
const {completionDrafts,describeCompletionDraft}=await import('../src/lib/assistant/durableCompletion.ts');
const {commitReviewedWorkflow}=await import('../src/lib/assistant/localWorkflowCommit.ts');
const {decodeWorkflowReceipt,readLatestWorkflowStatus,reconcileWorkflowAck,formatWorkflowStatus,WORKFLOW_RECEIPT_PREFIX,cancelPendingWorkflowContinuation}=await import('../src/lib/offline/workflowReceipts.ts');
const {readReviewedInventory,explicitInventoryHandoff,reservedInventoryHandoff}=await import('../src/lib/assistant/inventoryWorkflowHandoff.ts');
const {claimDeviceWorkflow,acknowledgeDeviceWorkflow}=await import('../src/lib/assistant/deviceWorkflowAdmission.ts');
const {setMeta,getMeta,getOutbox,putTasks,localTransaction,clearAccountData}=await import('../src/lib/offline/db.ts');
const current=()=>true, single='rename DSA to Algorithms and then list reminders',ordered='rename DSA to Algorithms and then set OS to tier A and then list routines';
const json=(data)=>new Response(JSON.stringify(data),{status:200});
async function fixture(command,run,options={}){const restore=installWorkflowIndexedDbModel(options),account=id(),nonce=id();try{
 const rows=[{id:'dsa',userId:account,title:'DSA',type:'DAILY',tier:'C',version:1},{id:'os',userId:account,title:'OS',type:'DAILY',tier:'C',version:2}];await setMeta(account,'userProfile',{id:account});await putTasks(account,rows);
 const plan=parseLocalWorkflow(command),targets=resolveLocalWorkflow(plan,rows),draft=await completionDrafts.saveWorkflow(account,nonce,id(),plan,targets,current);assert.ok(draft);assert.match(describeCompletionDraft(draft),/no reminder is scheduled and no routine is run/);assert.equal(await commitReviewedWorkflow(account,nonce,draft.proof,id(),current),'saved');
 const key=WORKFLOW_RECEIPT_PREFIX+draft.proof.proposalId,receipt=()=>getMeta(account,key),status=()=>readLatestWorkflowStatus(account);
 const ack=async(i,state='APPLIED')=>{const r=await receipt(),m=(await getOutbox(account)).find(m=>m.clientMutationId===r.steps[i].mutationId);assert.ok(m);await reconcileWorkflowAck(account,m,{clientMutationId:m.clientMutationId,status:state,...(state==='APPLIED'&&{data:{...rows[i],...m.payload,version:rows[i].version+1}})},()=>{});};
 const read=(request,domain=plan.inventoryAfter,live=current)=>readReviewedInventory(account,nonce,domain,live,request);
 const cancel=()=>cancelPendingWorkflowContinuation(account,nonce,current,()=>{});
 await run({account,nonce,receipt,status,ack,read,cancel,key});
 }finally{await clearAccountData(account);restore();}}
test('inventory planning has exact typed domain, no automatic authority or extra actions',()=>{
 for(const q of [single,ordered]){const p=parseLocalWorkflow(q);assert.ok(p.inventoryAfter);assert.deepEqual(parseLocalWorkflow(p.command),p);assert.equal(actionPlannerQuestion(q),null);}
 const q='Change the name of DSA to Algorithms and then show me my reminders', edit={kind:'rename',target:'DSA',title:'Algorithms'}, terminal={kind:'inventory_read',domain:'reminders'};
 assert.equal(actionPlannerQuestion(q),q);assert.deepEqual(backgroundActionToProposal(JSON.stringify({kind:'mixed',steps:[edit,terminal]}),q),parseLocalWorkflow(single));
 for(const bad of [{...terminal,domain:'routines'},{...terminal,mode:'background'},{kind:'audio_pause'}])assert.equal(backgroundActionToProposal(JSON.stringify({kind:'mixed',steps:[edit,bad]}),q),null);
 for(const suffix of ['automatically list reminders','list reminders in background','list reminders and run a routine','schedule a reminder','run a routine'])assert.equal(parseLocalWorkflow('rename DSA to Algorithms and then '+suffix),null);
 assert.equal(explicitInventoryHandoff('read reviewed routines'),'routines');assert.equal(explicitInventoryHandoff('read reviewed routines and run one'),null);assert.ok(reservedInventoryHandoff('read reviewed routines and run one'));
});
test('ordered inventory waits for both ACKs and only dispatches exact GET once',async()=>fixture(ordered,async f=>{
 let calls=0;const request=async(path,init)=>{calls++;assert.equal(path,'/api/assistant/routines');assert.equal(init.method,'GET');assert.equal(init.cache,'no-store');assert.equal(init.headers['X-Karma-Account'],f.account);return json({routines:[{id:'one',name:'Study routine'}]});};
 assert.match(await f.read(request),/No matching/);await f.ack(0);assert.match(await f.read(request),/No matching/);assert.equal(calls,0);await f.ack(1);assert.match(await f.read(request,'reminders'),/No matching/);const replies=await Promise.all([f.read(request),f.read(request)]);assert.equal(calls,1);assert.equal(replies.filter(r=>r.includes('Study routine')).length,1);assert.equal((await f.status()).complete,true);assert.match(formatWorkflowStatus(await f.status()),/historical count/);assert.equal((await f.receipt()).inventoryAfter.count,1);
}));
test('cancelled, rejected and contradictory prerequisites do not send reads',async()=>{
 await fixture(single,async f=>{assert.equal(await f.cancel(),'cancelled');await f.ack(0);assert.match(await f.read(async()=>{throw Error('must not call');}),/No matching/);});
 await fixture(ordered,async f=>{await f.ack(0);await f.ack(1,'REJECTED');assert.match(await f.read(async()=>{throw Error('must not call');}),/No matching/);});
 await fixture(single,async f=>{const [m]=await getOutbox(f.account);await f.ack(0);await localTransaction(f.account,['outbox'],'readwrite',tx=>{tx.objectStore('outbox').put(m);return()=>undefined;});assert.match(await f.read(async()=>{throw Error('must not call');}),/No matching/);});
});
test('revoked session suppresses inventory content and uncertain claim is not replayed',async()=>fixture(single,async f=>{await f.ack(0);let live=true;const reply=await f.read(async()=>{live=false;return json({reminders:[{id:'one',title:'private title'}]});},'reminders',()=>live);assert.match(reply,/could not be durably confirmed/);assert.doesNotMatch(reply,/private title/);assert.equal((await f.receipt()).inventoryAfter.state,'claimed');assert.match(await f.read(async()=>{throw Error('must not call');}),/No matching/);}));
test('malformed, over-limit and failed responses do not become confirmed reads',async()=>{
 for(const request of [async()=>json({routines:[]}),async()=>json({reminders:[{id:'a',title:'x'},{id:'a',title:'y'}]}),async()=>json({reminders:Array.from({length:101},(_,i)=>({id:String(i),title:'x'}))}),async()=>new Response('',{status:403})])await fixture(single,async f=>{await f.ack(0);assert.match(await f.read(request),/could not be durably confirmed/);assert.equal((await f.status()).steps.at(-1).state,'uncertain');});
});
test('acknowledgement rejects mismatched domain, out-of-range counts and contradictory evidence',async()=>fixture(single,async f=>{await f.ack(0);const claimed=await claimDeviceWorkflow(f.account,{kind:'inventory',nonce:f.nonce,domain:'reminders'},current);assert.ok(claimed);for(const e of [{kind:'inventory',domain:'routines',count:0,at:Date.now()},{kind:'inventory',domain:'reminders',count:101,at:Date.now()},{kind:'audio',at:Date.now()}])assert.equal(await acknowledgeDeviceWorkflow(f.account,claimed,e,current),false);const r=await f.receipt();for(const bad of [{...r,readAfter:'confirmed_change'},{...r,inventoryAfter:{...r.inventoryAfter,domain:'audio'}},{...r,inventoryAfter:{...r.inventoryAfter,count:0}}])assert.equal(decodeWorkflowReceipt(bad,r.proposalId),null);assert.equal(await acknowledgeDeviceWorkflow(f.account,claimed,{kind:'inventory',domain:'reminders',count:0,at:Date.now()},current),true);assert.equal((await f.status()).inventoryCount,0);}));
test('failed claim prevents HTTP and failed receipt never returns inventory content',async()=>{for(const stage of ['claimed','acknowledged'])await fixture(single,async f=>{await f.ack(0);let calls=0;assert.match(await f.read(async()=>{calls++;return json({reminders:[{id:'a',title:'private title'}]});}),/could not be durably confirmed/);assert.equal(calls,stage==='claimed'?0:1);assert.equal((await f.receipt()).inventoryAfter.state,stage==='claimed'?'waiting':'claimed');},{beforePut:v=>{if(v.value?.inventoryAfter?.state===stage)throw Error('fault');}});});
