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
const {decodeWorkflowReceipt,readLatestWorkflowStatus,reconcileWorkflowAck,formatWorkflowStatus,WORKFLOW_RECEIPT_PREFIX,LATEST_WORKFLOW_KEY,cancelPendingWorkflowContinuation}=await import('../src/lib/offline/workflowReceipts.ts');
const {saveReviewedReminder,explicitReminderHandoff,reservedReminderHandoff,reconcileReviewedReminder,explicitReminderReconciliation}=await import('../src/lib/assistant/reminderWorkflowHandoff.ts');
const {setMeta,getMeta,getOutbox,putTasks,localTransaction,clearAccountData}=await import('../src/lib/offline/db.ts');
const current=()=>true;
const due=new Date(Date.now()+86_400_000); due.setUTCSeconds(0,0);
const suffix=`save reminder Call home at ${due.toISOString().slice(0,10)} ${due.toISOString().slice(11,16).replace(':','')} UTC`;
const single='rename DSA to Algorithms and then '+suffix,ordered='rename DSA to Algorithms and then set OS to tier A and then '+suffix;
const json=(data)=>new Response(JSON.stringify(data),{status:200});
async function fixture(command,run,options={}){const restore=installWorkflowIndexedDbModel(options),account=id(),nonce=id();try{
 const rows=[{id:'dsa',userId:account,title:'DSA',type:'DAILY',tier:'C',version:1},{id:'os',userId:account,title:'OS',type:'DAILY',tier:'C',version:2}];await setMeta(account,'userProfile',{id:account});await putTasks(account,rows);
 const plan=parseLocalWorkflow(command),targets=resolveLocalWorkflow(plan,rows),draft=await completionDrafts.saveWorkflow(account,nonce,id(),plan,targets,current);assert.ok(draft);assert.match(describeCompletionDraft(draft),/Only the saved server record is authorized/);assert.equal(await commitReviewedWorkflow(account,nonce,draft.proof,id(),current),'saved');
 const key=WORKFLOW_RECEIPT_PREFIX+draft.proof.proposalId,receipt=()=>getMeta(account,key),status=()=>readLatestWorkflowStatus(account);
 const ack=async(i,state='APPLIED')=>{const r=await receipt(),m=(await getOutbox(account)).find(m=>m.clientMutationId===r.steps[i].mutationId);assert.ok(m);await reconcileWorkflowAck(account,m,{clientMutationId:m.clientMutationId,status:state,...(state==='APPLIED'&&{data:{...rows[i],...m.payload,version:rows[i].version+1}})},()=>{});};
 const save=(request,live=current)=>saveReviewedReminder(account,nonce,live,request);
 const cancel=()=>cancelPendingWorkflowContinuation(account,nonce,current,()=>{});
 await run({account,nonce,receipt,status,ack,save,cancel,key});
 }finally{await clearAccountData(account);restore();}}
