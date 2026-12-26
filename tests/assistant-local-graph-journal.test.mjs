import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID as uuid} from 'node:crypto';
import {registerHooks} from 'node:module';
import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
registerHooks({resolve(s,c,n){if(s.startsWith('.')&&!s.endsWith('.ts')&&c.parentURL&&existsSync(fileURLToPath(new URL(`${s}.ts`,c.parentURL))))return n(`${s}.ts`,c);return n(s,c);}});
const {installWorkflowIndexedDbModel}=await import('./fixtures/workflow-indexeddb-model.mjs');
const {setMeta,getMeta,clearAccountData,localTransaction,putOutboxMutation}=await import('../src/lib/offline/db.ts');
const {LOCAL_GRAPH_PREFIX,LOCAL_GRAPH_ARCHIVE_PREFIX,readLocalGraph,decodeLocalGraphJournal,readyLocalGraphNodes,installReviewedLocalGraph,claimLocalGraphNode,recordLocalGraphNode,cancelWaitingLocalGraphNodes,inspectLocalGraph}=await import('../src/lib/assistant/localGraphJournal.ts');
const {setDevicePolicy}=await import('../src/lib/activeDeviceClient.ts');
const current=()=>true;
const permit=(_r,n)=>['task.edit','focus.start','audio.pause','inventory.read'].includes(n.capabilityId);
const node=(id,capabilityId,input,dependsOn=[])=>({id,capabilityId,input,dependsOn,operationId:uuid()});
function review(account){const reviewedAt=Date.now();return {id:uuid(),account,nonce:uuid(),reviewedAt,expires:reviewedAt+600000,nodes:[node('a','task.edit',{taskId:'a',title:'A'}),node('b','task.edit',{taskId:'b',title:'B'},['a']),node('c','inventory.read',{domain:'routines'},['a']),node('d','focus.start',{minutes:25},['b','c']),node('e','audio.pause',{},['d']),node('f','inventory.read',{domain:'reminders'})]};}
async function fixture(run,options={}){const restore=installWorkflowIndexedDbModel(options),account=uuid();try{await setMeta(account,'userProfile',{id:account});const r=review(account),key=LOCAL_GRAPH_PREFIX+r.id;const install=(p=permit)=>installReviewedLocalGraph(r,current,p),claim=(id,p=permit,live=current)=>claimLocalGraphNode(r,id,live,p),inspect=()=>inspectLocalGraph(r,current),record=(claim,state='applied',extra={})=>recordLocalGraphNode(r,{id:claim.node.id,operationId:claim.node.operationId,token:claim.claim.token,state,evidenceId:'ack:'+claim.node.id,...extra},current);await run({account,r,key,install,claim,inspect,record});}finally{setDevicePolicy(false);await clearAccountData(account);restore();}}
test('six-node graph durably admits fan-out, fan-in, independent nodes and multiple terminal capabilities',async()=>fixture(async f=>{
 assert.equal(await f.install(),true);assert.deepEqual(readyLocalGraphNodes(await f.inspect()),['a','f']);assert.equal(await f.claim('d'),null);
 const a=await f.claim('a'),independent=await f.claim('f');assert.ok(a&&independent);assert.equal(await f.claim('a'),null);assert.deepEqual(readyLocalGraphNodes(await f.inspect()),[]);
 assert.equal(await f.record(a),true);assert.deepEqual(readyLocalGraphNodes(await f.inspect()),['b','c']);const [b,c]=await Promise.all([f.claim('b'),f.claim('c')]);assert.ok(b&&c);assert.equal(await f.record(c),true);assert.equal(await f.claim('d'),null);assert.equal(await f.record(b),true);
 const d=await f.claim('d');assert.ok(d);assert.equal(await f.claim('e'),null);assert.equal(await f.record(d),true);const e=await f.claim('e');assert.ok(e);assert.equal(await f.record(e),true);assert.equal(await f.record(independent),true);assert.ok((await f.inspect()).progress.every(p=>p.state==='applied'));
 assert.equal(await f.install(),true);assert.equal(await f.claim('a'),null);assert.deepEqual(readyLocalGraphNodes(await f.inspect()),[]);
}));
test('concurrent claims serialize and exact duplicate acknowledgement is idempotent',async()=>fixture(async f=>{
 await f.install();const attempts=await Promise.all([f.claim('a'),f.claim('a'),f.claim('a')]);assert.equal(attempts.filter(Boolean).length,1);const a=attempts.find(Boolean);assert.equal(await f.record(a,'applied',{token:uuid()}),false);assert.equal(await f.record(a,'applied',{operationId:uuid()}),false);assert.equal(await f.record(a),true);assert.equal(await f.record(a),true);assert.equal(await f.record(a,'rejected'),false);assert.equal(await f.record(a,'applied',{evidenceId:'different'}),false);
}));
test('uncertain or rejected claims never replay or release descendants; unrelated nodes can proceed',async()=>fixture(async f=>{
 await f.install();const a=await f.claim('a');assert.equal(await f.record(a,'uncertain'),true);assert.equal(await f.claim('a'),null);assert.equal(await f.claim('b'),null);assert.equal(await f.claim('d'),null);assert.equal(await f.record(a,'applied'),false);const x=await f.claim('f');assert.equal(await f.record(x,'rejected'),true);assert.equal(await f.claim('f'),null);assert.deepEqual(readyLocalGraphNodes(await f.inspect()),[]);
}));
test('cancellation and claims share one transaction and preserve already admitted effects',async()=>fixture(async f=>{
 await f.install();const a=await f.claim('a');const [cancelled,late]=await Promise.all([cancelWaitingLocalGraphNodes(f.r,current),f.claim('f')]);assert.equal(cancelled,5);assert.equal(late,null);assert.equal(await f.record(a),true);assert.equal(await cancelWaitingLocalGraphNodes(f.r,current),0);assert.equal(await f.claim('b'),null);assert.deepEqual((await f.inspect()).progress.map(p=>p.state),['applied','cancelled','cancelled','cancelled','cancelled','cancelled']);
}));
test('exact review, original session, profile and trusted capability validator are required',async()=>fixture(async f=>{
 assert.equal(await f.install(()=>false),false);assert.equal(await f.inspect(),null);assert.equal(await f.install(),true);assert.equal(await f.claim('a',()=>false),null);assert.equal(await f.claim('a',permit,()=>false),null);
 const altered=structuredClone(f.r);altered.nodes[0].input.title='substituted';assert.equal(await installReviewedLocalGraph(altered,current,permit),false);assert.equal(await claimLocalGraphNode(altered,'a',current,permit),null);assert.equal(await claimLocalGraphNode({...f.r,nonce:uuid()},'a',current,permit),null);
 await setMeta(f.account,'userProfile',{id:uuid()});assert.equal(await f.claim('a'),null);await setMeta(f.account,'userProfile',{id:f.account});setDevicePolicy(true);await assert.rejects(f.claim('a'),/ownership/);
}));
test('expired review and corrupted or non-closed graphs fail closed',async()=>fixture(async f=>{
 const expired={...f.r,reviewedAt:Date.now()-100,expires:Date.now()-1};assert.equal(await installReviewedLocalGraph(expired,current,permit),false);
 for(const modify of [r=>r.nodes[0].dependsOn=['d'],r=>r.nodes[1].dependsOn=['missing'],r=>r.nodes[1].operationId=r.nodes[0].operationId,r=>r.nodes[0].input={$result:{stepId:'x'}},r=>r.nodes.push({...r.nodes[0]})]){const bad=structuredClone(f.r);modify(bad);assert.equal(await installReviewedLocalGraph(bad,current,permit),false);}
 await f.install();const journal=await f.inspect();journal.progress[3]={state:'claimed',claim:{token:uuid(),at:Date.now()}};assert.equal(decodeLocalGraphJournal(journal),null);await setMeta(f.account,f.key,journal);assert.equal(await f.claim('a'),null);assert.equal(await f.install(),false);
}));
test('failed persistence rolls back admission and acknowledgement, a recovered claim is never reclaimed',async()=>{let fail=false;await fixture(async f=>{
 await f.install();fail=true;await assert.rejects(f.claim('a'));fail=false;assert.equal((await f.inspect()).progress[0].state,'waiting');const a=await f.claim('a');fail=true;await assert.rejects(f.record(a));fail=false;assert.equal((await f.inspect()).progress[0].state,'claimed');assert.equal(await f.claim('a'),null);assert.equal(await f.claim('b'),null);assert.equal(await f.record(a),true);
 },{beforePut:v=>{if(fail&&v.key?.startsWith(LOCAL_GRAPH_PREFIX))throw Error('fault');}});});
