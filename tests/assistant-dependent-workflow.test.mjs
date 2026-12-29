import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
registerHooks({resolve(specifier,context,nextResolve){if(specifier.startsWith(".")&&!specifier.endsWith(".ts")&&context.parentURL&&existsSync(fileURLToPath(new URL(`${specifier}.ts`,context.parentURL))))return nextResolve(`${specifier}.ts`,context);return nextResolve(specifier,context);}});
const {installWorkflowIndexedDbModel}=await import("./fixtures/workflow-indexeddb-model.mjs");
const {parseLocalWorkflow,resolveLocalWorkflow}=await import("../src/lib/assistant/localWorkflow.ts");
const {backgroundActionToProposal,actionPlannerQuestion}=await import("../src/lib/assistant/backgroundActionPlan.ts");
const {completionDrafts,describeCompletionDraft}=await import("../src/lib/assistant/durableCompletion.ts");
const {commitReviewedWorkflow,workflowQueuedReply}=await import("../src/lib/assistant/localWorkflowCommit.ts");
const {readLatestWorkflowStatus,reconcileWorkflowAck,verifyWorkflowPush,decodeWorkflowReceipt,WORKFLOW_RECEIPT_PREFIX}=await import("../src/lib/offline/workflowReceipts.ts");
const {getOutbox,getMeta,setMeta,putTasks,getLocalTasks,localTransaction,clearAccountData}=await import("../src/lib/offline/db.ts");
const id=()=>crypto.randomUUID();
const canonical="rename DSA to Algorithms and then set OS to tier A";
const q="Change the name of DSA to Algorithms and then raise the priority of OS to high";
const ai={kind:"workflow",steps:[{kind:"rename",target:"DSA",title:"Algorithms"},{kind:"prioritize",target:"OS",tier:"A"}]};
test("ordered intent is preserved in local and AI proof; independent workflow unchanged",()=>{
 const p=parseLocalWorkflow(canonical);assert.equal(p.sequential,true);assert.deepEqual(parseLocalWorkflow(p.command),p);assert.equal(actionPlannerQuestion(canonical),null);assert.equal(actionPlannerQuestion(q),q);assert.deepEqual(backgroundActionToProposal(JSON.stringify(ai),q),p);
 assert.equal(parseLocalWorkflow(canonical.replace("and then","and")).sequential,undefined);
 for(const r of [q+" if possible",q+" and move Maths to tomorrow",q.replace("OS","it"),q.replace("and then","then")])assert.equal(backgroundActionToProposal(JSON.stringify(ai),r),null);
 assert.equal(backgroundActionToProposal(JSON.stringify({...ai,dependsOn:[0]}),q),null);
 assert.match(workflowQueuedReply(p.command),/only after the server confirms/);
});
async function withFixture(run,command=canonical){
 const restore=installWorkflowIndexedDbModel(),account="dependency-"+id(),nonce=id();
 try{
  const rows=[{id:"a",userId:account,title:"DSA",type:"DAILY",tier:"C",version:1},{id:"b",userId:account,title:"OS",type:"BACKLOG",tier:"C",version:2}];
  await setMeta(account,"userProfile",{id:account});await putTasks(account,rows);
  const plan=parseLocalWorkflow(command),targets=resolveLocalWorkflow(plan,rows),draft=await completionDrafts.saveWorkflow(account,nonce,id(),plan,targets,()=>true);
  assert.match(describeCompletionDraft(draft),/Only the first edit will be queued/);
  assert.equal(await commitReviewedWorkflow(account,nonce,draft.proof,id(),()=>true),"saved");
  const key=WORKFLOW_RECEIPT_PREFIX+draft.proof.proposalId,receipt=()=>getMeta(account,key), initial=await receipt(), pending=await getOutbox(account),first=pending[0], second=initial.steps[1];
  assert.equal(pending.length,1);assert.equal(initial.release,"waiting");
  const state=async()=> (await readLatestWorkflowStatus(account)).steps.map(s=>s.state);
  const ack={clientMutationId:first.clientMutationId,status:"APPLIED",data:{...rows[0],title:"Algorithms",version:2}};
  const apply=(a=ack,current=()=>{})=>reconcileWorkflowAck(account,first,a,current);
  await run({account,nonce,rows,key,receipt,first,second,state,ack,apply,initial});
 }finally{await clearAccountData(account);restore();}
}
test("only first step admitted; a valid acknowledgement atomically releases second once",async()=>withFixture(async f=>{
 assert.deepEqual(await f.state(),["pending","waiting"]);assert.equal((await getLocalTasks(f.account)).find(r=>r.id==="b").tier,"C");
 await Promise.all([f.apply(),f.apply()]);assert.deepEqual(await f.state(),["applied","pending"]);const [m]=await getOutbox(f.account);assert.equal(m.clientMutationId,f.second.mutationId);assert.deepEqual(m.payload,f.second.reviewedPayload);assert.equal((await f.receipt()).release,"queued");await verifyWorkflowPush(f.account,[m],()=>{});
 await reconcileWorkflowAck(f.account,m,{clientMutationId:m.clientMutationId,status:"APPLIED",data:{...f.rows[1],tier:"A",version:3}},()=>{});assert.deepEqual(await f.state(),["applied","applied"]);assert.equal((await readLatestWorkflowStatus(f.account)).complete,true);await f.apply();assert.deepEqual(await getOutbox(f.account),[]);
}));
test("conflict, rejection and ambiguous receipt never release dependent step",async()=>{
 for(const [status,data,error,state] of [["CONFLICT",{serverTask:{version:2}},undefined,"conflict"],["REJECTED",undefined,"Denied","rejected"],["REJECTED",undefined,"Mutation ID already used with different arguments","uncertain"]])await withFixture(async f=>{
  await f.apply({clientMutationId:f.first.clientMutationId,status,data:data?{serverTask:{...f.rows[0],...data.serverTask}}:undefined,error});assert.deepEqual(await f.state(),[state,"blocked"]);assert.equal((await f.receipt()).release,"blocked");assert.ok((await getOutbox(f.account)).every(m=>m.clientMutationId!==f.second.mutationId));
 });
});
test("a fabricated second outbox row cannot be uploaded or acknowledged early",async()=>withFixture(async f=>{
 const m={...f.first,clientMutationId:f.second.mutationId,entityId:"b",payload:f.second.reviewedPayload};await localTransaction(f.account,["outbox"],"readwrite",tx=>{tx.objectStore("outbox").add(m);return()=>undefined;});await assert.rejects(verifyWorkflowPush(f.account,[m],()=>{}));await assert.rejects(reconcileWorkflowAck(f.account,m,{clientMutationId:m.clientMutationId,status:"APPLIED",data:{...f.rows[1],tier:"A",version:3}},()=>{}));assert.deepEqual(await f.state(),["pending","uncertain"]);
}));
test("stale task, duplicate title, pending mutation and tombstone block release",async()=>{
 for(const edit of [async f=>putTasks(f.account,[{...f.rows[1],version:3}]),async f=>putTasks(f.account,[{...f.rows[1],id:"duplicate"}]),async f=>localTransaction(f.account,["outbox"],"readwrite",tx=>{tx.objectStore("outbox").add({...f.first,clientMutationId:id(),workflowProposalId:undefined,entityId:"b",payload:{taskId:"b",tier:"S"}});return()=>undefined;}),async f=>setMeta(f.account,"deleted:b",true)])await withFixture(async f=>{await edit(f);await f.apply();assert.deepEqual(await f.state(),["applied","blocked"]);assert.ok((await getOutbox(f.account)).every(m=>m.clientMutationId!==f.second.mutationId));});
});
test("failed dependent insert rolls back acknowledgement, task and receipt; retry is safe",async()=>withFixture(async f=>{
 const add=IDBObjectStore.prototype.add;IDBObjectStore.prototype.add=function(...args){if(this.name==="outbox"&&args[0].clientMutationId===f.second.mutationId)throw Error("Injected");return add.apply(this,args);};try{await assert.rejects(f.apply());}finally{IDBObjectStore.prototype.add=add;}
 assert.deepEqual(await f.state(),["pending","waiting"]);assert.equal((await getLocalTasks(f.account)).find(r=>r.id==="a").title,"DSA");assert.equal((await getOutbox(f.account))[0].clientMutationId,f.first.clientMutationId);await f.apply();assert.deepEqual(await f.state(),["applied","pending"]);
}));
test("lost or invalid acknowledgement and revoked runtime cannot release second",async()=>withFixture(async f=>{
 await assert.rejects(f.apply({...f.ack,data:{...f.ack.data,title:"Wrong"}}));let calls=0;await assert.rejects(f.apply(f.ack,()=>{if(++calls===3)throw Error("revoked");}));assert.deepEqual(await f.state(),["pending","waiting"]);assert.equal((await getOutbox(f.account)).length,1);
}));
test("delayed rescheduling uses pinned date; malformed dependency evidence rejected",async()=>withFixture(async f=>{
 const pinned=f.second.reviewedPayload.scheduledDate;const now=Date.now;try{Date.now=()=>now()+86400000;await f.apply();}finally{Date.now=now;}
 assert.equal((await getOutbox(f.account))[0].payload.scheduledDate,pinned);
 for(const malformed of [{...f.initial,release:"queued"},{...f.initial,release:"blocked"},{...f.initial,dependency:undefined},{...f.initial,steps:[f.initial.steps[0],{...f.second,outcome:{status:"applied",version:3}}]}])assert.equal(decodeWorkflowReceipt(malformed,f.initial.proposalId),null);
},"rename DSA to Algorithms and then move OS to tomorrow"));

