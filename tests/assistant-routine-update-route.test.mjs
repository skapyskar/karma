import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {createJiti} from './prisma-jiti.mjs';

test('confirmed routine definition updates use account/version CAS and preserve version history',async()=>{
 const row={id:'r',userId:'owner',name:'Study prep',normalizedName:'study prep',version:3,stepsJson:[{capabilityId:'productivity.history.read',input:{days:7}}],deletedAt:null};
 const writes=[],versions=[];
 globalThis.routineTestUser={id:'owner'};
 globalThis.routineRoutePrisma={assistantRoutine:{
  findFirst:async({where})=>where.userId===row.userId&&where.id===row.id?{...row}:null,
  updateMany:async q=>{writes.push(q);assert.equal(q.where.userId,'owner');assert.equal(q.where.version,row.version);Object.assign(row,q.data);return {count:1};},
  findFirstOrThrow:async()=>({...row}),
 },assistantRoutineVersion:{create:async({data})=>{versions.push(data);return data;}}};
 const fixture=name=>fileURLToPath(new URL(`./fixtures/${name}`,import.meta.url));
 const jiti=createJiti(import.meta.url,{alias:{'@/lib/api':fixture('routine-auth.ts'),'@/lib/db':fixture('routine-route-db.ts'),'@/lib/activeDeviceRequest':fixture('routine-active-device.ts'),'@':fileURLToPath(new URL('../src',import.meta.url))}});
 const {PATCH}=await jiti.import('../src/app/api/assistant/routines/route.ts');
 const patch=(body,account='owner')=>PATCH(new Request('http://localhost/api/assistant/routines',{method:'PATCH',headers:{'Content-Type':'application/json','X-Karma-Account':account},body:JSON.stringify(body)}));
 const input={id:'r',expectedVersion:3,name:'Study review',steps:row.stepsJson,confirmed:true};
 assert.equal((await patch(input,'other')).status,403);
 assert.equal((await patch({...input,confirmed:false})).status,409);
 assert.equal((await patch({...input,expectedVersion:2})).status,409);
 assert.equal(writes.length,0);assert.equal(versions.length,0);
 const response=await patch(input);assert.equal(response.status,200);
 const data=await response.json();assert.equal(data.routine.name,'Study review');assert.equal(data.routine.version,4);assert.deepEqual(data.routine.steps,input.steps);
 assert.equal(writes.length,1);assert.equal(versions.length,1);assert.equal(versions[0].routineId,'r');assert.equal(versions[0].version,4);
 assert.equal((await patch(input)).status,409);assert.equal(writes.length,1);assert.equal(versions.length,1);
});
