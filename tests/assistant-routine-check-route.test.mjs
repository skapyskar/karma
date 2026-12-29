import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {createJiti} from './prisma-jiti.mjs';

test('checking an interrupted routine run cannot start or resume work',async()=>{
 globalThis.routineTestUser={id:'owner'};let prior=null;let writes=0;
 const routine={id:'routine-1',userId:'owner',name:'Study prep',version:3,enabled:true,stepsJson:[{capabilityId:'productivity.history.read',input:{days:7}}]};
 globalThis.routineRoutePrisma={assistantRoutine:{findFirst:async q=>{assert.equal(q.where.userId,'owner');return routine;}},assistantRoutineRun:{findUnique:async q=>{assert.equal(q.where.userId_requestId.userId,'owner');return prior;},create:async()=>{writes++;throw new Error('must not start');}}};
 const fixture=name=>fileURLToPath(new URL(`./fixtures/${name}`,import.meta.url));
 const jiti=createJiti(import.meta.url,{alias:{'@/lib/api':fixture('routine-auth.ts'),'@/lib/db':fixture('routine-route-db.ts'),'@/lib/activeDeviceRequest':fixture('routine-active-device.ts'),'@':fileURLToPath(new URL('../src',import.meta.url))}});
 const {POST}=await jiti.import('../src/app/api/assistant/routines/[routineId]/run/route.ts');
 const check=()=>POST(new Request('http://localhost/api/assistant/routines/routine-1/run',{method:'POST',headers:{'Content-Type':'application/json','X-Karma-Account':'owner'},body:JSON.stringify({confirmed:true,expectedVersion:3,requestId:'request-123',checkOnly:true})}),{params:Promise.resolve({routineId:'routine-1'})});
 assert.equal((await check()).status,404);assert.equal(writes,0);
 prior={id:'run-1',routineId:'routine-1',routineVersion:3,status:'RUNNING',resultsJson:[]};
 const response=await check();assert.equal(response.status,200);assert.equal((await response.json()).status,'RUNNING');assert.equal(writes,0);
 routine.enabled=false;routine.version=4;assert.equal((await check()).status,200);assert.equal(writes,0);
 prior.routineId='other';assert.equal((await check()).status,409);assert.equal(writes,0);
});
