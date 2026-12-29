import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {createJiti} from './prisma-jiti.mjs';

test('Fam deletion rechecks owner role and authoritative owner before deleting',async()=>{
 globalThis.routineTestUser={id:'owner'};let role='ADMIN',ownerId='owner';const deletes=[];
 globalThis.routineRoutePrisma={famMembership:{findUnique:async()=>({role})},fam:{findUniqueOrThrow:async()=>({ownerId}),delete:async q=>{deletes.push(q);return {};}}};
 const fixture=name=>fileURLToPath(new URL(`./fixtures/${name}`,import.meta.url));
 const jiti=createJiti(import.meta.url,{alias:{'@/lib/api':fixture('routine-auth.ts'),'@/lib/db':fixture('routine-route-db.ts'),'@/lib/activeDeviceRequest':fixture('routine-active-device.ts'),'@/lib/famMembershipTransaction':fixture('fam-route-transaction.ts'),'@':fileURLToPath(new URL('../src',import.meta.url))}});
 const {DELETE}=await jiti.import('../src/app/api/fam/[famId]/delete/route.ts');
 const remove=()=>DELETE(new Request('http://localhost/api/fam/f/delete',{method:'DELETE',headers:{'X-Karma-Account':'owner'}}),{params:Promise.resolve({famId:'f'})});
 assert.equal((await remove()).status,403);role='OWNER';ownerId='other';assert.equal((await remove()).status,409);assert.equal(deletes.length,0);
 ownerId='owner';const response=await remove();assert.equal(response.status,200);assert.deepEqual(await response.json(),{success:true});assert.deepEqual(deletes,[{where:{id:'f'}}]);
});
