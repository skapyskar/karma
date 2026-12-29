import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { registerHooks } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
registerHooks({resolve(s,c,n){if(s.startsWith('.')&&!s.endsWith('.ts')&&c.parentURL&&existsSync(fileURLToPath(new URL(`${s}.ts`,c.parentURL))))return n(`${s}.ts`,c);return n(s,c);}});
const {installWorkflowIndexedDbModel}=await import('./fixtures/workflow-indexeddb-model.mjs');
const {parseLocalWorkflow,resolveLocalWorkflow,localWorkflowCandidate}=await import('../src/lib/assistant/localWorkflow.ts');
const {completionDrafts,describeCompletionDraft}=await import('../src/lib/assistant/durableCompletion.ts');
const {commitReviewedWorkflow,workflowQueuedReply}=await import('../src/lib/assistant/localWorkflowCommit.ts');
const {executeAccountFocus,ACCOUNT_FOCUS_KEY,accountFocusCueKey}=await import('../src/lib/assistant/focusAuthority.ts');
const {claimFocusHandoff,recordFocusStart,continueReviewedFocus,reviewedFocusRequest,reservedFocusHandoff}=await import('../src/lib/assistant/focusWorkflowHandoff.ts');
const {readLatestWorkflowStatus,formatWorkflowStatus,reconcileWorkflowAck,decodeWorkflowReceipt,WORKFLOW_RECEIPT_PREFIX,LATEST_WORKFLOW_KEY}=await import('../src/lib/offline/workflowReceipts.ts');
const {executeWorkerRead}=await import('../src/lib/assistant/workerReadCommand.ts');
const {setMeta,getMeta,getOutbox,putTasks,clearAccountData}=await import('../src/lib/offline/db.ts');
const command='rename DSA to Algorithms and then start focus for 25 minutes';
const id=()=>randomUUID();
async function fixture(run, options, input=command){const restore=installWorkflowIndexedDbModel(options),account=id(),nonce=id();try {
 const row={id:'a',userId:account,title:'DSA',type:'DAILY',tier:'C',version:1};await setMeta(account,'userProfile',{id:account});await putTasks(account,[row]);
 const plan=parseLocalWorkflow(input), targets=resolveLocalWorkflow(plan,[row]);const draft=await completionDrafts.saveWorkflow(account,nonce,id(),plan,targets,()=>true);assert.ok(draft);assert.match(describeCompletionDraft(draft),plan.automaticFocus?/automatically start an unlinked/:/fresh explicit command/);
 assert.equal(await commitReviewedWorkflow(account,nonce,draft.proof,id(),()=>true),'saved');const [m]=await getOutbox(account);const key=WORKFLOW_RECEIPT_PREFIX+draft.proof.proposalId;
 const apply=(status='APPLIED')=>reconcileWorkflowAck(account,m,{clientMutationId:m.clientMutationId,status,data:status==='APPLIED'?{...row,title:'Algorithms',version:2}:{serverTask:{...row,version:2}}},()=>{});
 await run({account,nonce,key,row,m,apply,claim:(minutes=25,n=nonce,current=()=>true)=>claimFocusHandoff(account,n,minutes,current),status:()=>readLatestWorkflowStatus(account),receipt:()=>getMeta(account,key)});
 }finally{await clearAccountData(account);restore();}}
