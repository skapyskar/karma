import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {createJiti} from './prisma-jiti.mjs';

test('Fam creation binds reviewed price before debit or creation',async()=>{
 globalThis.routineTestUser={id:'owner'};let count=3;const charges=[],creates=[];
 globalThis.routineRoutePrisma={fam:{count:async()=>count,create:async query=>{creates.push(query);return {id:'f',name:query.data.name};}},user:{updateMany:async query=>{charges.push(query);return {count:1};}}};
 const fixture=name=>fileURLToPath(new URL(`./fixtures/${name}`,import.meta.url));
 const jiti=createJiti(import.meta.url,{alias:{'@/lib/api':fixture('routine-auth.ts'),'@/lib/db':fixture('routine-route-db.ts'),'@/lib/activeDeviceRequest':fixture('routine-active-device.ts'),'@':fileURLToPath(new URL('../src',import.meta.url))}});
 const {POST}=await jiti.import('../src/app/api/fam/create/route.ts');
 const create=(expectedCost,account='owner')=>POST(new Request('http://localhost/api/fam/create',{method:'POST',headers:{'Content-Type':'application/json','X-Karma-Account':account},body:JSON.stringify({name:'Study',expectedCost})}));
 assert.equal((await create(250,'other')).status,403);
 assert.equal((await create(-1)).status,400);
 assert.equal((await create(0)).status,409);assert.equal(charges.length,0);assert.equal(creates.length,0);
 const paid=await create(250);assert.equal(paid.status,200);assert.equal((await paid.json()).costPaid,250);assert.equal(charges.length,1);
 count=0;assert.equal((await create(250)).status,409);assert.equal(charges.length,1);assert.equal(creates.length,1);
 const free=await create(0);assert.equal(free.status,200);assert.equal((await free.json()).costPaid,0);assert.equal(charges.length,1);
});