test('recorded evidence cannot precede the parent acknowledgement or change claim identity',async()=>fixture(async f=>{
 await f.install();const a=await f.claim('a');await f.record(a);const b=await f.claim('b');const j=await getMeta(f.account,f.key);j.progress[0].recordedAt=b.claim.at+1;assert.equal(decodeLocalGraphJournal(j),null);assert.equal(await f.record(b,'applied',{evidenceId:''}),false);assert.equal((await f.inspect()).progress[1].state,'claimed');
}));
test('expired review blocks new claims but exact late evidence can be recorded without reopening admission',async()=>fixture(async f=>{
 await f.install();const a=await f.claim('a'),clock=Date.now;try{Date.now=()=>f.r.expires+1;assert.equal(await f.claim('f'),null);assert.equal(await f.record(a),true);assert.equal(await f.claim('b'),null);assert.equal((await f.inspect()).progress[0].state,'applied');}finally{Date.now=clock;}
}));
test('account graph capacity refuses new reviews without deleting historical claims',async()=>fixture(async f=>{
 await f.install();await f.claim('a');for(let i=0;i<255;i++)await setMeta(f.account,LOCAL_GRAPH_PREFIX+uuid(),{legacy:true});assert.equal(await installReviewedLocalGraph(review(f.account),current,permit),false);assert.equal((await f.inspect()).progress[0].state,'claimed');assert.equal(await f.install(),true);
}));

