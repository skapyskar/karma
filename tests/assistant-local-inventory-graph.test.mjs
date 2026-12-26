import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID as uuid} from 'node:crypto';
import {registerHooks} from 'node:module';
import {existsSync,readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
registerHooks({resolve(s,c,n){if(s.startsWith('.')&&!s.endsWith('.ts')&&c.parentURL&&existsSync(fileURLToPath(new URL(`${s}.ts`,c.parentURL))))return n(`${s}.ts`,c);return n(s,c);}});
const {installWorkflowIndexedDbModel}=await import('./fixtures/workflow-indexeddb-model.mjs');
const {setMeta,getMeta,clearAccountData,localTransaction}=await import('../src/lib/offline/db.ts');
const {inventoryGraphCommand,parseInventoryGraphCommand,reservedInventoryGraph}=await import('../src/lib/assistant/localInventoryGraph.ts');
const {LOCAL_GRAPH_PREFIX,LOCAL_GRAPH_ARCHIVE_PREFIX}=await import('../src/lib/assistant/localGraphJournal.ts');
const {setDevicePolicy}=await import('../src/lib/activeDeviceClient.ts');
const json=d=>new Response(JSON.stringify(d),{status:200});
async function fixture(run,opts={}){const restore=installWorkflowIndexedDbModel(opts),account=uuid(),nonce=uuid();try{
 let forbiddenCalls=0;const forbidden=async()=>{forbiddenCalls++;throw Error('unexpected request');};
 await setMeta(account,'userProfile',{id:account});const cmd=(text,req=forbidden,current=()=>true,n=nonce)=>inventoryGraphCommand(account,n,text,current,req);
 const preview=async(mode='then')=>{const text=await cmd(`review inventory graph reminders ${mode} routines`);assert.match(text,/No request was sent/);return text.match(/[a-f0-9-]{36}/)[0];};
 const read=id=>getMeta(account,LOCAL_GRAPH_PREFIX+id);
 const request=async(path,init)=>{assert.equal(init.method,'GET');assert.equal(init.cache,'no-store');assert.equal(init.headers['X-Karma-Account'],account);return path.endsWith('/reminders')?json({reminders:[{id:'a',title:'private reminder'}]}):json({routines:[{id:'b',name:'private routine'},{id:'c',name:'other'}]});};
 await run({account,nonce,cmd,preview,read,request});assert.equal(forbiddenCalls,0);
 }finally{setDevicePolicy(false);await clearAccountData(account);restore();}}
test('exact review grammar permits only the two read domains, no implicit or model-generated effects',()=>{
 assert.equal(parseInventoryGraphCommand('review inventory graph reminders then routines').ordered,true);
 assert.equal(parseInventoryGraphCommand('review inventory graph routines and reminders').ordered,false);
 for(const q of ['review inventory graph reminders and reminders','review inventory graph reminders then focus','review inventory graph reminders then routines and pause music','run inventory graph reminders then routines','run inventory graph nope','please review inventory graph reminders then routines']){assert.equal(parseInventoryGraphCommand(q),null);assert.ok(reservedInventoryGraph(q));}
});
test('review is network-free and explicit run claims each ordered node before the exact GET',async()=>fixture(async f=>{
 const id=await f.preview();assert.match(await f.cmd(`continue inventory graph ${id}`),/not been authorized/);const calls=[];
 const reply=await f.cmd(`run inventory graph ${id}`,async(path,init)=>{calls.push(path);const j=await f.read(id);assert.equal(j.progress[calls.length-1].state,'claimed');if(calls.length===2)assert.equal(j.progress[0].state,'applied');return f.request(path,init);});
 assert.deepEqual(calls,['/api/assistant/reminders','/api/assistant/routines']);assert.match(reply,/reminders: 1 records returned/);assert.match(reply,/routines: 2 records returned/);assert.doesNotMatch(reply,/private/);assert.equal((await f.read(id)).progress[1].state,'applied');assert.match(await f.cmd(`status inventory graph ${id}`),/2 records returned/);await f.cmd(`run inventory graph ${id}`);await f.cmd(`continue inventory graph ${id}`);
}));
test('ordered malformed result blocks descendants; independent branch can proceed',async()=>{for(const mode of ['then','and'])await fixture(async f=>{
 const id=await f.preview(mode);const calls=[];await f.cmd(`run inventory graph ${id}`,async(path,init)=>{calls.push(path);return path.endsWith('/reminders')?json({reminders:[{id:'x',title:'a'},{id:'x',title:'b'}]}):f.request(path,init);});
 assert.equal(calls.length,mode==='then'?1:2);assert.deepEqual((await f.read(id)).progress.map(p=>p.state),['uncertain',mode==='then'?'waiting':'applied']);await f.cmd(`continue inventory graph ${id}`);
 });});
test('concurrent execution cannot duplicate node dispatch; cancellation wins before second claim',async()=>fixture(async f=>{
 const id=await f.preview();let calls=0,enter,release;const entered=new Promise(r=>enter=r),held=new Promise(r=>release=r);
 const task=f.cmd(`run inventory graph ${id}`,async(path,init)=>{calls++;enter();await held;return f.request(path,init);});await entered;await f.cmd(`run inventory graph ${id}`);assert.equal(calls,1);assert.match(await f.cmd(`cancel inventory graph ${id}`),/routines: cancelled/);release();await task;assert.deepEqual((await f.read(id)).progress.map(p=>p.state),['applied','cancelled']);await f.cmd(`continue inventory graph ${id}`);
}));
test('session revocation suppresses counts and recovered claims are not replayed',async()=>fixture(async f=>{
 const id=await f.preview();let live=true;const reply=await f.cmd(`run inventory graph ${id}`,async(path,init)=>{live=false;return f.request(path,init);},()=>live);assert.match(reply,/could not be confirmed/);assert.doesNotMatch(reply,/records returned/);assert.equal((await f.read(id)).progress[0].state,'claimed');assert.match(await f.cmd(`status inventory graph ${id}`,undefined,()=>true,uuid()),/No matching/);await f.cmd(`continue inventory graph ${id}`);
}));
test('failed journal claim prevents GET; failed outcome write prevents further admission',async()=>{for(const stage of ['claimed','applied']){let fail=false;await fixture(async f=>{
 const id=await f.preview();fail=true;let calls=0;const reply=await f.cmd(`run inventory graph ${id}`,async(path,init)=>{calls++;return f.request(path,init);});assert.match(reply,/could not be confirmed/);assert.equal(calls,stage==='claimed'?0:1);assert.deepEqual((await f.read(id)).progress.map(p=>p.state),[stage==='claimed'?'waiting':'claimed','waiting']);
 },{beforePut:v=>{if(fail&&v.key?.startsWith(LOCAL_GRAPH_PREFIX)&&v.value?.progress?.some(p=>p.state===stage))throw Error('fault');}});}});
test('expired reviews, foreign profile, and unsupported graphs fail closed',async()=>fixture(async f=>{
 const id=await f.preview();const clock=Date.now;try{Date.now=()=>clock()+600001;await f.cmd(`run inventory graph ${id}`);}finally{Date.now=clock;}
 await setMeta(f.account,'userProfile',{id:uuid()});await f.cmd(`run inventory graph ${id}`);await setMeta(f.account,'userProfile',{id:f.account});const graph=await f.read(id);graph.review.nodes[1].capabilityId='focus.start';await setMeta(f.account,LOCAL_GRAPH_PREFIX+id,graph);assert.match(await f.cmd(`run inventory graph ${id}`),/No matching/);
}));
test('foreground typed gate and background reservation precede provider routing',()=>{
 const dock=readFileSync(new URL('../src/app/dashboard/components/VoiceAssistantDock.tsx',import.meta.url),'utf8'),worker=readFileSync(new URL('../mobile/novaWorker.ts',import.meta.url),'utf8');
 assert.match(dock,/if \(reservedInventoryGraph\(trimmed\)\)[\s\S]*?!spoken && !notification && !importedDocument && !buttonChoice && current\(\) \?\s*await inventoryGraphCommand/);
 assert.ok(worker.indexOf('if (reservedInventoryGraph(transcript))')<worker.indexOf('const explicit = mode'));assert.match(worker,/if \(reservedInventoryGraph\(transcript\)\) \{\s*finish\(mode === "dispatch_read"/);
});

test('archived inventory review is permanently closed even after clock rollback and remains inspectable',async()=>fixture(async f=>{
 const id=await f.preview();const old=await f.read(id);await localTransaction(f.account,['meta'],'readwrite',tx=>{for(let i=0;i<255;i++)tx.objectStore('meta').put({key:LOCAL_GRAPH_PREFIX+uuid(),value:{legacy:true}});return()=>undefined;});const clock=Date.now;try{Date.now=()=>old.review.expires+1;await f.preview();}finally{Date.now=clock;}
 assert.equal(await f.read(id),null);assert.deepEqual((await getMeta(f.account,LOCAL_GRAPH_ARCHIVE_PREFIX+id)).journal,old);assert.match(await f.cmd(`status inventory graph ${id}`),/Archived historical graph/);assert.match(await f.cmd(`run inventory graph ${id}`),/No further execution is allowed/);assert.match(await f.cmd(`continue inventory graph ${id}`),/No further execution is allowed/);
}));
