import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID as uuid} from 'node:crypto';
import {registerHooks} from 'node:module';
import {existsSync,readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
registerHooks({resolve(s,c,n){if(s.startsWith('.')&&!s.endsWith('.ts')&&c.parentURL&&existsSync(fileURLToPath(new URL(`${s}.ts`,c.parentURL))))return n(`${s}.ts`,c);return n(s,c);}});
const {installWorkflowIndexedDbModel}=await import('./fixtures/workflow-indexeddb-model.mjs');
const {setMeta,getMeta,putTasks,getLocalTasks,getOutbox,putOutboxMutation,clearAccountData,localTransaction}=await import('../src/lib/offline/db.ts');
const {taskGraphCommand,parseTaskGraphCommand,reservedTaskGraph,continueAutomaticTaskGraphs}=await import('../src/lib/assistant/localTaskGraph.ts');
const {LOCAL_GRAPH_PREFIX,LOCAL_GRAPH_ARCHIVE_PREFIX}=await import('../src/lib/assistant/localGraphJournal.ts');
const {WORKFLOW_RECEIPT_PREFIX,LATEST_WORKFLOW_KEY,reconcileWorkflowAck,verifyWorkflowPush,decodeWorkflowReceipt}=await import('../src/lib/offline/workflowReceipts.ts');
const {setDevicePolicy}=await import('../src/lib/activeDeviceClient.ts');
async function fixture(run,opts={}) {
 const restore=installWorkflowIndexedDbModel(opts),account=uuid(),nonce=uuid();
 try {
  const rows=['DSA','OS','DBMS','CNS'].map((title,i)=>({id:`task${i}`,userId:account,title,version:3,type:'DAILY',tier:'C'}));
  await setMeta(account,'userProfile',{id:account});await putTasks(account,rows);
  let notifications=0,calls=0;
  const request=async(path,init)=>{calls++;assert.equal(path,'/api/assistant/reminders');assert.equal(init.method,'GET');assert.equal(init.headers['X-Karma-Account'],account);return new Response(JSON.stringify({reminders:[{id:'x',title:'private'}]}));};
  const cmd=(text,current=()=>true,n=nonce,req=request,device)=>taskGraphCommand(account,n,text,current,()=>notifications++,req,device);
  const preview=async(body='set DSA to tier A then set OS to tier S then set DBMS to tier B then list reminders')=>{const reply=await cmd(`review task graph ${body}`);assert.match(reply,/Nothing was queued/);return reply.match(/[a-f0-9-]{36}/)[0];};
  const read=id=>getMeta(account,LOCAL_GRAPH_PREFIX+id);
  const states=async id=>(await read(id)).progress.map(p=>p.state);
  const out=()=>getOutbox(account);
  const ack=(m,status='APPLIED',data=status==='APPLIED'?{...rows.find(r=>r.id===m.entityId),tier:m.payload.tier,version:4}:undefined)=>reconcileWorkflowAck(account,m,{clientMutationId:m.clientMutationId,status,data},()=>{});
  await run({account,nonce,rows,cmd,preview,read,states,out,ack,notifies:()=>notifications,calls:()=>calls});
 }finally{setDevicePolicy(false);await clearAccountData(account);restore();}
}
test('task graph grammar is bounded and only permits priority writes plus reviewed terminal capabilities',()=>{
 assert.equal(parseTaskGraphCommand('review task graph set DSA to tier A then set OS to tier S then list reminders').ordered,true);
 assert.equal(parseTaskGraphCommand('review task graph set DSA to tier A and set OS to tier S then list routines').domain,'routines');
 for(const s of ['review task graph delete DSA','review task graph set DSA to tier A then set DSA to tier S','review task graph set DSA to tier A then set OS to tier S and set DBMS to tier A','review task graph set DSA to tier A then automatically pause music','review task graph set DSA to tier A and set OS to tier A and set DBMS to tier A and set CNS to tier A and set AI to tier A']){assert.ok(reservedTaskGraph(s));assert.equal(parseTaskGraphCommand(s),null);}
});
test('ordered three-edit graph gates each next task and inventory on exact server ACKs',async()=>fixture(async f=>{
 const id=await f.preview();assert.deepEqual(await f.out(),[]);assert.match(await f.cmd(`continue task graph ${id}`),/Type run/);
 assert.match(await f.cmd(`run task graph ${id}`),/queued; server confirmation pending/);assert.equal(f.notifies(),1);assert.equal(f.calls(),0);
 for(let i=0;i<3;i++){
  const [m,...others]=await f.out();assert.equal(others.length,0);assert.equal(m.entityId,`task${i}`);assert.equal(m.clientMutationId,(await f.read(id)).review.nodes[i].operationId);
  await verifyWorkflowPush(f.account,[m],()=>{});await f.cmd(`continue task graph ${id}`);assert.equal((await f.out()).length,1);assert.equal(f.calls(),0);
  await f.ack(m);await f.ack(m);assert.equal((await f.read(id)).progress[i].state,'applied');assert.equal((await f.out()).length,0);
  const receipt=decodeWorkflowReceipt(await getMeta(f.account,WORKFLOW_RECEIPT_PREFIX+m.clientMutationId),m.clientMutationId);assert.equal(receipt.steps[0].outcome.status,'applied');
  await f.cmd(`continue task graph ${id}`);
 }
 assert.deepEqual(await f.states(id),['applied','applied','applied','applied']);assert.equal(f.calls(),1);assert.equal(f.notifies(),3);assert.equal(await getMeta(f.account,LATEST_WORKFLOW_KEY),null);
 await f.cmd(`run task graph ${id}`);assert.equal(f.calls(),1);
}));
test('independent four-node admission is atomic and out-of-order ACKs do not release terminal read early',async()=>fixture(async f=>{
 const id=await f.preview('set DSA to tier A and set OS to tier S and set DBMS to tier B and set CNS to tier A then list reminders');
 await Promise.all([f.cmd(`run task graph ${id}`),f.cmd(`run task graph ${id}`)]);const ms=await f.out();assert.equal(ms.length,4);assert.equal(f.notifies(),1);await verifyWorkflowPush(f.account,ms,()=>{});
 for(const i of [2,0,3]){await f.ack(ms[i]);await f.cmd(`continue task graph ${id}`);assert.equal(f.calls(),0);}
 await f.ack(ms[1]);await f.cmd(`continue task graph ${id}`);assert.equal(f.calls(),1);assert.deepEqual(await f.states(id),Array(5).fill('applied'));
}));
test('partial rejection and conflict are durable and never release dependent nodes',async()=>{for(const status of ['REJECTED','CONFLICT']) await fixture(async f=>{
 const id=await f.preview('set DSA to tier A and set OS to tier S then list reminders');await f.cmd(`run task graph ${id}`);const ms=await f.out();await f.ack(ms[0]);await f.ack(ms[1],status,status==='CONFLICT'?{serverTask:{...f.rows[1],version:5}}:undefined);
 await f.cmd(`continue task graph ${id}`);assert.deepEqual(await f.states(id),['applied','rejected','waiting']);assert.equal(f.calls(),0);
 });});
test('cancel after first admission preserves original outbox, even if ACK follows cancellation',async()=>fixture(async f=>{
 const id=await f.preview();await f.cmd(`run task graph ${id}`);const [m]=await f.out();await f.cmd(`cancel task graph ${id}`);assert.deepEqual(await f.states(id),['claimed','cancelled','cancelled','cancelled']);await verifyWorkflowPush(f.account,[m],()=>{});await f.ack(m);await f.cmd(`continue task graph ${id}`);assert.deepEqual(await f.states(id),['applied','cancelled','cancelled','cancelled']);assert.equal((await f.out()).length,0);
}));
test('stale reviewed target, session replacement and expiry never admit new nodes',async()=>fixture(async f=>{
 const id=await f.preview();await f.cmd(`run task graph ${id}`);const [m]=await f.out();await f.ack(m);await putTasks(f.account,[{...f.rows[1],version:4}]);assert.match(await f.cmd(`continue task graph ${id}`),/eligible task changed/);assert.equal((await f.out()).length,0);assert.deepEqual(await f.states(id),['applied','waiting','waiting','waiting']);
 assert.match(await f.cmd(`run task graph ${id}`,()=>true,uuid()),/could not be confirmed/);const clock=Date.now;try{Date.now=()=>clock()+600001;await f.cmd(`run task graph ${id}`);}finally{Date.now=clock;}assert.equal((await f.out()).length,0);
}));
test('graph claim mismatch prevents push and ACK, and contradictory outbox prevents descendants',async()=>fixture(async f=>{
 const id=await f.preview();await f.cmd(`run task graph ${id}`);const [m]=await f.out(),original=await f.read(id);const changed=structuredClone(original);changed.progress[0].claim.token=uuid();await setMeta(f.account,LOCAL_GRAPH_PREFIX+id,changed);await assert.rejects(verifyWorkflowPush(f.account,[m],()=>{}));await assert.rejects(f.ack(m));assert.equal((await f.out()).length,1);await setMeta(f.account,LOCAL_GRAPH_PREFIX+id,original);
 await f.ack(m);await putOutboxMutation(f.account,m);assert.match(await f.cmd(`continue task graph ${id}`),/could not be confirmed/);assert.equal((await f.out()).length,1);assert.deepEqual(await f.states(id),['applied','waiting','waiting','waiting']);
}));
test('atomic admission and ACK storage failures roll back both graph and outbox evidence',async()=>{
 let fault='';await fixture(async f=>{
  const id=await f.preview();fault='claimed';assert.match(await f.cmd(`run task graph ${id}`),/could not be confirmed/);assert.deepEqual(await f.states(id),['waiting','waiting','waiting','waiting']);assert.equal((await f.out()).length,0);assert.equal(f.notifies(),0);
  fault='';await f.cmd(`run task graph ${id}`);const [m]=await f.out();fault='applied';await assert.rejects(f.ack(m));assert.equal((await f.out()).length,1);assert.equal((await getLocalTasks(f.account))[0].version,3);assert.equal((await getMeta(f.account,WORKFLOW_RECEIPT_PREFIX+m.clientMutationId)).steps[0].outcome,undefined);assert.equal((await f.states(id))[0],'claimed');
  fault='';await f.ack(m);assert.equal((await f.states(id))[0],'applied');
 },{beforePut:v=>{if(fault && v.key?.startsWith(LOCAL_GRAPH_PREFIX)&&v.value?.progress?.some(p=>p.state===fault))throw Error('fault');}});
});
test('typed foreground route and existing sync scheduler are used; background reserved before provider',()=>{
 const dock=readFileSync(new URL('../src/app/dashboard/components/VoiceAssistantDock.tsx',import.meta.url),'utf8'),worker=readFileSync(new URL('../mobile/novaWorker.ts',import.meta.url),'utf8'),api=readFileSync(new URL('../src/app/dashboard/components/taskApi.ts',import.meta.url),'utf8');
 assert.match(dock,/if \(reservedTaskGraph\(trimmed\)\)[\s\S]*?!spoken && !notification && !importedDocument && !buttonChoice && current\(\) \?\s*await taskGraphCommand\(userId,completionNonce,trimmed,current,\(\)=>notifyReviewedGraphQueued\(userId\),fetch,\{/);
 assert.ok(worker.indexOf('if (reservedTaskGraph(transcript))')<worker.indexOf('const explicit = mode'));assert.match(api,/export function notifyReviewedGraphQueued[\s\S]*?scheduleTaskSync\(account\)/);
});

const focusResult=(minutes,at=Date.now())=>({ok:true,committedAt:at,session:{endsAt:at+minutes*60000},state:{state:'running',durationSeconds:minutes*60,taskId:null,taskTitle:null},alarmStatus:'UNCERTAIN'});
const devicePort=(startFocus,pauseMusic=async()=>({success:true,state:{playing:false}}))=>({startFocus,pauseMusic});
test('device graph grammar pins exact duration and ordered device suffix',()=>{
 const parsed=parseTaskGraphCommand('review task graph set DSA to tier A then start focus for 25 minutes then pause music');assert.equal(parsed.minutes,25);assert.equal(parsed.pause,true);
 for(const tail of ['then start focus for 181 minutes','then automatically start focus for 25 minutes','then pause music then start focus for 25 minutes','then list reminders then pause music','then start focus for 25 minutes in background','then pause music then pause music'])assert.equal(parseTaskGraphCommand('review task graph set DSA to tier A '+tail),null);
});
test('focus then audio graph requires all task ACKs and separate foreground continuations',async()=>fixture(async f=>{
 const calls=[];const port=devicePort(async (m,eligible)=>{assert.ok(eligible());calls.push('focus');return focusResult(m);},async eligible=>{assert.ok(eligible());calls.push('audio');return {success:true,state:{playing:false}};});
 const id=await f.preview('set DSA to tier A and set OS to tier S then start focus for 25 minutes then pause music');const go=()=>f.cmd(`continue task graph ${id}`,()=>true,f.nonce,undefined,port);
 await f.cmd(`run task graph ${id}`,()=>true,f.nonce,undefined,port);assert.deepEqual(calls,[]);const ms=await f.out();await f.ack(ms[1]);await go();assert.deepEqual(calls,[]);await f.ack(ms[0]);
 await f.cmd(`continue task graph ${id}`);assert.deepEqual(await f.states(id),['applied','applied','waiting','waiting']);
 const reply=await go();assert.match(reply,/alarm scheduler UNCERTAIN; delivery unverified/);assert.deepEqual(calls,['focus']);assert.deepEqual(await f.states(id),['applied','applied','applied','waiting']);
 await Promise.all([go(),go()]);assert.deepEqual(calls,['focus','audio']);assert.deepEqual(await f.states(id),Array(4).fill('applied'));assert.match(await f.cmd(`status task graph ${id}`),/paused state acknowledged/);
}));
test('unconfirmed Focus blocks dependent audio without replay, including an existing timer refusal',async()=>{for(const result of [()=>{throw Error('lost ACK');},()=>({ok:false,reason:'running'}),()=>focusResult(24)])await fixture(async f=>{
 let starts=0,pauses=0;const port=devicePort(async()=>{starts++;return result();},async()=>{pauses++;return {success:true,state:{playing:false}};});
 const id=await f.preview('set DSA to tier A then start focus for 25 minutes then pause music');await f.cmd(`run task graph ${id}`);await f.ack((await f.out())[0]);const go=()=>f.cmd(`continue task graph ${id}`,()=>true,f.nonce,undefined,port);await go();await go();assert.equal(starts,1);assert.equal(pauses,0);assert.deepEqual(await f.states(id),['applied','uncertain','waiting']);
});});
test('cancellation and contradictory outbox evidence block device admission',async()=>{for(const cancel of [true,false])await fixture(async f=>{
 let calls=0;const port=devicePort(async()=>{calls++;return focusResult(25);});const id=await f.preview('set DSA to tier A then start focus for 25 minutes');await f.cmd(`run task graph ${id}`);const [m]=await f.out();await f.ack(m);if(cancel)await f.cmd(`cancel task graph ${id}`);else await putOutboxMutation(f.account,m);await f.cmd(`continue task graph ${id}`,()=>true,f.nonce,undefined,port);assert.equal(calls,0);
});});
test('failed graph claim transaction prevents device dispatch and lost receipt is never replayed',async()=>{
 let fault='';await fixture(async f=>{let calls=0;const port=devicePort(async()=>{calls++;return focusResult(25);});const id=await f.preview('set DSA to tier A then start focus for 25 minutes');await f.cmd(`run task graph ${id}`);await f.ack((await f.out())[0]);const go=()=>f.cmd(`continue task graph ${id}`,()=>true,f.nonce,undefined,port);
 fault='claimed';await go();assert.equal(calls,0);assert.deepEqual(await f.states(id),['applied','waiting']);fault='applied';await go();assert.equal(calls,1);assert.deepEqual(await f.states(id),['applied','claimed']);fault='';await go();assert.equal(calls,1);
 },{beforePut:v=>{if(fault && v.key?.startsWith(LOCAL_GRAPH_PREFIX)&&v.value?.progress?.at(-1)?.state===fault)throw Error('fault');}});
});
test('session revocation during device call withholds acknowledgement and audio remains unstarted',async()=>fixture(async f=>{
 let current=true,calls=0;const port=devicePort(async()=>{calls++;current=false;return focusResult(25);});const id=await f.preview('set DSA to tier A then start focus for 25 minutes then pause music');await f.cmd(`run task graph ${id}`);await f.ack((await f.out())[0]);await f.cmd(`continue task graph ${id}`,()=>current,f.nonce,undefined,port);assert.deepEqual(await f.states(id),['applied','claimed','waiting']);await f.cmd(`continue task graph ${id}`,()=>true,f.nonce,undefined,port);assert.equal(calls,1);assert.deepEqual(await f.states(id),['applied','claimed','waiting']);
}));

test('graph dispatch uses real account Focus authority and preserves an existing timer',async()=>fixture(async f=>{
 const {executeAlarmFencedFocus,ACCOUNT_FOCUS_KEY}=await import('../src/lib/assistant/focusAuthority.ts');
 let reserved=0,finished=0;
 const alarm={reserve:async()=>{reserved++;return uuid();},finish:async(_token,deadline)=>{finished++;return deadline?'SCHEDULED':'CANCELLED';},repair:async()=> 'STALE'};
 const start=(minutes,current)=>executeAlarmFencedFocus(f.account,{kind:'start',minutes,taskId:null,taskTitle:null},current,alarm);
 const port=devicePort(start);
 const first=await f.preview('set DSA to tier A then start focus for 25 minutes');await f.cmd(`run task graph ${first}`);await f.ack((await f.out())[0]);await f.cmd(`continue task graph ${first}`,()=>true,f.nonce,undefined,port);
 assert.deepEqual(await f.states(first),['applied','applied']);const row=await getMeta(f.account,ACCOUNT_FOCUS_KEY);assert.equal(JSON.parse(row.snapshot).durationSeconds,1500);assert.equal(row.alarmIntent.deadline,0);
 const second=await f.preview('set OS to tier A then start focus for 35 minutes');await f.cmd(`run task graph ${second}`);await f.ack((await f.out())[0]);await f.cmd(`continue task graph ${second}`,()=>true,f.nonce,undefined,port);
 assert.deepEqual(await f.states(second),['applied','uncertain']);const kept=JSON.parse((await getMeta(f.account,ACCOUNT_FOCUS_KEY)).snapshot);assert.equal(kept.endsAt,JSON.parse(row.snapshot).endsAt);assert.equal(kept.durationSeconds,1500);assert.equal(kept.paused,false);assert.equal(kept.taskId??null,null);assert.equal(reserved,2);assert.equal(finished,2);
}));

const autoPreview=async(f,body)=>{
 const reply=await f.cmd(`review automatic task graph ${body}`);assert.match(reply,/only while the Android app is active and visible/);assert.match(reply,/Nothing was queued/);return reply.match(/[a-f0-9-]{36}/)[0];
};
const auto=(f,device,current=()=>true,nonce=f.nonce,request=async()=>{throw Error('unexpected request');})=>continueAutomaticTaskGraphs(f.account,nonce,current,()=>{},request,device);
test('automatic grammar is explicit and reserved, and review alone authorizes no effects',async()=>fixture(async f=>{
 assert.equal(parseTaskGraphCommand('review automatic task graph set DSA to tier A then start focus for 25 minutes').automatic,true);
 assert.ok(reservedTaskGraph('review automatic task graph delete DSA'));
 assert.equal(parseTaskGraphCommand('review automatic task graph set DSA to tier A then start focus for 25 minutes in background'),null);
 const id=await autoPreview(f,'set DSA to tier A then start focus for 25 minutes');
 assert.equal((await f.read(id)).review.continuation,'foreground');
 await auto(f);assert.deepEqual(await f.states(id),['waiting','waiting']);assert.deepEqual(await f.out(),[]);
}));
test('manual approvals remain manual even after authoritative confirmation',async()=>fixture(async f=>{
 let starts=0;const id=await f.preview('set DSA to tier A then start focus for 25 minutes');await f.cmd(`run task graph ${id}`);await f.ack((await f.out())[0]);
 await auto(f,devicePort(async()=>{starts++;return focusResult(25);}));assert.equal(starts,0);assert.deepEqual(await f.states(id),['applied','waiting']);
}));
test('automatic sequential edits and device chain advance on ACK events, without duplicate effects',async()=>fixture(async f=>{
 const calls=[];const port=devicePort(async (m,eligible)=>{assert.ok(eligible());calls.push('focus');return focusResult(m);},async eligible=>{assert.ok(eligible());calls.push('audio');return {success:true,state:{playing:false}};});
 const id=await autoPreview(f,'set DSA to tier A then set OS to tier S then start focus for 25 minutes then pause music');
 await f.cmd(`run task graph ${id}`);await auto(f,port);assert.deepEqual(await f.states(id),['claimed','waiting','waiting','waiting']);
 await f.ack((await f.out())[0]);await auto(f,port);assert.equal((await f.out())[0].entityId,'task1');assert.deepEqual(calls,[]);
 await f.ack((await f.out())[0]);await Promise.all([auto(f,port),auto(f,port)]);assert.deepEqual(calls,['focus','audio']);assert.deepEqual(await f.states(id),Array(4).fill('applied'));
 await auto(f,port);assert.deepEqual(calls,['focus','audio']);
}));
test('automatic continuation honors cancellation, inactive app, nonce and expiry',async()=>fixture(async f=>{
 let starts=0;const port=devicePort(async()=>{starts++;return focusResult(25);});
 const id=await autoPreview(f,'set DSA to tier A then start focus for 25 minutes');await f.cmd(`run task graph ${id}`);await f.ack((await f.out())[0]);
 await auto(f,port,()=>false);await auto(f,port,()=>true,uuid());const clock=Date.now;try{Date.now=()=>clock()+600001;await auto(f,port);}finally{Date.now=clock;}
 assert.deepEqual(await f.states(id),['applied','waiting']);await f.cmd(`cancel task graph ${id}`);await auto(f,port);assert.equal(starts,0);assert.deepEqual(await f.states(id),['applied','cancelled']);
}));
test('automatic unknown Focus outcome blocks audio and is never replayed',async()=>fixture(async f=>{
 let starts=0,pauses=0;const port=devicePort(async()=>{starts++;throw Error('lost');},async()=>{pauses++;return {success:true,state:{playing:false}};});
 const id=await autoPreview(f,'set DSA to tier A then start focus for 25 minutes then pause music');await f.cmd(`run task graph ${id}`);await f.ack((await f.out())[0]);await auto(f,port);await auto(f,port);assert.equal(starts,1);assert.equal(pauses,0);assert.deepEqual(await f.states(id),['applied','uncertain','waiting']);
}));
test('automatic inventory is admitted only after all prerequisites and remains one-shot',async()=>fixture(async f=>{
 let calls=0;const request=async()=>{calls++;return new Response(JSON.stringify({reminders:[{id:'x',title:'private'}]}));};
 const id=await autoPreview(f,'set DSA to tier A and set OS to tier S then list reminders');await f.cmd(`run task graph ${id}`);const ms=await f.out();await f.ack(ms[0]);await auto(f,undefined,()=>true,f.nonce,request);assert.equal(calls,0);await f.ack(ms[1]);await auto(f,undefined,()=>true,f.nonce,request);await auto(f,undefined,()=>true,f.nonce,request);assert.equal(calls,1);assert.deepEqual(await f.states(id),['applied','applied','applied']);
}));

test('AI graph review is one tool-free request, then durable local review without admission',async()=>fixture(async f=>{
 const text='review automatic task graph give DSA a high priority then give OS urgent priority then start focus for 25 minutes then pause music';
 let calls=0;const request=async(path,init)=>{calls++;assert.equal(path,'/api/assistant/background-text');assert.equal(init.headers['X-Karma-Account'],f.account);const body=JSON.parse(init.body);assert.equal(body.message,text);assert.equal(body.backgroundPurpose,'action-plan-v1');assert.equal(body.history,undefined);return new Response(JSON.stringify({success:true,mode:'action-plan-v1',requestId:body.requestId,workflowStatus:'COMPLETED',toolResults:[],reply:JSON.stringify({kind:'task_graph',edits:[{kind:'prioritize',target:'DSA',tier:'A'},{kind:'prioritize',target:'OS',tier:'S'}]})}));};
 const invoke=(t,enabled,current=()=>true,req=request)=>taskGraphCommand(f.account,f.nonce,t,current,()=>{},req,undefined,enabled);
 await invoke(text,false);assert.equal(calls,0);
 const result=await invoke(text,true);assert.match(result,/Nothing was queued/);assert.equal(calls,1);const id=result.match(/[a-f0-9-]{36}/)[0];const j=await f.read(id);assert.equal(j.review.continuation,'foreground');assert.deepEqual(j.review.nodes.map(n=>n.dependsOn),[[],['edit1'],['edit1','edit2'],['focus']]);assert.deepEqual(await f.out(),[]);
 await invoke('review task graph set DSA to tier A then list reminders',true);assert.equal(calls,1);
 await f.cmd(`run task graph ${id}`);assert.equal((await f.out()).length,1);
}));
test('AI graph fallback rejects revoked session and mismatched server identity',async()=>fixture(async f=>{
 const text='review task graph give DSA a high priority then list routines';let live=true;
 const response=async(_path,init)=>{const body=JSON.parse(init.body);return new Response(JSON.stringify({success:true,mode:'action-plan-v1',requestId:body.requestId,workflowStatus:'COMPLETED',toolResults:[],reply:JSON.stringify({kind:'task_graph',edits:[{kind:'prioritize',target:'DSA',tier:'A'}]})}));};
 const go=req=>taskGraphCommand(f.account,f.nonce,text,()=>live,()=>{},req,undefined,true);
 const wrong=await go(async(p,i)=>{const value=await (await response(p,i)).json();return new Response(JSON.stringify({...value,requestId:uuid()}));});assert.doesNotMatch(wrong,/Nothing was queued/);
 const stale=await go(async(p,i)=>{live=false;return response(p,i);});assert.doesNotMatch(stale,/Nothing was queued/);assert.deepEqual(await f.out(),[]);
}));

const {inspectBackgroundTaskGraph,executeBackgroundTaskGraph}=await import('../src/lib/assistant/localTaskGraph.ts');
const {inspectWorkerAutomaticFocus,executeWorkerAutomaticFocus}=await import('../src/lib/assistant/workerAutomaticFocus.ts');
const {executeAccountFocus,executeAlarmFencedFocus}=await import('../src/lib/assistant/focusAuthority.ts');
const {createHash}=await import('node:crypto');
async function backgroundPreview(f,body='set DSA to tier A and set OS to tier S then start focus for 25 minutes') {
 const reply=await f.cmd('review background task graph '+body);assert.match(reply,/even when the app is hidden/);assert.match(reply,/Nothing was queued/);return reply.match(/[a-f0-9-]{36}/)[0];
}
function graphWorker(f) {
 let reserves=0;const alarm={reserve:async()=>{reserves++;return uuid();},finish:async(_token,deadline)=>deadline?'SCHEDULED':'CANCELLED',repair:async()=> 'STALE'};
 const scope=createHash('sha256').update(`${f.account}\0${f.nonce}`).digest('hex');
 const values=new Map([['karma.mobile.account',f.account],['karma-wake-session-v1',f.nonce]]),storage={getItem:k=>values.get(k)??null};
 const snapshot=async()=>({userProfile:{id:f.account},tasks:f.rows});
 const auth={account:f.account,current:()=>true,alarmPort:()=>alarm};
 return {init:()=>executeAlarmFencedFocus(f.account,{kind:'set-focus-cue',mode:'persistent',enabled:true},()=>true,alarm),inspect:(allowed=()=>true)=>inspectWorkerAutomaticFocus(scope,storage,snapshot,allowed),execute:(proof,a=auth)=>executeWorkerAutomaticFocus(scope,proof,storage,snapshot,a),auth,reserves:()=>reserves};
}
test('background graph requires literal independent task edits and a single Focus terminal; no AI consent expansion',async()=>fixture(async f=>{
 for(const body of ['set DSA to tier A then set OS to tier S then start focus for 25 minutes','set DSA to tier A then pause music','set DSA to tier A then list reminders','set DSA to tier A then start focus for 25 minutes then pause music']) {
  assert.equal(parseTaskGraphCommand('review background task graph '+body),null);assert.ok(reservedTaskGraph('review background task graph '+body));
 }
 let calls=0;const r=await taskGraphCommand(f.account,f.nonce,'review background task graph give DSA a high priority then start focus for 25 minutes',()=>true,()=>{},async()=>{calls++;throw Error('unexpected');},undefined,true);assert.doesNotMatch(r,/Nothing was queued/);assert.equal(calls,0);
 const id=await backgroundPreview(f);assert.equal((await f.read(id)).review.continuation,'background');assert.deepEqual(await f.out(),[]);assert.equal(await inspectBackgroundTaskGraph(f.account,f.nonce,()=>true),null);
}));
test('native background graph proof is read-only and gated by every ACK and existing alarm ownership',async()=>fixture(async f=>{
 const w=graphWorker(f),id=await backgroundPreview(f);await f.cmd(`run task graph ${id}`);const ms=await f.out();assert.equal(ms.length,2);await w.init();assert.equal(await w.inspect(),null);await f.ack(ms[1]);assert.equal(await w.inspect(),null);await f.ack(ms[0]);const before=w.reserves(),proof=await w.inspect();assert.equal(proof,`graph:${id}:${(await f.read(id)).review.nodes[2].operationId}:25`);assert.equal(await w.inspect(()=>false),null);assert.equal(w.reserves(),before);assert.deepEqual(await f.states(id),['applied','applied','waiting']);
 assert.equal((await w.execute(proof.replace(':25',':26'))).status,'automatic_focus_deferred');assert.equal((await w.execute(proof.replace((await f.read(id)).review.nodes[2].operationId,uuid()))).status,'automatic_focus_deferred');assert.equal((await w.execute(proof,{...w.auth,account:uuid()})).status,'automatic_focus_deferred');assert.equal((await w.execute(proof,{...w.auth,current:()=>false})).status,'automatic_focus_deferred');assert.equal(w.reserves(),before);
 const results=await Promise.all([w.execute(proof),w.execute(proof)]);assert.equal(results.filter(r=>r.status==='automatic_focus_started').length,1);assert.deepEqual(await f.states(id),['applied','applied','applied']);assert.equal(w.reserves(),before+1);assert.equal((await executeAccountFocus(f.account,{kind:'status'},()=>true)).state.durationSeconds,1500);assert.equal(await w.inspect(),null);assert.equal((await w.execute(proof)).status,'automatic_focus_deferred');
}));
test('foreground-only approval and manual review cannot be consumed by native graph grant',async()=>fixture(async f=>{
 const w=graphWorker(f);await w.init();for(const [task,policy] of [['DSA','review task graph'],['OS','review automatic task graph']]){const reply=await f.cmd(`${policy} set ${task} to tier A then start focus for 25 minutes`),id=reply.match(/[a-f0-9-]{36}/)[0];await f.cmd(`run task graph ${id}`);await f.ack((await f.out())[0]);const j=await f.read(id);assert.equal(await w.inspect(),null);assert.equal((await w.execute(`graph:${id}:${j.review.nodes[1].operationId}:25`)).status,'automatic_focus_deferred');assert.deepEqual(await f.states(id),['applied','waiting']);}
}));
test('background graph proof cannot bypass cancellation, contradictory outbox, expiry or session fencing',async()=>{for(const mode of ['cancel','outbox','expiry','session'])await fixture(async f=>{
 const w=graphWorker(f);await w.init();const id=await backgroundPreview(f,'set DSA to tier A then start focus for 25 minutes');await f.cmd(`run task graph ${id}`);const [m]=await f.out();await f.ack(m);const proof=await w.inspect();assert.ok(proof);const before=w.reserves();
 if(mode==='cancel')await f.cmd(`cancel task graph ${id}`);if(mode==='outbox')await putOutboxMutation(f.account,m);if(mode==='expiry'){const j=await f.read(id);const shift=Date.now()-j.review.reviewedAt+601000;j.review.reviewedAt-=shift;j.review.expires-=shift;for(const p of j.progress){if(p.claim)p.claim.at-=shift;if(p.recordedAt)p.recordedAt-=shift;}await setMeta(f.account,LOCAL_GRAPH_PREFIX+id,j);}const success=mode==='session'?await executeBackgroundTaskGraph(f.account,uuid(),proof,()=>true,async()=>{throw Error('no dispatch');}):(await w.execute(proof)).status==='automatic_focus_started';assert.equal(success,false);assert.equal(w.reserves(),before);
});});
test('background graph lost receipt is not replayed after timer commit',async()=>{let fault=false;await fixture(async f=>{
 const w=graphWorker(f);await w.init();const id=await backgroundPreview(f,'set DSA to tier A then start focus for 25 minutes');await f.cmd(`run task graph ${id}`);await f.ack((await f.out())[0]);const proof=await w.inspect();fault=true;const before=w.reserves();assert.equal((await w.execute(proof)).status,'automatic_focus_deferred');assert.deepEqual(await f.states(id),['applied','claimed']);assert.equal(w.reserves(),before+1);assert.equal((await executeAccountFocus(f.account,{kind:'status'},()=>true)).state.state,'running');fault=false;assert.equal(await w.inspect(),null);assert.equal((await w.execute(proof)).status,'automatic_focus_deferred');assert.equal(w.reserves(),before+1);
 },{beforePut:v=>{if(fault && v.key?.startsWith(LOCAL_GRAPH_PREFIX) && v.value?.progress?.at(-1)?.state==='applied')throw Error('receipt failure');}});});
test('post-conversation sync discovers graph proof but cannot dispatch a timer',async()=>fixture(async f=>{
 const {executeWorkerSync}=await import('../src/lib/offline/workerSync.ts'),{inspectBoundAutomaticFocus}=await import('../src/lib/assistant/workerAutomaticFocus.ts');
 const w=graphWorker(f);await w.init();const id=await backgroundPreview(f);await f.cmd(`run task graph ${id}`);const ms=await f.out(),scope=createHash('sha256').update(`${f.account}\0${f.nonce}`).digest('hex');
 const values=new Map([['karma.mobile.account',f.account],['karma-wake-session-v1',f.nonce]]),storage={getItem:k=>values.get(k)??null,setItem:(k,v)=>values.set(k,v)};
 const before=w.reserves(),result=await executeWorkerSync(scope,storage,async()=>({userProfile:{id:f.account},tasks:f.rows}),()=>f.out(),async()=>false,async()=>{for(const m of ms)await f.ack(m);return {state:'synced'};},{allowed:()=>true,request:async()=>{throw Error('unexpected');}},inspectBoundAutomaticFocus);
 assert.equal(result.status,'sync_complete');assert.equal(result.automaticFocusProof,`graph:${id}:${(await f.read(id)).review.nodes[2].operationId}:25`);assert.deepEqual(await f.states(id),['applied','applied','waiting']);assert.equal(w.reserves(),before);
}));

const {compileRoutineGraphSnapshot,splitRoutineGraphExpansion}=await import('../src/lib/assistant/routineGraphSnapshot.ts');
const routineFocus={capabilityId:'focus.start',input:{minutes:25,taskSelection:'none'}};
const routinePause={capabilityId:'audio.music.control',input:{channel:'music',action:'pause'}};
const routineRow=(steps=[routineFocus,routinePause])=>({id:'routine-1',name:'Study plan',version:3,enabled:true,steps});
test('routine graph expansion compiles complete exact device-only sequences, never partial or dynamic routines',()=>{
 const compile=steps=>compileRoutineGraphSnapshot({routines:[routineRow(steps)]},'Study plan');
 assert.deepEqual(compile([routineFocus,routinePause]),{snapshot:{id:'routine-1',name:'Study plan',version:3},minutes:25,pause:true});
 assert.equal(compile([routinePause]).pause,true);assert.equal(compile([routineFocus]).pause,false);
 for(const steps of [[routinePause,routineFocus],[routineFocus,routineFocus],[routinePause,routinePause],[{...routineFocus,input:{minutes:25,taskSelection:'highest_priority'}}],[{...routineFocus,input:{minutes:25,taskSelection:'none',taskId:'x',taskTitle:'X'}}],[{...routineFocus,input:{minutes:'25',taskSelection:'none'}}],[routineFocus,{capabilityId:'tasks.create',input:{title:'x'}}],[{...routinePause,input:{channel:'music',action:'play'}}],[routineFocus,routinePause,routinePause],[]]) assert.equal(compile(steps),null);
 assert.equal(compileRoutineGraphSnapshot({routines:[routineRow(),routineRow()]},'Study plan'),null);
 assert.equal(compileRoutineGraphSnapshot({routines:[{...routineRow(),enabled:false}]},'Study plan'),null);
 assert.equal(compileRoutineGraphSnapshot({routines:[routineRow()]},'study plan'),null);
 assert.equal(splitRoutineGraphExpansion('review background task graph set DSA to tier A then expand routine "Study plan"'),null);
});
test('routine snapshot expands once, persists provenance and gates every device step on authoritative task ACK',async()=>fixture(async f=>{
 let gets=0;const request=async(path,init)=>{gets++;assert.equal(path,'/api/assistant/routines');assert.equal(init.method,'GET');assert.equal(init.headers['X-Karma-Account'],f.account);return new Response(JSON.stringify({routines:[routineRow()]}));};
 const events=[],port=devicePort(async(minutes)=>{events.push(`focus:${minutes}`);return focusResult(minutes);},async()=>{events.push('pause');return {success:true,state:{playing:false}};});
 const reply=await f.cmd('review task graph set DSA to tier A and set OS to tier S then expand routine "Study plan"',()=>true,f.nonce,request,port);
 assert.match(reply,/Expanded snapshot of "Study plan", version 3/);assert.match(reply,/No server routine-run record/);assert.match(reply,/Nothing was queued/);
 const id=reply.match(/[a-f0-9-]{36}/)[0],j=await f.read(id);assert.deepEqual(j.review.routineSnapshot,{id:'routine-1',name:'Study plan',version:3});assert.equal(j.review.continuation,undefined);assert.deepEqual(await f.out(),[]);
 const run=kind=>f.cmd(`${kind} task graph ${id}`,()=>true,f.nonce,request,port);
 await run('run');const ms=await f.out();await f.ack(ms[0]);await run('continue');assert.deepEqual(events,[]);await f.ack(ms[1]);await run('continue');await run('continue');await run('continue');assert.deepEqual(events,['focus:25','pause']);assert.equal(gets,1);assert.deepEqual(await f.states(id),Array(4).fill('applied'));assert.match(await run('status'),/Expanded snapshot/);
}));
test('malformed, unsupported and background routine expansions fail closed before any graph or AI request',async()=>fixture(async f=>{
 let gets=0;const request=async(path)=>{gets++;assert.equal(path,'/api/assistant/routines');return new Response(JSON.stringify({routines:[routineRow([routineFocus,{capabilityId:'tasks.create',input:{title:'x'}}])]}));};
 for(const text of ['review background task graph set DSA to tier A then expand routine "Study plan"','review task graph set DSA to tier A then list routines then expand routine "Study plan"','review task graph set DSA to tier A then expand routine Study plan']) {
  const result=await taskGraphCommand(f.account,f.nonce,text,()=>true,()=>{},request,undefined,true);assert.doesNotMatch(result,/Reviewed task graph [a-f0-9-]{36}/);
 }
 assert.equal(gets,0);
 const result=await f.cmd('review task graph set DSA to tier A then expand routine "Study plan"',()=>true,f.nonce,request);assert.match(result,/No unique enabled routine/);assert.equal(gets,1);assert.deepEqual(await f.out(),[]);
}));
test('automatic routine snapshot preserves foreground-only consent and cancellation',async()=>fixture(async f=>{
 const request=async()=>new Response(JSON.stringify({routines:[routineRow()]}));let calls=0;
 const port=devicePort(async m=>{calls++;return focusResult(m);},async()=>{calls++;return {success:true,state:{playing:false}};});
 const reply=await f.cmd('review automatic task graph set DSA to tier A then expand routine "Study plan"',()=>true,f.nonce,request,port);const id=reply.match(/[a-f0-9-]{36}/)[0];
 assert.equal((await f.read(id)).review.continuation,'foreground');await continueAutomaticTaskGraphs(f.account,f.nonce,()=>true,()=>{},request,port);assert.equal(calls,0);assert.deepEqual(await f.out(),[]);
 await f.cmd(`run task graph ${id}`);await f.ack((await f.out())[0]);await f.cmd(`cancel task graph ${id}`);await continueAutomaticTaskGraphs(f.account,f.nonce,()=>true,()=>{},request,port);assert.equal(calls,0);assert.deepEqual(await f.states(id),['applied','cancelled','cancelled']);
}));

test('archived task graphs preserve status and exact duplicate server acknowledgement without admitting effects',async()=>fixture(async f=>{
 const id=await f.preview('set DSA to tier A then list reminders');await f.cmd(`run task graph ${id}`);const [m]=await f.out();await f.ack(m);const before=await f.read(id);assert.deepEqual(before.progress.map(p=>p.state),['applied','waiting']);
 await localTransaction(f.account,['meta'],'readwrite',tx=>{for(let i=0;i<255;i++)tx.objectStore('meta').put({key:LOCAL_GRAPH_PREFIX+uuid(),value:{legacy:true}});return()=>undefined;});
 const clock=Date.now;try{Date.now=()=>before.review.expires+1;await f.preview('set OS to tier S');}finally{Date.now=clock;}
 assert.equal(await f.read(id),null);assert.deepEqual((await getMeta(f.account,LOCAL_GRAPH_ARCHIVE_PREFIX+id)).journal,before);assert.match(await f.cmd(`status task graph ${id}`),/Archived historical graph/);await f.ack(m);await assert.rejects(verifyWorkflowPush(f.account,[m],()=>{}));await f.cmd(`continue task graph ${id}`);await f.cmd(`run task graph ${id}`);assert.deepEqual(await f.out(),[]);assert.equal(f.calls(),0);
}));