async function fill(account,prefix,count) {
 await localTransaction(account,['meta'],'readwrite',tx=>{const meta=tx.objectStore('meta');for(let i=0;i<count;i++)meta.put({key:prefix+uuid(),value:{legacy:true}});return()=>undefined;});
}
async function atTime(now,run) {const clock=Date.now;try{Date.now=()=>now;await run();}finally{Date.now=clock;}}
test('capacity archives an expired graph exactly, freezes unadmitted nodes even after clock rollback and keeps status',async()=>fixture(async f=>{
 await f.install();const a=await f.claim('a');await f.record(a);const old=await f.inspect();await fill(f.account,LOCAL_GRAPH_PREFIX,255);
 await atTime(f.r.expires+1,async()=>{assert.equal(await installReviewedLocalGraph(review(f.account),current,permit),true);});
 assert.equal(await getMeta(f.account,f.key),null);const archive=await getMeta(f.account,LOCAL_GRAPH_ARCHIVE_PREFIX+f.r.id);assert.deepEqual(archive.journal,old);assert.equal(archive.archivedAt,f.r.expires+1);
 assert.deepEqual(await readLocalGraph(f.account,f.r.id,current),{journal:old,archived:true});assert.deepEqual(await f.inspect(),old);assert.equal(await f.install(),false);assert.equal(await f.claim('b'),null);assert.equal(await cancelWaitingLocalGraphNodes(f.r,current),null);assert.equal(await f.record(a),true);
}));
test('expired unresolved or contradictory-outbox graphs are retained, not archived',async()=>{for(const mode of ['claimed','uncertain','rejected','outbox','alarm'])await fixture(async f=>{
 await f.install();const a=await f.claim('a');if(mode!=='claimed')await f.record(a,mode==='outbox'||mode==='alarm'?'applied':mode,mode==='alarm'?{evidenceId:'focus-start:25:UNCERTAIN'}:{});
 if(mode==='outbox')await putOutboxMutation(f.account,{clientMutationId:a.node.operationId,operation:'UPDATE_TASK',entityType:'TASK',entityId:'a',payload:{},createdAt:Date.now(),retries:0});
 await fill(f.account,LOCAL_GRAPH_PREFIX,255);await atTime(f.r.expires+1,async()=>assert.equal(await installReviewedLocalGraph(review(f.account),current,permit),false));assert.ok(await getMeta(f.account,f.key));assert.equal(await getMeta(f.account,LOCAL_GRAPH_ARCHIVE_PREFIX+f.r.id),null);
});});
test('archive capacity and corrupt duplicate archive key fail closed',async()=>{for(const mode of ['full','collision'])await fixture(async f=>{
 await f.install();await fill(f.account,LOCAL_GRAPH_PREFIX,255);if(mode==='full')await fill(f.account,LOCAL_GRAPH_ARCHIVE_PREFIX,4096);else await setMeta(f.account,LOCAL_GRAPH_ARCHIVE_PREFIX+f.r.id,{malformed:true});
 await atTime(f.r.expires+1,async()=>assert.equal(await installReviewedLocalGraph(review(f.account),current,permit),false));assert.ok(await getMeta(f.account,f.key));if(mode==='collision')assert.equal(await f.inspect(),null);
});});
test('archival and new review insertion roll back together on storage failure',async()=>{let target;await fixture(async f=>{
 await f.install();await fill(f.account,LOCAL_GRAPH_PREFIX,255);await atTime(f.r.expires+1,async()=>{const r=review(f.account);target=LOCAL_GRAPH_PREFIX+r.id;await assert.rejects(installReviewedLocalGraph(r,current,permit));assert.ok(await getMeta(f.account,f.key));assert.equal(await getMeta(f.account,LOCAL_GRAPH_ARCHIVE_PREFIX+f.r.id),null);assert.equal(await getMeta(f.account,target),null);target=undefined;assert.equal(await installReviewedLocalGraph(r,current,permit),true);});
},{beforePut:v=>{if(v.key===target)throw Error('quota');}});});