test('strict bounded edit + Focus grammar and continuation syntax',()=>{const p=parseLocalWorkflow(command);assert.equal(p.focusAfter,25);assert.equal(p.steps.length,1);assert.deepEqual(parseLocalWorkflow(p.command),p);assert.match(workflowQueuedReply(p.command),/No timer has started/);for(const suffix of ['0 minutes','181 minutes','25 minutes on OS','25 minutes and delete OS','025 minutes']){const input='rename DSA to Algorithms and then start focus for '+suffix;assert.equal(parseLocalWorkflow(input),null);assert.ok(localWorkflowCandidate(input));}assert.equal(reviewedFocusRequest('start reviewed focus for 25 minutes'),25);assert.equal(reviewedFocusRequest('start reviewed focus for 25 minutes and delete OS'),null);assert.ok(reservedFocusHandoff('start reviewed focus for 25 minutes and delete OS'));});
test('prerequisite, nonce, duration and one-shot concurrent claim are fenced',async()=>fixture(async f=>{assert.equal(await f.claim(),null);assert.deepEqual((await f.status()).steps.map(s=>s.state),['pending','waiting']);await f.apply();assert.equal((await f.status()).steps[1].state,'ready');assert.match(formatWorkflowStatus(await f.status()),/type start reviewed focus for 25 minutes/);assert.equal(await f.claim(26),null);assert.equal(await f.claim(25,id()),null);assert.equal(await f.claim(25,f.nonce,()=>false),null);const results=await Promise.all([f.claim(),f.claim()]);assert.equal(results.filter(Boolean).length,1);assert.equal((await f.status()).steps[1].state,'uncertain');assert.equal(await f.claim(),null);const receipt=results.find(Boolean);assert.equal(await recordFocusStart(f.account,receipt,Date.now(),()=>true),true);assert.equal(await recordFocusStart(f.account,receipt,Date.now(),()=>true),false);assert.equal((await f.status()).complete,true);assert.match(formatWorkflowStatus(await f.status()),/historical start acknowledgement/);}));
test('conflict or expired handoff cannot start',async()=>{await fixture(async f=>{await f.apply('CONFLICT');assert.equal(await f.claim(),null);assert.equal((await f.status()).steps[1].state,'blocked');});await fixture(async f=>{await f.apply();const r=await f.receipt();await setMeta(f.account,f.key,{...r,focusAfter:{...r.focusAfter,expires:Date.now()-1}});assert.equal(await f.claim(),null);assert.equal((await f.status()).steps[1].state,'blocked');});});
test('failed timer persistence remains uncertain and is never replayed',async()=>{let writes=0;await fixture(async f=>{await f.apply();globalThis.window={localStorage:{removeItem(){}},dispatchEvent(){assert.fail('no projection');}};try{assert.match(await continueReviewedFocus(f.account,f.nonce,25,()=>true),/could not be durably confirmed/);assert.equal((await f.status()).complete,false);assert.equal((await f.status()).steps[1].state,'uncertain');assert.match(await continueReviewedFocus(f.account,f.nonce,25,()=>true),/No matching ready/);assert.equal(writes,1);}finally{delete globalThis.window;}},{beforePut(row){if(row.key===ACCOUNT_FOCUS_KEY){writes++;throw Error('quota');}}});});
test('headless foreground start records account-scoped evidence without a mounted listener',async()=>fixture(async f=>{await f.apply();let calls=0,startedAt;globalThis.window={localStorage:{removeItem(){}},dispatchEvent(event){calls++;assert.equal(event.detail.account,f.account);assert.equal(event.detail.minutes,25);startedAt=event.detail.startedAt;throw Error('projection unavailable');}};try{assert.match(await continueReviewedFocus(f.account,f.nonce,25,()=>true),/acknowledged and recorded/);assert.equal((await f.status()).complete,true);const saved=await getMeta(f.account,ACCOUNT_FOCUS_KEY);assert.equal(saved.account,f.account);assert.equal(JSON.parse(saved.snapshot).endsAt,startedAt+1500000);await continueReviewedFocus(f.account,f.nonce,25,()=>true);assert.equal(calls,1);}finally{delete globalThis.window;}}));
test('background continuation is read-only and malformed device receipts fail closed',async()=>fixture(async f=>{await f.apply();const scope=createHash('sha256').update(`${f.account}\0${f.nonce}`).digest('hex'), storage={getItem:k=>k==='karma.mobile.account'?f.account:k==='karma-wake-session-v1'?f.nonce:null};const deny=async()=>assert.fail('no effect');const ports={readSnapshot:async()=>({userProfile:{id:f.account},tasks:[f.row]}),readWorkflowStatus:readLatestWorkflowStatus,readSync:deny,readOutbox:deny};const result=await executeWorkerRead(scope,'start reviewed focus for 25 minutes',storage,ports);assert.equal(result.status,'read_complete');assert.match(result.text,/foreground Android app/);assert.equal((await f.status()).steps[1].state,'ready');const r=await f.receipt();for(const bad of [{...r,focusAfter:{...r.focusAfter,minutes:181}},{...r,focusAfter:{...r.focusAfter,state:'started'}},{...r,readAfter:'confirmed_change'}])assert.equal(decodeWorkflowReceipt(bad,r.proposalId),null);}));
test('mounted timer persistence refuses paused/running state, stale storage and failed writes',async()=>{
 const {persistReviewedFocusStart}=await import('../src/lib/assistant/focusSession.ts');const now=Date.now(),idle={durationSeconds:1500,remainingSeconds:1500,endsAt:null,paused:false};let saved=null;
 const storage={getItem:()=>saved,setItem:(_k,value)=>{saved=value;}};assert.equal(persistReviewedFocusStart(storage,'key',{...idle,paused:true},25,now),null);assert.equal(saved,null);
 assert.equal(persistReviewedFocusStart({...storage,setItem:()=>{}},'key',idle,25,now),null);assert.equal(saved,null);
 assert.equal(persistReviewedFocusStart({...storage,setItem:()=>{throw Error('quota');}},'key',idle,25,now),null);
 const next=persistReviewedFocusStart(storage,'key',idle,25,now);assert.equal(next.endsAt,now+1500000);assert.equal(next.taskId,null);assert.deepEqual(JSON.parse(saved),next);
 assert.equal(persistReviewedFocusStart(storage,'key',idle,25,now+1),null);assert.deepEqual(JSON.parse(saved),next);
 saved='invalid';assert.equal(persistReviewedFocusStart(storage,'key',idle,25,now),null);
});