const {cancelPendingWorkflowContinuation}=await import('../src/lib/offline/workflowReceipts.ts');
test('cancel before first acknowledgement preserves first mutation and prevents second admission',async()=>withFixture(async f=>{
 const cancel=()=>cancelPendingWorkflowContinuation(f.account,id(),()=>true,()=>{});
 assert.equal(await cancel(),'cancelled'); assert.deepEqual(await f.state(),['pending','cancelled']);
 assert.equal(await cancel(),'already_cancelled'); await verifyWorkflowPush(f.account,[f.first],()=>{});
 await Promise.all([f.apply(),f.apply()]); assert.deepEqual(await f.state(),['applied','cancelled']);
 assert.equal((await f.receipt()).release,'cancelled'); assert.deepEqual(await getOutbox(f.account),[]);
 assert.equal((await getLocalTasks(f.account)).find(r=>r.id==='b').tier,'C');
}));
test('first rejection remains authoritative after cancellation; no dependent admission',async()=>withFixture(async f=>{
 assert.equal(await cancelPendingWorkflowContinuation(f.account,id(),()=>true,()=>{}),'cancelled');
 await f.apply({clientMutationId:f.first.clientMutationId,status:'REJECTED',error:'Denied'});
 assert.deepEqual(await f.state(),['rejected','cancelled']); assert.equal((await getOutbox(f.account)).length,1);
}));
test('acknowledgement versus cancellation serializes without undoing queued work',async()=>withFixture(async f=>{
 const [,outcome]=await Promise.all([f.apply(),cancelPendingWorkflowContinuation(f.account,id(),()=>true,()=>{})]);
 const receipt=await f.receipt(); assert.ok(['queued','cancelled'].includes(receipt.release));
 assert.equal(outcome,receipt.release==='queued'?'not_cancellable':'cancelled');
 assert.equal((await getOutbox(f.account)).length,receipt.release==='queued'?1:0);
 if(receipt.release==='queued') assert.equal(await cancelPendingWorkflowContinuation(f.account,id(),()=>true,()=>{}),'not_cancellable');
}));
test('cancellation rejects contradictory outbox evidence and revoked ownership',async()=>withFixture(async f=>{
 const cancel=(current=()=>true,writable=()=>{})=>cancelPendingWorkflowContinuation(f.account,id(),current,writable);
 assert.equal(await cancel(()=>false),'unverified');assert.equal(await cancel(()=>true,()=>{throw Error('revoked');}),'unverified');
 await localTransaction(f.account,['outbox'],'readwrite',tx=>{tx.objectStore('outbox').add({...f.first,clientMutationId:f.second.mutationId,entityId:'b',payload:f.second.reviewedPayload});return()=>undefined;});
 assert.equal(await cancel(),'unverified');assert.equal((await f.receipt()).release,'waiting');
}));

