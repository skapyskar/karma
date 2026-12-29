import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createJiti } from './prisma-jiti.mjs';

test('Fam mutations reject account mismatch before parsing or membership mutation',async()=>{
 globalThis.routineTestUser={id:'owner'};
 const fixture=name=>fileURLToPath(new URL(`./fixtures/${name}`,import.meta.url));
 const jiti=createJiti(import.meta.url,{alias:{
  '@/lib/api':fixture('routine-auth.ts'),
  '@/lib/famMembershipTransaction':fixture('fam-transaction-guard.ts'),
  '@/lib/activeDeviceRequest':fixture('routine-active-device.ts'),
  '@/lib/db':fixture('routine-route-db.ts'),
  '@':fileURLToPath(new URL('../src',import.meta.url)),
 }});
 for(const [action,method] of [['leave','POST'],['kick','POST'],['delete','DELETE']]){
  const route=await jiti.import(`../src/app/api/fam/[famId]/${action}/route.ts`);
  const response=await route[method](new Request(`http://localhost/api/fam/example/${action}`,{method,headers:{'X-Karma-Account':'different-account'},body:'invalid json'}),{params:Promise.resolve({famId:'example'})});
  assert.equal(response.status,403,action);
  assert.deepEqual(await response.json(),{error:'Session account changed'},action);
 }
});