const validReply=body=>json({reminder:{id:'saved-id',title:body.title,scheduledAt:body.scheduledAt,timeZone:body.timeZone,taskId:null,repeatDays:null}});
test('absolute reminder spec is immutable, canonical and deterministic only',()=>{
 for(const q of [single,ordered]){const p=parseLocalWorkflow(q);assert.equal(p.reminderAfter.scheduledAt,due.toISOString());assert.deepEqual(parseLocalWorkflow(p.command),p);assert.equal(actionPlannerQuestion(q),null);}
 for(const tail of ['save reminder Call home at 2027-02-30 1400 UTC','save reminder Call home at 2027-01-01 2400 UTC','save reminder Call home at 2027-01-01 1260 UTC','save reminder Call home tomorrow','automatically '+suffix,suffix+' in background',suffix+' and pause music'])assert.equal(parseLocalWorkflow('rename DSA to Algorithms and then '+tail),null);
 assert.equal(backgroundActionToProposal(JSON.stringify({kind:'mixed',steps:[{kind:'rename',target:'DSA',title:'Algorithms'},{kind:'reminder_save',spec:parseLocalWorkflow(single).reminderAfter}]}),'change the name of DSA to Algorithms and then '+suffix),null);
 assert.ok(explicitReminderHandoff('save reviewed reminder'));assert.ok(reservedReminderHandoff('save reviewed reminder and pause music'));assert.ok(!explicitReminderHandoff('save reviewed reminder and pause music'));
});
test('ordered prerequisites gate exact idempotent POST; concurrent handoffs dispatch once',async()=>fixture(ordered,async f=>{
 let calls=0;const request=async(path,init)=>{calls++;assert.equal(path,'/api/assistant/reminders');assert.equal(init.method,'POST');assert.equal(init.headers['X-Karma-Account'],f.account);const body=JSON.parse(init.body);assert.deepEqual(body,{title:'Call home',scheduledAt:due.toISOString(),timeZone:'UTC',clientRequestId:(await f.receipt()).proposalId});return validReply(body);};
 assert.match(await f.save(request),/No matching/);await f.ack(0);assert.match(await f.save(request),/No matching/);assert.equal(calls,0);await f.ack(1);const results=await Promise.all([f.save(request),f.save(request)]);assert.equal(calls,1);assert.equal(results.filter(v=>v.startsWith('Saved reviewed reminder')).length,1);assert.equal((await f.receipt()).reminderAfter.reminderId,'saved-id');assert.equal((await f.status()).complete,true);assert.match(formatWorkflowStatus(await f.status()),/No Android notification scheduling or delivery is confirmed/);
}));
test('cancellation and rejected or contradictory prerequisites block writes',async()=>{
 await fixture(single,async f=>{assert.equal(await f.cancel(),'cancelled');await f.ack(0);let calls=0;assert.match(await f.save(async()=>{calls++;}),/No matching/);assert.equal(calls,0);});
 await fixture(ordered,async f=>{await f.ack(0);await f.ack(1,'REJECTED');let calls=0;assert.match(await f.save(async()=>{calls++;}),/No matching/);assert.equal(calls,0);});
 await fixture(single,async f=>{const [m]=await getOutbox(f.account);await f.ack(0);await localTransaction(f.account,['outbox'],'readwrite',tx=>{tx.objectStore('outbox').put(m);return()=>undefined;});let calls=0;assert.match(await f.save(async()=>{calls++;}),/No matching/);assert.equal(calls,0);});
});
test('lost acknowledgement, revoked session and incorrect server fields stay uncertain and are not replayed',async()=>{
 for(const mode of ['lost','revoked','wrong'])await fixture(single,async f=>{await f.ack(0);let calls=0,live=true;const request=async(_path,init)=>{calls++;const body=JSON.parse(init.body);if(mode==='lost')throw Error('lost');if(mode==='revoked')live=false;if(mode==='wrong')body.title='wrong';return validReply(body);};assert.match(await f.save(request,()=>live),/could not be durably confirmed/);assert.equal((await f.receipt()).reminderAfter.state,'claimed');assert.equal(await f.cancel(),'not_cancellable');assert.match(await f.save(request),/No matching/);assert.equal(calls,1);});
});
test('claim and receipt faults preserve the actual evidence boundary',async()=>{
 for(const stage of ['claimed','acknowledged'])await fixture(single,async f=>{await f.ack(0);let calls=0;assert.match(await f.save(async(_p,init)=>{calls++;return validReply(JSON.parse(init.body));}),/could not be durably confirmed/);assert.equal(calls,stage==='claimed'?0:1);assert.equal((await f.receipt()).reminderAfter.state,stage==='claimed'?'waiting':'claimed');},{beforePut:v=>{if(v.value?.reminderAfter?.state===stage)throw Error('fault');}});
});
test('malformed receipts and expired save deadline fail closed',async()=>fixture(single,async f=>{await f.ack(0);const r=await f.receipt();for(const bad of [{...r,readAfter:'confirmed_change'},{...r,reminderAfter:{...r.reminderAfter,spec:{...r.reminderAfter.spec,timeZone:'Asia/Kolkata'}}},{...r,reminderAfter:{...r.reminderAfter,reminderId:'unclaimed'}}])assert.equal(decodeWorkflowReceipt(bad,r.proposalId),null);await setMeta(f.account,f.key,{...r,reminderAfter:{...r.reminderAfter,expires:Date.now()-1}});let calls=0;assert.match(await f.save(async()=>{calls++;}),/No matching/);assert.equal(calls,0); }));
test('past reminder deadline does not consume a pending claim or contact server',async()=>fixture(single,async f=>{await f.ack(0);const r=await f.receipt();const past=new Date(Date.now()-60_000);past.setUTCSeconds(0,0);await setMeta(f.account,f.key,{...r,reminderAfter:{...r.reminderAfter,spec:{...r.reminderAfter.spec,scheduledAt:past.toISOString()}}});let calls=0;assert.match(await f.save(async()=>{calls++;}),/No matching/);assert.equal(calls,0);assert.equal((await f.receipt()).reminderAfter.state,'waiting');assert.equal((await f.status()).steps.at(-1).state,'blocked');}));