const {claimDeviceWorkflow}=await import('../src/lib/assistant/deviceWorkflowAdmission.ts');
const {continueReviewedAudio}=await import('../src/lib/assistant/audioWorkflowHandoff.ts');
const {executeAccountFocus,executeAlarmFencedFocus,inspectAutomaticFocus}=await import('../src/lib/assistant/focusAuthority.ts');
const {inspectWorkerAutomaticFocus,executeWorkerAutomaticFocus}=await import('../src/lib/assistant/workerAutomaticFocus.ts');
const {createHash}=await import('node:crypto');
const readChain=canonical+' and then report the confirmed changes';
const focusChain=canonical+' and then automatically start focus for 25 minutes in background';
const audioChain=canonical+' and then pause music';
async function secondAck(f,status='APPLIED') {
 const m=(await getOutbox(f.account)).find(m=>m.clientMutationId===f.second.mutationId);assert.ok(m);
 await reconcileWorkflowAck(f.account,m,{clientMutationId:m.clientMutationId,status,...(status==='APPLIED'&&{data:{...f.rows[1],tier:'A',version:3}})},()=>{});
}
test('ordered mixed plans preserve literal ordering and permissions in deterministic and AI paths',()=>{
 const tails=[['report the confirmed changes',{kind:'confirmed_change'}],['automatically start focus for 25 minutes in background',{kind:'focus_start',minutes:25,mode:'background'}],['pause music',{kind:'audio_pause'}]];
 for(const [tail,terminal] of tails){const command=canonical+' and then '+tail, request=q+' and then '+tail, plan=parseLocalWorkflow(command), model={kind:'mixed',steps:[...ai.steps,terminal]};assert.equal(plan.sequential,true);assert.deepEqual(parseLocalWorkflow(plan.command),plan);assert.equal(actionPlannerQuestion(command),null);assert.equal(actionPlannerQuestion(request),request);assert.deepEqual(backgroundActionToProposal(JSON.stringify(model),request),plan);assert.equal(backgroundActionToProposal(JSON.stringify({...model,dependsOn:[0]}),request),null);assert.equal(backgroundActionToProposal(JSON.stringify({...model,steps:[...model.steps].reverse()}),request),null);assert.match(workflowQueuedReply(plan.command),/first reviewed edit was queued/);}
 for(const invalid of [canonical+' and then report the confirmed change',canonical+' and then set Maths to tier S and then pause music',canonical+' and then start focus for 25 minutes in background',canonical+' and then pause music and then start focus for 25 minutes'])assert.equal(parseLocalWorkflow(invalid),null);
});
test('ordered historical read waits for both ACKs and duplicate ACK does not re-admit step',async()=>withFixture(async f=>{
 assert.deepEqual(await f.state(),['pending','waiting','waiting']);await Promise.all([f.apply(),f.apply()]);assert.deepEqual(await f.state(),['applied','pending','waiting']);assert.equal((await readLatestWorkflowStatus(f.account)).confirmedChange,undefined);await secondAck(f);assert.equal((await readLatestWorkflowStatus(f.account)).confirmedChange,'DSA: Title: Algorithms; OS: Priority: tier A');await f.apply();assert.deepEqual(await getOutbox(f.account),[]);
},readChain));
test('ordered device continuation blocked by failed prerequisite or stale reviewed second target',async()=>{
 for(const stale of [false,true])await withFixture(async f=>{if(stale){await putTasks(f.account,[{...f.rows[1],version:3}]);await f.apply();}else{await f.apply();await secondAck(f,'REJECTED');}assert.deepEqual(await f.state(),['applied',stale?'blocked':'rejected','blocked']);assert.equal(await claimDeviceWorkflow(f.account,{kind:'focus',nonce:f.nonce,minutes:25},()=>true),null);assert.equal(await inspectAutomaticFocus(f.account,f.nonce,()=>true,Date.now,true),null);},focusChain);
});
test('ordered background Focus starts only after second ACK and commits once',async()=>withFixture(async f=>{
 const port={reserve:async()=>id(),recover:async()=>null,finish:async(t,d)=>({token:t,deadline:d,status:d?'scheduled':'cancelled'}),repair:async()=>null};assert.equal((await executeAlarmFencedFocus(f.account,{kind:'set-focus-cue',mode:'persistent',enabled:true},()=>true,port)).ok,true);
 const scope=createHash('sha256').update(`${f.account}\0${f.nonce}`).digest('hex'),storage={getItem:k=>({'karma.mobile.account':f.account,'karma-wake-session-v1':f.nonce}[k]??null)},snapshot=async()=>({userProfile:{id:f.account},tasks:f.rows});
 const inspect=()=>inspectWorkerAutomaticFocus(scope,storage,snapshot,()=>true);assert.equal(await inspect(),null);await f.apply();assert.equal(await inspect(),null);await secondAck(f);const proof=await inspect();assert.ok(proof);const execute=()=>executeWorkerAutomaticFocus(scope,proof,storage,snapshot,{account:f.account,current:()=>true,alarmPort:()=>port});const results=await Promise.all([execute(),execute()]);assert.equal(results.filter(r=>r.status==='automatic_focus_started').length,1);assert.equal((await executeAccountFocus(f.account,{kind:'status'},()=>true)).state.state,'running');assert.equal((await readLatestWorkflowStatus(f.account)).complete,true);
},focusChain));
test('ordered audio handoff remains one-shot after both ACKs',async()=>withFixture(async f=>{
 let calls=0;const go=()=>continueReviewedAudio(f.account,f.nonce,()=>true,async()=>{calls++;return {success:true,state:{playing:false}};});await go();await f.apply();await go();assert.equal(calls,0);await secondAck(f);await Promise.all([go(),go()]);assert.equal(calls,1);assert.equal((await readLatestWorkflowStatus(f.account)).complete,true);
},audioChain));
test('cancellation revokes entire unadmitted ordered suffix, or only terminal after second admission',async()=>{
 for(const command of [readChain,focusChain,audioChain])await withFixture(async f=>{if(command!==readChain)assert.equal(await cancelPendingWorkflowContinuation(f.account,id(),()=>true,()=>{}),'unverified');assert.equal(await cancelPendingWorkflowContinuation(f.account,f.nonce,()=>true,()=>{}),'cancelled');await f.apply();assert.deepEqual(await f.state(),['applied','cancelled',command===readChain?'blocked':'cancelled']);assert.deepEqual(await getOutbox(f.account),[]);assert.equal((await readLatestWorkflowStatus(f.account)).complete,false);},command);
 await withFixture(async f=>{await f.apply();assert.equal(await cancelPendingWorkflowContinuation(f.account,f.nonce,()=>true,()=>{}),'cancelled');assert.equal((await f.receipt()).release,'queued');await secondAck(f);assert.deepEqual(await f.state(),['applied','applied','cancelled']);assert.equal(await claimDeviceWorkflow(f.account,{kind:'audio',nonce:f.nonce},()=>true),null);},audioChain);
});

test('an acknowledgement received under another account cannot release a dependent edit',async()=>withFixture(async f=>{
 const other=f.account+'-other';
 try {
  await assert.rejects(reconcileWorkflowAck(other,f.first,f.ack,()=>{}));
  assert.deepEqual(await f.state(),['pending','waiting']);
  assert.equal((await getOutbox(f.account)).length,1);
  assert.equal((await getOutbox(other)).length,0);
 } finally { await clearAccountData(other); }
}));
