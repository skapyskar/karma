import assert from 'node:assert/strict';
import test from 'node:test';
import { setDevicePolicy,setDeviceProof,setDeviceWritable,makeClientProof,clearDeviceProof,assertDeviceWritable,beginLocalTaskWrite,canQueueOfflineTaskWrites } from '../src/lib/activeDeviceClient.ts';
import {registerHooks} from 'node:module';
import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
registerHooks({resolve(s,c,n){if(s.startsWith('.')&&!s.endsWith('.ts')&&c.parentURL&&existsSync(fileURLToPath(new URL(`${s}.ts`,c.parentURL))))return n(`${s}.ts`,c);return n(s,c);}});
const {enqueueOfflineMutation,enqueueOfflineTaskBatch}=await import('../src/lib/offline/syncEngine.ts');
import { getOutbox,getMeta,setMeta,clearAccountData } from '../src/lib/offline/db.ts';
import { installWorkflowIndexedDbModel } from './fixtures/workflow-indexeddb-model.mjs';
const account='offline-owner';
const create=()=>enqueueOfflineMutation(account,'CREATE_TASK','TASK','local_a',{id:'local_a',title:'Study'});
const batch=()=>enqueueOfflineTaskBatch(account,[{operation:'CREATE_TASK',entityId:'local_b',payload:{id:'local_b',title:'Review'}}]);
async function fixture(run){
  const descriptors=Object.fromEntries(['navigator','document'].map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
  const network={onLine:false},view={visibilityState:'visible'};
  for(const [key,value] of [['navigator',network],['document',view]]) Object.defineProperty(globalThis,key,{value,configurable:true});
  const restore=installWorkflowIndexedDbModel();
  const lease=(key='lease')=>makeClientProof(account,'holder',key,Date.now(),performance.now());
  const enable=(android=true)=>{setDevicePolicy(true,android);setDeviceProof(lease());setDeviceWritable(true);};
  try{await setMeta(account,'userProfile',{id:account});enable();await run({network,view,lease,enable});}
  finally{setDevicePolicy(false);await clearAccountData(account);restore();for(const [key,d] of Object.entries(descriptors)){if(d)Object.defineProperty(globalThis,key,d);else delete globalThis[key];}}
}
test('live foreground offline task writes queue but ordinary device effects still require connectivity',()=>fixture(async()=>{
  assert.equal(canQueueOfflineTaskWrites(account),true);assert.throws(()=>assertDeviceWritable(account));
  await create();await batch();const rows=await getOutbox(account);assert.equal(rows.length,2);assert.ok(rows[1].createdAt>rows[0].createdAt);assert.equal(await getMeta(account,'offlineSince'),rows[0].createdAt);
}));
test('wrong account, hidden view, web policy and expired proof reject offline writes',()=>fixture(async({view,enable,lease})=>{
  assert.throws(()=>beginLocalTaskWrite('other'));view.visibilityState='hidden';await assert.rejects(create());view.visibilityState='visible';
  enable(false);await assert.rejects(batch());enable();setDeviceProof({...lease(),deadline:Date.now()-1});await assert.rejects(create());assert.equal((await getOutbox(account)).length,0);
}));
test('offline admission requires exact cached account profile and atomic rollback',()=>fixture(async()=>{
  await setMeta(account,'userProfile',{id:'other'});await assert.rejects(create());await assert.rejects(batch());assert.deepEqual(await getOutbox(account),[]);assert.equal(await getMeta(account,'offlineSince'),null);
}));
test('revocation and replacement lease before the storage callback prevent admission',()=>fixture(async({enable,lease})=>{
  const first=create();clearDeviceProof();await assert.rejects(first);enable();const second=batch();setDeviceProof(lease('replacement'));await assert.rejects(second);assert.deepEqual(await getOutbox(account),[]);
}));
test('policy reset and switching revoke captured guards, same lease renewal does not',()=>fixture(async({enable,lease})=>{
  const check=beginLocalTaskWrite(account);setDeviceProof(lease());assert.doesNotThrow(()=>check(account));setDeviceWritable(false);assert.throws(()=>check(account));setDeviceWritable(true);assert.throws(()=>check(account));enable();assert.throws(()=>check(account));
}));
test('return online preserves original network write guard, never extends expired proof',()=>fixture(async({network,lease})=>{
  network.onLine=true;assert.doesNotThrow(()=>assertDeviceWritable(account));await create();setDeviceProof({...lease(),monotonicDeadline:performance.now()-1});await assert.rejects(batch());assert.equal((await getOutbox(account)).length,1);
}));