const recoveryReply = (r, extra = {}) => json({reminder:{id:'saved-id',clientRequestId:r.proposalId,...r.reminderAfter.spec,taskId:null,repeatDays:null,status:'PENDING_DELIVERY',...extra}});
const loseSave = async f => {await f.ack(0); assert.match(await f.save(async()=>{throw Error('lost');}),/could not be durably confirmed/);return f.receipt();};
test('exact read-only recovery confirms an original saved record without replaying POST',async()=>fixture(single,async f=>{
 const r=await loseSave(f);let calls=0;
 assert.ok(explicitReminderReconciliation('reconcile reviewed reminder'));assert.ok(reservedReminderHandoff('reconcile reviewed reminder and pause music'));assert.ok(!explicitReminderReconciliation('reconcile reviewed reminder and pause music'));
 const request=async(path,init)=>{calls++;assert.equal(path,`/api/assistant/reminders?clientRequestId=${r.proposalId}`);assert.equal(init.method,'GET');assert.equal(init.headers['X-Karma-Account'],f.account);assert.equal(init.body,undefined);return recoveryReply(r);};
 assert.match(await reconcileReviewedReminder(f.account,f.nonce,current,request),/original server save is confirmed/);
 assert.equal((await f.receipt()).reminderAfter.reminderId,'saved-id');assert.ok((await f.status()).complete);
 assert.match(await reconcileReviewedReminder(f.account,f.nonce,current,request),/No matching uncertain/);assert.equal(calls,1);
}));
test('missing, malformed, legacy-list, cancelled and mismatched evidence remain uncertain',async()=>fixture(single,async f=>{
 const r=await loseSave(f);
 const replies=[()=>new Response('',{status:404}),()=>json({reminders:[{id:'saved-id'}]}),()=>recoveryReply(r,{clientRequestId:id()}),()=>recoveryReply(r,{title:'another'}),()=>recoveryReply(r,{scheduledAt:new Date().toISOString()}),()=>recoveryReply(r,{status:'CANCELLED'}),()=>recoveryReply(r,{taskId:'other'})];
 for(const request of replies){assert.match(await reconcileReviewedReminder(f.account,f.nonce,current,async()=>request()),/remains uncertain/);assert.equal((await f.receipt()).reminderAfter.state,'claimed');}
}));
test('unadmitted and expired claims never contact the evidence endpoint',async()=>fixture(single,async f=>{
 let calls=0;const request=async()=>{calls++;return json({});};await f.ack(0);
 assert.match(await reconcileReviewedReminder(f.account,f.nonce,current,request),/No matching uncertain/);
 await f.save(async()=>{throw Error('lost');});const r=await f.receipt();const expires=Date.now()-1;
 await setMeta(f.account,f.key,{...r,reminderAfter:{...r.reminderAfter,expires,claimedAt:expires-1000}});
 assert.match(await reconcileReviewedReminder(f.account,f.nonce,current,request),/No matching uncertain/);assert.equal(calls,0);
}));
test('session change, replaced workflow and contradictory evidence fence reconciliation',async()=>{
 for(const mode of ['session','latest','outbox'])await fixture(single,async f=>{
 const m=(await getOutbox(f.account))[0],r=await loseSave(f);let live=true;
 const request=async()=>{if(mode==='session')live=false;if(mode==='latest')await setMeta(f.account,LATEST_WORKFLOW_KEY,id());if(mode==='outbox')await localTransaction(f.account,['outbox'],'readwrite',tx=>{tx.objectStore('outbox').put(m);return()=>undefined;});return recoveryReply(r);};
 assert.match(await reconcileReviewedReminder(f.account,f.nonce,()=>live,request),/remains uncertain/);assert.equal((await f.receipt()).reminderAfter.state,'claimed');
 });
});
test('concurrent reconciliation commits at most one acknowledgement',async()=>fixture(single,async f=>{
 const r=await loseSave(f);const request=async()=>recoveryReply(r);
 const result=await Promise.all([reconcileReviewedReminder(f.account,f.nonce,current,request),reconcileReviewedReminder(f.account,f.nonce,current,request)]);
 assert.equal(result.filter(s=>s.startsWith('Reconciled reviewed reminder')).length,1);assert.equal((await f.receipt()).reminderAfter.state,'acknowledged');
}));
test('reconciliation transaction failure leaves original claim uncertain',async()=>fixture(single,async f=>{
 const r=await loseSave(f);assert.match(await reconcileReviewedReminder(f.account,f.nonce,current,async()=>recoveryReply(r)),/remains uncertain/);assert.equal((await f.receipt()).reminderAfter.state,'claimed');
},{beforePut:v=>{if(v.value?.reminderAfter?.state==='acknowledged')throw Error('fault');}}));

