import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {createJiti} from './prisma-jiti.mjs';

test('Fam removal rechecks current roles and ownership at confirmation',async()=>{
 globalThis.routineTestUser={id:'caller',username:'caller'};
 let callerRole='ADMIN',targetRole='MEMBER',ownerId='owner',present=true;
 const deletions=[],activities=[];
 globalThis.routineRoutePrisma={famMembership:{
  findUnique:async({where})=>where.userId_famId.userId==='caller'?{role:callerRole}:present?{role:targetRole,user:{username:'target',name:'Target'}}:null,
  delete:async query=>{deletions.push(query);present=false;return {};},
 },fam:{findUniqueOrThrow:async()=>({ownerId})},famActivity:{create:async query=>{activities.push(query);return {};}}};
 const fixture=name=>fileURLToPath(new URL(`./fixtures/${name}`,import.meta.url));
 const jiti=createJiti(import.meta.url,{alias:{'@/lib/api':fixture('routine-auth.ts'),'@/lib/db':fixture('routine-route-db.ts'),'@/lib/activeDeviceRequest':fixture('routine-active-device.ts'),'@/lib/famMembershipTransaction':fixture('fam-route-transaction.ts'),'@':fileURLToPath(new URL('../src',import.meta.url))}});
 const {POST}=await jiti.import('../src/app/api/fam/[famId]/kick/route.ts');
 const remove=(target='target')=>POST(new Request('http://localhost/api/fam/f/kick',{method:'POST',headers:{'Content-Type':'application/json','X-Karma-Account':'caller'},body:JSON.stringify({userId:target})}),{params:Promise.resolve({famId:'f'})});
 assert.equal((await remove('caller')).status,400);
 targetRole='ADMIN';assert.equal((await remove()).status,403);
 targetRole='MEMBER';ownerId='target';assert.equal((await remove()).status,403);
 ownerId='owner';callerRole='MEMBER';assert.equal((await remove()).status,403);
 assert.equal(deletions.length,0);
 callerRole='ADMIN';const response=await remove();assert.equal(response.status,200);assert.deepEqual(await response.json(),{success:true});
 assert.deepEqual(deletions,[{where:{userId_famId:{userId:'target',famId:'f'}}}]);assert.equal(activities.length,1);
 assert.equal((await remove()).status,404);assert.equal(deletions.length,1);assert.equal(activities.length,1);
});
