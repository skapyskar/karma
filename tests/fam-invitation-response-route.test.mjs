import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {createJiti} from './prisma-jiti.mjs';

test('invitation response rechecks recipient expiry and issuer authority before membership changes',async()=>{
 globalThis.routineTestUser={id:'recipient',username:'recipient'};
 let invite={id:'i',famId:'f',status:'PENDING',invitedUserId:'recipient',invitedById:'issuer',expiresAt:new Date('2099-01-01')};
 let issuerRole='ADMIN',alreadyMember=false;const updates=[],creates=[];
 globalThis.routineRoutePrisma={famInvite:{findUnique:async()=>({...invite}),update:async({data})=>{updates.push(data);Object.assign(invite,data);return {...invite};}},famMembership:{findUnique:async({where})=>where.userId_famId.userId==='issuer'?{role:issuerRole}:alreadyMember?{role:'MEMBER'}:null,create:async q=>{creates.push(q);return {};},count:async()=>1,findMany:async()=>[]},famGoal:{count:async()=>0},famAchievement:{findMany:async()=>[],createMany:async()=>({count:0})},famActivity:{create:async()=>({})}};
 const fixture=name=>fileURLToPath(new URL(`./fixtures/${name}`,import.meta.url));
 const jiti=createJiti(import.meta.url,{alias:{'@/lib/api':fixture('routine-auth.ts'),'@/lib/db':fixture('routine-route-db.ts'),'@/lib/activeDeviceRequest':fixture('routine-active-device.ts'),'@/lib/famMembershipTransaction':fixture('fam-route-transaction.ts'),'@':fileURLToPath(new URL('../src',import.meta.url))}});
 const {POST}=await jiti.import('../src/app/api/fam/invite/respond/route.ts');
 const respond=(action='decline',account='recipient')=>POST(new Request('http://localhost/api/fam/invite/respond',{method:'POST',headers:{'Content-Type':'application/json','X-Karma-Account':account},body:JSON.stringify({inviteId:'i',action})}));
 assert.equal((await respond('accept','other')).status,403);
 invite.invitedUserId='other';assert.equal((await respond()).status,403);invite.invitedUserId='recipient';
 issuerRole='MEMBER';assert.equal((await respond()).status,403);issuerRole='ADMIN';assert.equal(updates.length,0);
 invite.expiresAt=new Date('2000-01-01');assert.equal((await respond()).status,410);assert.equal(updates.at(-1).status,'EXPIRED');
 invite={...invite,status:'PENDING',expiresAt:new Date('2099-01-01')};
 const response=await respond();assert.equal(response.status,200);assert.deepEqual(await response.json(),{success:true});assert.equal(updates.at(-1).status,'DECLINED');assert.equal(creates.length,0);
 const count=updates.length;assert.equal((await respond()).status,404);assert.equal(updates.length,count);
 invite.status='PENDING';alreadyMember=true;
 const existing=await respond('accept');assert.equal(existing.status,200);assert.deepEqual(await existing.json(),{success:true,alreadyMember:true});assert.equal(creates.length,0);
 invite.status='PENDING';alreadyMember=false;
 const accepted=await respond('accept');assert.equal(accepted.status,200);assert.deepEqual(await accepted.json(),{success:true});
 assert.deepEqual(creates,[{data:{userId:'recipient',famId:'f',role:'MEMBER'}}]);assert.equal(invite.status,'ACCEPTED');
 assert.equal((await respond('accept')).status,404);assert.equal(creates.length,1);

});