const {scheduleReviewedReminder,reconcileReviewedReminderSchedule,explicitReminderSchedule,explicitReminderScheduleRecovery}=await import('../src/lib/assistant/reminderScheduleHandoff.ts');
const saved=async f=>{await f.ack(0);assert.match(await f.save(async(_p,init)=>validReply(JSON.parse(init.body))),/^Saved reviewed reminder/);return f.receipt();};
const allocation=()=>({deviceId:id(),notificationIds:[2001000000,2001000001]});
const scheduleRecord=(r,extra={})=>recoveryReply(r,{deliveries:[],...extra});
const schedulePort=(alloc=allocation(),run=async()=>true)=>({allocate:async()=>alloc,schedule:run});
test('scheduling is separate explicit consent, one-shot with exact server and Android evidence',async()=>fixture(single,async f=>{
 const a=allocation();let calls=0,dispatches=0;
 const port=schedulePort(a,async(input,live)=>{dispatches++;assert.ok(live());assert.equal(input.reminderId,'saved-id');assert.deepEqual(input.notificationIds,a.notificationIds);assert.equal((await f.receipt()).reminderAfter.schedule.state,'claimed');return true;});
 const request=async(path,init)=>{calls++;const r=await f.receipt();if(init.method==='GET'){assert.equal(path,`/api/assistant/reminders?clientRequestId=${r.proposalId}`);return scheduleRecord(r);}assert.equal(path,'/api/assistant/reminders/saved-id/delivery');assert.equal(r.reminderAfter.schedule.state,'accepted');assert.deepEqual(JSON.parse(init.body),{...a,notificationId:a.notificationIds[0],status:'scheduled',clientRequestId:r.proposalId});return json({recorded:true,status:'scheduled'});};
 assert.match(await scheduleReviewedReminder(f.account,f.nonce,current,port,request),/No matching/);assert.equal(calls,0);await saved(f);
 assert.ok(explicitReminderSchedule('schedule reviewed reminder'));assert.ok(explicitReminderScheduleRecovery('reconcile reviewed reminder schedule'));assert.ok(reservedReminderHandoff('schedule reviewed reminder and pause music'));assert.ok(!explicitReminderSchedule('schedule reviewed reminder and pause music'));
 const replies=await Promise.all([scheduleReviewedReminder(f.account,f.nonce,current,port,request),scheduleReviewedReminder(f.account,f.nonce,current,port,request)]);
 assert.equal(dispatches,1);assert.equal(replies.filter(s=>s.startsWith('Android accepted')).length,1);assert.equal((await f.receipt()).reminderAfter.schedule.state,'recorded');assert.match(formatWorkflowStatus(await f.status()),/Notification delivery is not confirmed/);assert.equal((await f.status()).complete,true);
}));
test('missing exact evidence, existing delivery or wrong session never admits a schedule',async()=>fixture(single,async f=>{
 const r=await saved(f);let dispatches=0;const port=schedulePort(allocation(),async()=>{dispatches++;return true;});
 for(const extra of [{status:'CANCELLED'},{status:'SCHEDULED'},{deliveries:[{}]},{deliveries:undefined},{id:'wrong'},{title:'wrong'}])assert.match(await scheduleReviewedReminder(f.account,f.nonce,current,port,async()=>scheduleRecord(r,extra)),/not verified/);
 assert.match(await scheduleReviewedReminder(f.account,id(),current,port,async()=>assert.fail()),/No matching/);assert.equal(dispatches,0);assert.equal((await f.receipt()).reminderAfter.schedule,undefined);
}));
test('claim failure prevents Android call; lost native ACK forbids replay',async()=>{
 for(const fault of [true,false])await fixture(single,async f=>{const r=await saved(f);let dispatches=0;const port=schedulePort(allocation(),async()=>{dispatches++;throw Error('lost native reply');});const request=async()=>scheduleRecord(r);await scheduleReviewedReminder(f.account,f.nonce,current,port,request);assert.equal(dispatches,fault?0:1);assert.equal((await f.receipt()).reminderAfter.schedule?.state,fault?undefined:'claimed');if(!fault){assert.match(await scheduleReviewedReminder(f.account,f.nonce,current,port,request),/No matching/);assert.match(await reconcileReviewedReminderSchedule(f.account,f.nonce,current,async()=>assert.fail()),/No matching/);assert.equal(dispatches,1);}},{beforePut:v=>{if(fault&&v.value?.reminderAfter?.schedule?.state==='claimed')throw Error('storage fault');}});
});
test('lost server receipt preserves native acceptance and read-only recovery verifies exact device IDs',async()=>fixture(single,async f=>{
 const r=await saved(f),a=allocation();let dispatches=0;const port=schedulePort(a,async()=>{dispatches++;return true;});await scheduleReviewedReminder(f.account,f.nonce,current,port,async(_p,init)=>{if(init.method==='POST')throw Error('lost');return scheduleRecord(r);});assert.equal((await f.receipt()).reminderAfter.schedule.state,'accepted');assert.equal((await f.status()).complete,false);
 for(const d of [{...a,deviceId:id(),notificationId:a.notificationIds[0],status:'scheduled'},{...a,notificationId:a.notificationIds[1],status:'scheduled'},{...a,notificationId:a.notificationIds[0],status:'cancelled'}])assert.match(await reconcileReviewedReminderSchedule(f.account,f.nonce,current,async()=>scheduleRecord(r,{status:'SCHEDULED',deliveries:[d]})),/could not be durably confirmed/);
 const result=await reconcileReviewedReminderSchedule(f.account,f.nonce,current,async(_p,init)=>{assert.equal(init.method,'GET');return scheduleRecord(r,{status:'SCHEDULED',deliveries:[{...a,notificationId:a.notificationIds[0],status:'scheduled'}]});});assert.match(result,/original Android scheduling receipt is confirmed/);assert.equal(dispatches,1);assert.equal((await f.receipt()).reminderAfter.schedule.state,'recorded');
}));
test('session and latest workflow changes before claim prevent native dispatch',async()=>{
 for(const mode of ['session','latest'])await fixture(single,async f=>{const r=await saved(f);let live=true,dispatches=0;const port={allocate:async()=>{if(mode==='session')live=false;else await setMeta(f.account,LATEST_WORKFLOW_KEY,id());return allocation();},schedule:async()=>{dispatches++;return true;}};await scheduleReviewedReminder(f.account,f.nonce,()=>live,port,async()=>scheduleRecord(r));assert.equal(dispatches,0);assert.equal((await f.receipt()).reminderAfter.schedule,undefined);});
});
test('contradictory outbox or expired deadline prevent scheduling admission',async()=>fixture(single,async f=>{
 const m=(await getOutbox(f.account))[0];const r=await saved(f);let calls=0;const port=schedulePort(allocation(),async()=>assert.fail());await localTransaction(f.account,['outbox'],'readwrite',tx=>{tx.objectStore('outbox').put(m);return()=>undefined;});assert.match(await scheduleReviewedReminder(f.account,f.nonce,current,port,async()=>{calls++;}),/No matching/);assert.equal(calls,0);assert.equal((await f.receipt()).reminderAfter.schedule,undefined);
 const past=new Date(Date.now()-60000);past.setUTCSeconds(0,0);await localTransaction(f.account,['outbox'],'readwrite',tx=>{tx.objectStore('outbox').delete(m.clientMutationId);return()=>undefined;});await setMeta(f.account,f.key,{...r,reminderAfter:{...r.reminderAfter,spec:{...r.reminderAfter.spec,scheduledAt:past.toISOString()}}});assert.match(await scheduleReviewedReminder(f.account,f.nonce,current,port,async()=>{calls++;}),/No matching/);assert.equal(calls,0);
}));
test('revocation after native dispatch and failed native acknowledgement persistence leave only a claim',async()=>{
 for(const mode of ['session','store'])await fixture(single,async f=>{const r=await saved(f);let live=true,posts=0,dispatches=0;const port=schedulePort(allocation(),async()=>{dispatches++;if(mode==='session')live=false;return true;});const result=await scheduleReviewedReminder(f.account,f.nonce,()=>live,port,async(_p,init)=>{if(init.method==='POST')posts++;return scheduleRecord(r);});assert.match(result,/could not be durably confirmed/);assert.equal(dispatches,1);assert.equal(posts,0);assert.equal((await f.receipt()).reminderAfter.schedule.state,'claimed');},{beforePut:v=>{if(mode==='store'&&v.value?.reminderAfter?.schedule?.state==='accepted')throw Error('storage fault');}});
});
test('invalid schedule identities and impossible receipt chronology fail closed',async()=>fixture(single,async f=>{
 const r=await saved(f),at=Date.now(),a=allocation(),valid={...a,state:'claimed',claimedAt:at};
 assert.ok(decodeWorkflowReceipt({...r,reminderAfter:{...r.reminderAfter,schedule:valid}},r.proposalId));
 for(const bad of [{...valid,deviceId:'bad'},{...valid,notificationIds:[1,2]},{...valid,notificationIds:[2001000000,2001000000]},{...valid,state:'accepted',acceptedAt:at-1},{...valid,state:'recorded',acceptedAt:at},{...valid,claimedAt:r.reminderAfter.expires}])assert.equal(decodeWorkflowReceipt({...r,reminderAfter:{...r.reminderAfter,schedule:bad}},r.proposalId),null);
}));