const {inspectWorkerReviewedFocus,executeWorkerReviewedFocus}=await import('../src/lib/assistant/workerFocusCommand.ts');
const {BACKGROUND_CHAT_KEY,BACKGROUND_EFFECT_RECEIPT_PREFIX,readBackgroundInbox}=await import('../src/lib/assistant/backgroundChatJournal.ts');
const handoffCommand='start reviewed focus for 25 minutes';
function worker(f){
 const values=new Map([['karma.mobile.account',f.account],['karma-wake-session-v1',f.nonce]]);
 const storage={getItem:k=>values.get(k)??null}, scope=createHash('sha256').update(`${f.account}\0${f.nonce}`).digest('hex');
 const snapshot=async()=>({userProfile:{id:f.account},tasks:[f.row]}), auth={account:f.account,current:()=>true};
 const proof='focus-handoff:'+f.key.slice(WORKFLOW_RECEIPT_PREFIX.length);
 return {values,storage,auth,proof,inspect:(text=handoffCommand,clock=Date.now)=>inspectWorkerReviewedFocus(scope,text,storage,snapshot,clock),
  execute:(text=handoffCommand,turn=id(),answer=proof,authorization=auth,clock=Date.now)=>executeWorkerReviewedFocus(scope,text,turn,f.nonce,answer,storage,snapshot,authorization,clock),
  timer:()=>executeAccountFocus(f.account,{kind:'status'},()=>true)};
}
test('read-only preflight requires confirmed prerequisite and exact reviewed duration, without writing chat or timer',async()=>fixture(async f=>{
 const w=worker(f);assert.equal((await w.inspect()).status,'command_failed');await f.apply();
 assert.equal((await w.inspect('start reviewed focus for 26 minutes')).status,'command_failed');
 assert.equal((await w.inspect('start reviewed focus for 25 minutes and stop music')).status,'command_failed');
 const candidate=await w.inspect();assert.deepEqual(candidate,{status:'create_candidate',focusHandoffId:f.key.slice(WORKFLOW_RECEIPT_PREFIX.length)});
 assert.equal((await f.receipt()).focusAfter.state,'waiting');assert.equal((await w.timer()).state.state,'idle');assert.equal((await readBackgroundInbox(f.account)).pending.length,0);
}));
test('background continuation commits timer, workflow evidence, chat and turn receipt together',async()=>fixture(async f=>{
 await f.apply();const w=worker(f), turn=id(), outcome=await w.execute(handoffCommand,turn);
 assert.equal(outcome.status,'create_complete');assert.match(outcome.text,/acknowledged and recorded/);
 const receipt=await f.receipt();assert.equal(receipt.focusAfter.state,'started');assert.equal(receipt.focusAfter.startedAt,receipt.focusAfter.claimedAt);
 const timer=await w.timer();assert.equal(timer.session.endsAt,receipt.focusAfter.startedAt+1500000);assert.equal(timer.state.state,'running');assert.equal(timer.state.taskId,null);
 const chat=(await readBackgroundInbox(f.account)).pending;assert.equal(chat.length,1);assert.equal(chat[0].id,turn);assert.equal(chat[0].backgroundSessionId,f.nonce);
 assert.equal(await getMeta(f.account,BACKGROUND_EFFECT_RECEIPT_PREFIX+turn),true);assert.equal((await f.status()).complete,true);assert.deepEqual(await getOutbox(f.account),[]);
 assert.equal((await w.execute(handoffCommand,turn)).status,'duplicate');await executeAccountFocus(f.account,{kind:'stop'},()=>true);
 assert.equal((await w.execute()).status,'command_failed');assert.equal((await w.timer()).state.state,'idle');
}));
test('native round trip cannot retarget a newer same-duration workflow or accept missing/foreign proof',async()=>fixture(async f=>{
 await f.apply();const w=worker(f);assert.equal((await w.inspect()).status,'create_candidate');
 assert.equal((await w.execute(handoffCommand,id(),'')).status,'command_failed');assert.equal((await w.execute(handoffCommand,id(),'focus-handoff:'+id())).status,'command_failed');
 const original=await f.receipt(), replacement=id();await setMeta(f.account,WORKFLOW_RECEIPT_PREFIX+replacement,{...original,proposalId:replacement});await setMeta(f.account,LATEST_WORKFLOW_KEY,replacement);
 assert.equal((await w.execute()).status,'command_failed');assert.equal((await w.timer()).state.state,'idle');assert.equal((await f.receipt()).focusAfter.state,'waiting');
 assert.equal((await w.inspect()).focusHandoffId,replacement);
}));
test('conflict, expired review, changed session, native revocation and enabled cue block background continuation',async()=>{
 await fixture(async f=>{await f.apply('CONFLICT');const w=worker(f);assert.equal((await w.inspect()).status,'command_failed');assert.equal((await w.execute()).status,'command_failed');});
 await fixture(async f=>{await f.apply();const w=worker(f), receipt=await f.receipt();assert.equal((await w.inspect(handoffCommand,()=>receipt.focusAfter.expires)).status,'command_failed');assert.equal((await w.execute(handoffCommand,id(),w.proof,w.auth,()=>receipt.focusAfter.expires)).status,'command_failed');
  assert.equal((await w.execute(handoffCommand,id(),w.proof,{account:'other',current:()=>true})).status,'binding_mismatch');let n=0;assert.equal((await w.execute(handoffCommand,id(),w.proof,{account:f.account,current:()=>++n<5})).status,'binding_mismatch');
  w.values.set(accountFocusCueKey(f.account,'karma-focus-end-notification-v1'),'true');assert.match((await w.inspect()).text,/cues are enabled/);assert.match((await w.execute()).text,/cues are enabled/);w.values.delete(accountFocusCueKey(f.account,'karma-focus-end-notification-v1'));
  w.values.set('karma-wake-session-v1',id());assert.equal((await w.execute()).status,'binding_mismatch');assert.equal((await w.timer()).state.state,'idle');assert.equal((await f.receipt()).focusAfter.state,'waiting');
 });
});
test('foreground claims and background continuations serialize; a foreground claim blocks automatic replay',async()=>fixture(async f=>{
 await f.apply();const w=worker(f);const [claim,result]=await Promise.all([f.claim(),w.execute()]);assert.equal(Number(!!claim)+Number(result.status==='create_complete'),1);
 if(claim){assert.equal((await f.receipt()).focusAfter.state,'claimed');assert.equal((await w.timer()).state.state,'idle');}else{assert.equal((await f.receipt()).focusAfter.state,'started');assert.equal((await w.timer()).state.state,'running');}
}));
test('concurrent background continuation commands can start only once; existing timer leaves review waiting',async()=>fixture(async f=>{
 await f.apply();const w=worker(f);await executeAccountFocus(f.account,{kind:'start',minutes:45},()=>true);assert.equal((await w.execute()).status,'command_failed');assert.equal((await f.receipt()).focusAfter.state,'waiting');assert.equal((await w.timer()).state.durationSeconds,2700);await executeAccountFocus(f.account,{kind:'stop'},()=>true);
 const results=await Promise.all([w.execute(),w.execute()]);assert.equal(results.filter(r=>r.status==='create_complete').length,1);assert.equal((await readBackgroundInbox(f.account)).pending.length,1);assert.equal((await f.status()).complete,true);
}));
test('timer, workflow receipt or chat storage failure rolls back all four local effects',async()=>{
 for(const kind of ['timer','workflow','chat']){let fail=false;await fixture(async f=>{
  await f.apply();const w=worker(f),turn=id();fail=true;assert.equal((await w.execute(handoffCommand,turn)).status,'command_failed');assert.equal((await f.receipt()).focusAfter.state,'waiting');assert.equal((await w.timer()).state.state,'idle');assert.equal((await readBackgroundInbox(f.account)).pending.length,0);assert.equal(await getMeta(f.account,BACKGROUND_EFFECT_RECEIPT_PREFIX+turn),null);
  fail=false;assert.equal((await w.execute(handoffCommand,turn)).status,'create_complete');
 },{beforePut(row){if(fail&&(kind==='timer'&&row.key===ACCOUNT_FOCUS_KEY||kind==='workflow'&&row.key.startsWith(WORKFLOW_RECEIPT_PREFIX)||kind==='chat'&&row.key===BACKGROUND_CHAT_KEY))throw Error('quota');}});}
});
test('native handoff routing carries the pinned ID only after classification, without opening a separate mutation path',()=>{
 const read=p=>readFileSync(new URL(`../${p}`,import.meta.url),'utf8');const worker=read('mobile/novaWorker.ts'),native=read('android/app/src/main/java/com/karma/app/NovaBackgroundCommandDispatcher.java'),host=read('android/app/src/main/java/com/karma/app/NovaWorkerHost.java');
 assert.match(worker,/if \(reservedFocusHandoff\(transcript\)\) \{[\s\S]*?mode === "dispatch_read"\) return inspectWorkerReviewedFocus/);
 assert.match(worker,/executeWorkerReviewedFocus\(scope,transcript,turnId,conversationId,answer/);
 assert.match(native,/focusHandoffProof = read.text/);assert.match(native,/authorizer.authorize[\s\S]*?grant, valid, focusHandoffProof, reply/);assert.match(host,/"focus-handoff:" \+ handoffId/);
});

test('reviewed background handoff uses the migrated native alarm authority with cues enabled',async()=>fixture(async f=>{
 await f.apply();const w=worker(f),{executeAlarmFencedFocus}=await import('../src/lib/assistant/focusAuthority.ts');
 let reserved=null,scheduled=null;
 const port={reserve:async()=>{reserved=id();return reserved;},recover:async()=>null,
  finish:async(token,deadline)=>{assert.equal(token,reserved);scheduled=deadline;return deadline?'SCHEDULED':'CANCELLED';},repair:async()=>'STALE'};
 w.values.set(accountFocusCueKey(f.account,'karma-focus-end-notification-v1'),'true');
 const auth={...w.auth,alarmPort:()=>port};
 assert.equal((await w.execute(handoffCommand,id(),w.proof,auth)).status,'command_failed');
 assert.equal((await executeAlarmFencedFocus(f.account,{kind:'set-focus-cue',mode:'persistent',enabled:true},()=>true,port)).ok,true);
 assert.equal((await w.execute(handoffCommand,id(),w.proof,auth)).status,'create_complete');
 assert.equal((await f.receipt()).focusAfter.state,'started');assert.equal(scheduled,(await w.timer()).session.endsAt);
}));


const automaticCommand='rename DSA to Algorithms and then automatically start focus for 25 minutes';
const {continueAutomaticFocus,createAutomaticFocusTrigger}=await import('../src/lib/assistant/automaticFocus.ts');
const {executeAlarmFencedFocus,inspectAutomaticFocus}=await import('../src/lib/assistant/focusAuthority.ts');
function automaticPort(){let reserved=null;const calls=[];return {calls,reserve:async()=>{if(reserved)return null;reserved=id();return reserved;},recover:async()=>null,
 finish:async(token,deadline)=>{assert.equal(token,reserved);calls.push(deadline);reserved=null;return deadline?'SCHEDULED':'CANCELLED';},repair:async()=> 'STALE'};}
function auto(f,port,current=()=>true,clock=Date.now){return continueAutomaticFocus(f.account,f.nonce,current,(account,cmd,valid,reviewed)=>executeAlarmFencedFocus(account,cmd,valid,port,clock,undefined,reviewed),clock);}
test('automatic workflow requires exact opt-in, immutable review and server acknowledgement',async()=>{
 const parsed=parseLocalWorkflow(automaticCommand);assert.equal(parsed.automaticFocus,true);assert.deepEqual(parseLocalWorkflow(parsed.command),parsed);assert.equal(parseLocalWorkflow(command).automaticFocus,undefined);assert.match(workflowQueuedReply(parsed.command),/may start automatically/);
 for(const text of ['rename DSA to Algorithms and then automatically start focus for 181 minutes','rename DSA to Algorithms and then automatically start focus for 25 minutes and delete OS','rename DSA to Algorithms then automatically start focus for 25 minutes']){assert.ok(localWorkflowCandidate(text));assert.equal(parseLocalWorkflow(text),null);}
 await fixture(async f=>{await f.apply();assert.equal(await auto(f,automaticPort()),null);assert.equal((await f.receipt()).focusAfter.automatic,undefined);});
 await fixture(async f=>{const port=automaticPort();assert.equal((await f.receipt()).focusAfter.automatic,true);assert.equal(await auto(f,port),null);assert.deepEqual(port.calls,[]);await f.apply();assert.equal((await inspectAutomaticFocus(f.account,f.nonce,()=>true)).proposalId,f.key.slice(WORKFLOW_RECEIPT_PREFIX.length));assert.match(formatWorkflowStatus(await f.status()),/Automatic start is eligible/);},undefined,automaticCommand);
});
test('automatic execution commits exact timer and workflow together, preserves cue, never invents a chat turn or replays',async()=>fixture(async f=>{
 const port=automaticPort();await executeAlarmFencedFocus(f.account,{kind:'set-focus-cue',mode:'persistent',enabled:true},()=>true,port);await f.apply();
 const [a,b]=await Promise.all([auto(f,port),auto(f,port)]);assert.equal([a,b].filter(r=>r?.ok).length,1);const receipt=await f.receipt(),timer=await executeAccountFocus(f.account,{kind:'status'},()=>true);
 assert.equal(receipt.focusAfter.state,'started');assert.equal(timer.session.endsAt,receipt.focusAfter.startedAt+1500000);assert.equal(timer.state.taskId,null);assert.equal(port.calls.at(-1),timer.session.endsAt);assert.equal((await readBackgroundInbox(f.account)).pending.length,0);
 await executeAlarmFencedFocus(f.account,{kind:'stop'},()=>true,port);assert.equal(await auto(f,port),null);assert.equal((await executeAccountFocus(f.account,{kind:'status'},()=>true)).state.state,'idle');
},undefined,automaticCommand));
test('existing running or paused timer permanently blocks automatic start, but preserves manual handoff',async()=>{
 for(const paused of [false,true]) await fixture(async f=>{const port=automaticPort();await executeAlarmFencedFocus(f.account,{kind:'start',minutes:45},()=>true,port);if(paused)await executeAlarmFencedFocus(f.account,{kind:'pause'},()=>true,port);await f.apply();const result=await auto(f,port);assert.equal(result.ok,false);assert.equal((await f.receipt()).focusAfter.autoBlocked,true);assert.equal((await f.receipt()).focusAfter.state,'waiting');assert.match(formatWorkflowStatus(await f.status()),/existing timer blocked automatic start/);assert.equal((await executeAccountFocus(f.account,{kind:'status'},()=>true)).state.durationSeconds,2700);await executeAlarmFencedFocus(f.account,{kind:'stop'},()=>true,port);assert.equal(await auto(f,port),null);assert.ok(await f.claim());},undefined,automaticCommand);
});
test('automatic execution refuses conflict, expired review, wrong session and revoked lifecycle',async()=>{
 await fixture(async f=>{await f.apply('CONFLICT');assert.equal(await auto(f,automaticPort()),null);},undefined,automaticCommand);
 await fixture(async f=>{await f.apply();const receipt=await f.receipt();assert.equal(await auto(f,automaticPort(),()=>true,()=>receipt.focusAfter.expires),null);assert.equal(await inspectAutomaticFocus(f.account,id(),()=>true),null);assert.equal(await auto(f,automaticPort(),()=>false),null);assert.equal((await f.receipt()).focusAfter.state,'waiting');},undefined,automaticCommand);
});
test('automatic preflight cannot switch to newer proposal or upgrade a manual receipt',async()=>fixture(async f=>{
 await f.apply();const ready=await inspectAutomaticFocus(f.account,f.nonce,()=>true),port=automaticPort();const original=await f.receipt(),replacement=id();await setMeta(f.account,WORKFLOW_RECEIPT_PREFIX+replacement,{...original,proposalId:replacement});await setMeta(f.account,LATEST_WORKFLOW_KEY,replacement);
 assert.equal((await executeAlarmFencedFocus(f.account,{kind:'start',minutes:25,taskId:null,taskTitle:null},()=>true,port,Date.now,undefined,ready)).ok,false);
 assert.equal((await f.receipt()).focusAfter.state,'waiting');assert.equal((await getMeta(f.account,WORKFLOW_RECEIPT_PREFIX+replacement)).focusAfter.state,'waiting');assert.equal((await executeAccountFocus(f.account,{kind:'status'},()=>true)).state.state,'idle');
 await setMeta(f.account,WORKFLOW_RECEIPT_PREFIX+replacement,{...original,proposalId:replacement,focusAfter:{...original.focusAfter,automatic:undefined}});assert.equal(await auto(f,port),null);
},undefined,automaticCommand));
test('automatic workflow and timer roll back together on storage failure',async()=>{
 for(const kind of ['timer','workflow']) {let fail=false;await fixture(async f=>{await f.apply();fail=true;assert.equal((await auto(f,automaticPort())).ok,false);assert.equal((await f.receipt()).focusAfter.state,'waiting');assert.equal((await executeAccountFocus(f.account,{kind:'status'},()=>true)).state.state,'idle');fail=false;assert.equal((await auto(f,automaticPort())).ok,true);},{beforePut(row){if(fail&&(kind==='timer'&&row.key===ACCOUNT_FOCUS_KEY||kind==='workflow'&&row.key.startsWith(WORKFLOW_RECEIPT_PREFIX)))throw Error('quota');}},automaticCommand);}
});
test('automatic lifecycle trigger coalesces bursts and drops queued work after revocation',async()=>{
 let active=true,calls=0,release;const run=()=>{calls++;return new Promise(resolve=>{release=resolve;});};const trigger=createAutomaticFocusTrigger(()=>active,run);const first=trigger();await Promise.all([trigger(),trigger(),trigger()]);assert.equal(calls,1);active=false;release();await first;assert.equal(calls,1);await trigger();assert.equal(calls,1);active=true;const next=trigger();assert.equal(calls,2);release();await next;
});

const {inspectWorkerAutomaticFocus,executeWorkerAutomaticFocus}=await import('../src/lib/assistant/workerAutomaticFocus.ts');
const backgroundAutomaticCommand=automaticCommand+' in background';
function backgroundAuto(f,port){
 const w=worker(f), scope=createHash('sha256').update(`${f.account}\0${f.nonce}`).digest('hex');
 const snapshot=async()=>({userProfile:{id:f.account},tasks:[f.row]});
 const authorization={account:f.account,current:()=>true,alarmPort:()=>port};
 const allowed=(account,nonce)=>account===f.account&&nonce===f.nonce;
 return {authorization, inspect:(permit=allowed,clock=Date.now)=>inspectWorkerAutomaticFocus(scope,w.storage,snapshot,permit,clock),
 execute:(proof,auth=authorization,clock=Date.now)=>executeWorkerAutomaticFocus(scope,proof,w.storage,snapshot,auth,clock)};
}
const initializeAlarm=async(f,port)=>executeAlarmFencedFocus(f.account,{kind:'set-focus-cue',mode:'persistent',enabled:true},()=>true,port);
test('background automatic consent is distinct from foreground-only and manual review',async()=>{
 const parsed=parseLocalWorkflow(backgroundAutomaticCommand);
 assert.equal(parsed.backgroundAutomaticFocus,true);assert.equal(parsed.automaticFocus,true);assert.deepEqual(parseLocalWorkflow(parsed.command),parsed);
 assert.match(workflowQueuedReply(parsed.command),/background Nova sync/);
 assert.equal(parseLocalWorkflow(command+' in background'),null);
 for(const text of [automaticCommand,command]) await fixture(async f=>{const port=automaticPort();await initializeAlarm(f,port);await f.apply();const b=backgroundAuto(f,port);assert.equal(await b.inspect(),null);assert.equal((await b.execute(f.key.slice(WORKFLOW_RECEIPT_PREFIX.length)+':25')).status,'automatic_focus_deferred');assert.equal((await f.receipt()).focusAfter.state,'waiting');},undefined,text);
});
test('background preflight is read only and requires migrated alarm ownership and confirmed prerequisite',async()=>fixture(async f=>{
 const port=automaticPort(),b=backgroundAuto(f,port);assert.equal(await b.inspect(),null);await f.apply();assert.equal(await b.inspect(),null);await initializeAlarm(f,port);const count=port.calls.length;
 const proof=await b.inspect();assert.equal(proof,f.key.slice(WORKFLOW_RECEIPT_PREFIX.length)+':25');assert.equal(await b.inspect(()=>false),null);assert.equal(port.calls.length,count);assert.equal((await f.receipt()).focusAfter.state,'waiting');assert.equal((await executeAccountFocus(f.account,{kind:'status'},()=>true)).state.state,'idle');
},undefined,backgroundAutomaticCommand));
test('background automatic continuation starts exactly once with native grant and pinned proposal',async()=>fixture(async f=>{
 const port=automaticPort(),b=backgroundAuto(f,port);await initializeAlarm(f,port);await f.apply();const proof=await b.inspect();
 assert.equal((await b.execute(proof,{...b.authorization,account:id()})).status,'automatic_focus_deferred');
 assert.equal((await b.execute(proof,{...b.authorization,current:()=>false})).status,'automatic_focus_deferred');
 assert.equal((await b.execute(proof.replace(':25',':26'))).status,'automatic_focus_deferred');
 const results=await Promise.all([b.execute(proof),b.execute(proof)]);assert.equal(results.filter(r=>r.status==='automatic_focus_started').length,1);const receipt=await f.receipt();assert.equal(receipt.focusAfter.state,'started');assert.equal(port.calls.at(-1),receipt.focusAfter.startedAt+1500000);
 await executeAlarmFencedFocus(f.account,{kind:'stop'},()=>true,port);assert.equal((await b.execute(proof)).status,'automatic_focus_deferred');assert.equal((await executeAccountFocus(f.account,{kind:'status'},()=>true)).state.state,'idle');
},undefined,backgroundAutomaticCommand));
test('newer workflow and expired review cannot consume preflight proof',async()=>fixture(async f=>{
 const port=automaticPort(),b=backgroundAuto(f,port);await initializeAlarm(f,port);await f.apply();const proof=await b.inspect(),receipt=await f.receipt();
 assert.equal((await b.execute(proof,b.authorization,()=>receipt.focusAfter.expires)).status,'automatic_focus_deferred');
 const replacement=id();await setMeta(f.account,WORKFLOW_RECEIPT_PREFIX+replacement,{...receipt,proposalId:replacement});await setMeta(f.account,LATEST_WORKFLOW_KEY,replacement);
 assert.equal((await b.execute(proof)).status,'automatic_focus_deferred');assert.equal((await getMeta(f.account,WORKFLOW_RECEIPT_PREFIX+replacement)).focusAfter.state,'waiting');
},undefined,backgroundAutomaticCommand));
test('background consent must be valid durable evidence and cannot bypass an existing timer',async()=>fixture(async f=>{
 const port=automaticPort(),b=backgroundAuto(f,port);await initializeAlarm(f,port);await f.apply();const receipt=await f.receipt();assert.equal(decodeWorkflowReceipt({...receipt,focusAfter:{...receipt.focusAfter,automatic:undefined}},receipt.proposalId),null);
 await executeAlarmFencedFocus(f.account,{kind:'start',minutes:45},()=>true,port);const proof=await b.inspect();assert.equal((await b.execute(proof)).status,'automatic_focus_deferred');assert.equal((await f.receipt()).focusAfter.autoBlocked,true);assert.equal((await executeAccountFocus(f.account,{kind:'status'},()=>true)).state.durationSeconds,2700);
},undefined,backgroundAutomaticCommand));

const {executeWorkerSync}=await import('../src/lib/offline/workerSync.ts');
const {inspectBoundAutomaticFocus}=await import('../src/lib/assistant/workerAutomaticFocus.ts');
test('sync returns read-only automatic routing evidence using its single existing binding',async()=>fixture(async f=>{
 const port=automaticPort();await initializeAlarm(f,port);let reads=0,requests=0;
 const scope=createHash('sha256').update(`${f.account}\0${f.nonce}`).digest('hex'), values=new Map([['karma.mobile.account',f.account],['karma-wake-session-v1',f.nonce]]);
 const storage={getItem:k=>values.get(k)??null,setItem:(k,v)=>values.set(k,v)};
 const result=await executeWorkerSync(scope,storage,async()=>{reads++;return {userProfile:{id:f.account},tasks:[f.row]};},getOutbox,async()=>false,async()=>{await f.apply();return {state:'synced'};},{allowed:()=>true,request:async()=>{requests++;throw Error('unexpected');}},inspectBoundAutomaticFocus);
 assert.equal(result.status,'sync_complete');assert.equal(result.automaticFocusProof,f.key.slice(WORKFLOW_RECEIPT_PREFIX.length)+':25');assert.equal(reads,1);assert.equal(requests,0);assert.equal((await f.receipt()).focusAfter.state,'waiting');assert.equal((await executeAccountFocus(f.account,{kind:'status'},()=>true)).state.state,'idle');
},undefined,backgroundAutomaticCommand));
test('sync denies routing evidence after revocation and does not authorize on sync failure',async()=>fixture(async f=>{
 const scope=createHash('sha256').update(`${f.account}\0${f.nonce}`).digest('hex'), storage=worker(f).storage;let active=true,inspections=0;
 const snapshot=async()=>({userProfile:{id:f.account},tasks:[f.row]}), native={allowed:()=>active,request:async()=>{throw Error('unexpected');}};
 const denied=await executeWorkerSync(scope,storage,snapshot,getOutbox,async()=>false,async()=>{throw Error('HTTP 403');},native,async()=>{inspections++;return 'bad';});
 assert.equal(denied.status,'sync_denied');assert.equal(inspections,0);
 const result=await executeWorkerSync(scope,storage,snapshot,getOutbox,async()=>false,async()=>{await f.apply();return {state:'synced'};},native,async()=>{active=false;return 'bad';});
 assert.deepEqual(result,{status:'binding_mismatch'});
},undefined,backgroundAutomaticCommand));

const {cancelPendingWorkflowContinuation}=await import('../src/lib/offline/workflowReceipts.ts');
const {explicitWorkflowCancellation,explicitWorkflowRequestCancellationId,workflowCancellationIntent,reservedWorkflowCancellation,workflowCancellationGuidance,explicitWorkflowRequestResumeId,workflowResumeIntent}=await import('../src/lib/assistant/workflowCancellation.ts');
test('explicit cancellation grammar reserves malformed commands without executing them',()=>{
 assert.ok(explicitWorkflowCancellation('cancel pending workflow continuation'));
 assert.ok(explicitWorkflowCancellation('Pending workflow continuation ko cancel kar do'));
 assert.ok(explicitWorkflowCancellation('पेंडिंग वर्कफ़्लो कंटिन्यूएशन रद्द कर दो'));
 assert.ok(explicitWorkflowCancellation('pending workflow continuation रद्द कर दो।'));
 assert.ok(reservedWorkflowCancellation('pending workflow continuation cancel kar do and delete the app'));
 assert.ok(reservedWorkflowCancellation('लंबित workflow continuation रद्द कर दो और सब हटा दो'));
 assert.ok(reservedWorkflowCancellation('cancel pending workflow continuation and delete OS'));
 assert.equal(explicitWorkflowCancellation('cancel pending workflow continuation and delete OS'),false);
 assert.equal(explicitWorkflowRequestCancellationId('cancel workflow request abcdefgh'), 'abcdefgh');
 assert.equal(explicitWorkflowRequestCancellationId('workflow request abcdefgh ko cancel kar do'), 'abcdefgh');
 assert.equal(explicitWorkflowRequestCancellationId('मेरी workflow abcdefgh को रद्द कर दो'), 'abcdefgh');
 assert.equal(explicitWorkflowRequestCancellationId('please cancel workflow request ID: abcdefgh'), 'abcdefgh');
 assert.equal(explicitWorkflowRequestCancellationId('cancel workflow'), null);
 assert.equal(explicitWorkflowRequestCancellationId("don't cancel workflow request abcdefgh"), null);
 assert.equal(explicitWorkflowRequestCancellationId('if workflow request abcdefgh is pending, cancel it'), null);
 assert.equal(explicitWorkflowRequestCancellationId('cancel workflow request abcdefgh and delete tasks'), null);
 assert.equal(workflowCancellationIntent('cancel my pending workflow'), true);
 assert.equal(workflowCancellationIntent('cancel workflow request abcdefgh and create a task'), true);
 assert.equal(workflowCancellationIntent("don't cancel workflow request abcdefgh"), false);
 assert.equal(workflowCancellationIntent('if workflow request abcdefgh is pending, cancel it'), false);
 assert.equal(reservedWorkflowCancellation('cancel my reminder'),false);
 assert.equal(reservedWorkflowCancellation('cancel workflow'),false);
 assert.match(workflowCancellationGuidance('लंबित workflow continuation रद्द करो'),/unlocked Android app/i);
 assert.equal(explicitWorkflowRequestResumeId('resume workflow request abcdefgh'),'abcdefgh');
 assert.equal(explicitWorkflowRequestResumeId('workflow request abcdefgh ko resume kar do'),'abcdefgh');
 assert.equal(explicitWorkflowRequestResumeId('मेरी workflow abcdefgh को resume कर दो'),'abcdefgh');
 assert.equal(explicitWorkflowRequestResumeId('resume workflow'),null);
 assert.equal(explicitWorkflowRequestResumeId("don't resume workflow request abcdefgh"),null);
 assert.equal(explicitWorkflowRequestResumeId('resume workflow request abcdefgh and delete tasks'),null);
 assert.equal(workflowResumeIntent('resume my pending workflow'),true);
 assert.equal(workflowResumeIntent('resume workflow request abcdefgh and create a task'),true);
 assert.equal(workflowResumeIntent("don't resume workflow request abcdefgh"),false);
});
test('cancel automatic Focus before acknowledgement; later ACK cannot revive it',async()=>fixture(async f=>{
 const cancel=()=>cancelPendingWorkflowContinuation(f.account,f.nonce,()=>true,()=>{});
 assert.equal(await cancel(),'cancelled'); assert.equal(await cancel(),'already_cancelled');
 await f.apply(); const r=await f.receipt();assert.equal(r.focusAfter.state,'cancelled');assert.ok(decodeWorkflowReceipt(r,r.proposalId));
 assert.equal((await f.status()).steps.at(-1).state,'cancelled');assert.match(formatWorkflowStatus(await f.status()),/cancelled start will not run/);
 assert.equal(await f.claim(),null);const w=worker(f); assert.equal((await w.inspect()).status,'command_failed');assert.equal((await w.execute()).status,'command_failed');assert.equal((await w.timer()).state.state,'idle');
},undefined,'rename DSA to Algorithms and then automatically start focus for 25 minutes in background'));
test('wrong session cannot cancel; ready claim and cancellation are mutually exclusive',async()=>fixture(async f=>{
 await f.apply();assert.equal(await cancelPendingWorkflowContinuation(f.account,id(),()=>true,()=>{}),'unverified');
 const [claim,cancel]=await Promise.all([f.claim(),cancelPendingWorkflowContinuation(f.account,f.nonce,()=>true,()=>{})]);
 assert.equal(Number(!!claim)+Number(cancel==='cancelled'),1);
 if(claim) {assert.equal(cancel,'not_cancellable');assert.equal(await recordFocusStart(f.account,claim,Date.now(),()=>true),true);assert.equal(await cancelPendingWorkflowContinuation(f.account,f.nonce,()=>true,()=>{}),'not_cancellable');}
 else {assert.equal(await f.claim(),null);assert.equal((await f.receipt()).focusAfter.state,'cancelled');}
}));
test('failed cancellation write rolls back without a false acknowledgement',async()=>fixture(async f=>{
 assert.equal(await cancelPendingWorkflowContinuation(f.account,f.nonce,()=>true,()=>{}),'unverified');
 assert.equal((await f.receipt()).focusAfter.state,'waiting');
},{beforePut(row){if(row.value?.focusAfter?.state==='cancelled')throw Error('quota');}}));
test('a previously authorized automatic start cannot commit after durable cancellation',async()=>fixture(async f=>{
 await f.apply();const port=automaticPort(),ready=await inspectAutomaticFocus(f.account,f.nonce,()=>true,Date.now,true);assert.ok(ready);
 assert.equal(await cancelPendingWorkflowContinuation(f.account,f.nonce,()=>true,()=>{}),'cancelled');
 assert.equal(await inspectAutomaticFocus(f.account,f.nonce,()=>true,Date.now,true),null);
 assert.equal((await executeAlarmFencedFocus(f.account,{kind:'start',minutes:25,taskId:null,taskTitle:null},()=>true,port,Date.now,undefined,ready)).ok,false);
 assert.equal((await f.receipt()).focusAfter.state,'cancelled');assert.equal((await executeAccountFocus(f.account,{kind:'status'},()=>true)).state.state,'idle');
},undefined,'rename DSA to Algorithms and then automatically start focus for 25 minutes in background'));

test('shared device admission rejects mismatched capability and background consent',async()=>fixture(async f=>{
 const {claimDeviceWorkflow}=await import('../src/lib/assistant/deviceWorkflowAdmission.ts');await f.apply();
 assert.equal(await claimDeviceWorkflow(f.account,{kind:'audio',nonce:f.nonce},()=>true),null);
 assert.equal(await claimDeviceWorkflow(f.account,{kind:'focus',nonce:f.nonce,minutes:25,automatic:true,backgroundAutomatic:true},()=>true),null);
 assert.equal((await f.receipt()).focusAfter.state,'waiting');
 assert.ok(await f.claim());
}));
test('Focus acknowledgement refuses contradictory outbox evidence after the durable claim',async()=>fixture(async f=>{
 const {localTransaction}=await import('../src/lib/offline/db.ts');await f.apply();const claim=await f.claim();assert.ok(claim);
 await localTransaction(f.account,['outbox'],'readwrite',tx=>{tx.objectStore('outbox').put(f.m);return()=>undefined;});
 assert.equal(await recordFocusStart(f.account,claim,Date.now(),()=>true),false);
 assert.equal((await f.receipt()).focusAfter.state,'claimed');assert.equal(await f.claim(),null);
}));
