// Actual route handlers and PostgreSQL; synthetic authentication/provider only.
import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {Pool} from 'pg';
import {PrismaPg} from '@prisma/adapter-pg';
import {createJiti} from './prisma-jiti.mjs';
const url = new URL(process.env.KARMA_TEST_DATABASE_URL ?? '');
assert.equal(url.hostname, '127.0.0.1');
assert.equal(url.pathname, '/karma_test');
assert.equal(process.env.DATABASE_URL, url.href);
assert.notEqual(process.env.KARMA_ENFORCE_ACTIVE_DEVICE, '1');
const jiti = createJiti(import.meta.url, {alias:{'@':fileURLToPath(new URL('../src',import.meta.url)), '@/lib/api':fileURLToPath(new URL('./fixtures/routine-auth.ts',import.meta.url))}});
const {PrismaClient} = await jiti.import('../prisma/generated/client.ts');
const pool = new Pool({connectionString:url.href});
const db = new PrismaClient({adapter:new PrismaPg(pool)});
globalThis.prisma = db;
const users = [];
const realFetch = globalThis.fetch;
try {
  for (let i=0;i<2;i++) users.push(await db.user.create({data:{email:`${randomUUID()}@example.invalid`}}));
  const [user,other]=users;
  globalThis.routineTestUser=user;
  await db.assistantSettings.create({data:{userId:user.id,onlineEnabled:true,aiChatProvider:'openrouter'}});
  const {POST:run} = await jiti.import('../src/app/api/assistant/routines/[routineId]/run/route.ts');
  const {reviewedRoutineIdentity} = await jiti.import('../src/lib/assistant/reviewedRoutineSpec.ts');
  const {POST:background} = await jiti.import('../src/app/api/assistant/background-text/route.ts');
  const {GET:status} = await jiti.import('../src/app/api/assistant/workflow/route.ts');
  const {BACKGROUND_ANSWER_KEY,BACKGROUND_ANSWER_WINDOW_MS} = await jiti.import('../src/lib/assistant/backgroundAnswerRecovery.ts');
  const title=`Review fixture ${randomUUID()}`;
  const routine=await db.assistantRoutine.create({data:{userId:user.id,name:'Reviewed backend fixture',normalizedName:'reviewed backend fixture',version:1,stepsJson:[{capabilityId:'tasks.create',input:{title}}]}});
  const fingerprint=r=>createHash('sha256').update(reviewedRoutineIdentity(r.id,r.name,r.version,r.stepsJson)).digest('hex');
  const requestId=randomUUID();
  const body={confirmed:true,expectedVersion:1,requestId,reviewedServerOnly:true,reviewedFingerprint:fingerprint(routine)};
  const invoke=(fields, id=routine.id, account=user.id)=>run(new Request('http://localhost/api/assistant/routines/test/run',{method:'POST',headers:{'Content-Type':'application/json','X-Karma-Account':account},body:JSON.stringify(fields)}),{params:Promise.resolve({routineId:id})});
  assert.equal((await invoke({...body,reviewedFingerprint:'0'.repeat(64)})).status,409);
  assert.equal((await invoke({...body,expectedVersion:2})).status,409);
  assert.equal((await invoke(body,routine.id,other.id)).status,403);
  const count=()=>db.task.count({where:{userId:user.id,title}});
  assert.equal(await count(),0);
  assert.equal(await db.assistantRoutineRun.count({where:{userId:user.id,requestId}}),0);
  const device=await db.assistantRoutine.create({data:{userId:user.id,name:'Device fixture',normalizedName:'device fixture',version:1,stepsJson:[{capabilityId:'focus.start',input:{minutes:25,taskSelection:'none'}}]}});
  assert.equal((await invoke({...body,requestId:randomUUID(),reviewedFingerprint:fingerprint(device)},device.id)).status,409);
  const first=await invoke(body), result=await first.json();
  assert.equal(first.status,200,JSON.stringify(result));assert.equal(result.status,'COMPLETED');assert.equal(await count(),1);
  const replay=await (await invoke(body)).json();assert.equal(replay.runId,result.runId);assert.equal(await count(),1);
  const changed=await db.assistantRoutine.update({where:{id:routine.id},data:{stepsJson:[{capabilityId:'tasks.create',input:{title:'Changed fixture'}}]}});
  assert.notEqual(fingerprint(changed),body.reviewedFingerprint);
  assert.equal((await invoke({...body,requestId:randomUUID()})).status,409);
  globalThis.routineTestUser=other;
  assert.equal((await invoke(body,routine.id,other.id)).status,404);
  globalThis.routineTestUser=user;
  console.log('PASS: exact reviewed routine, changed inputs, account binding and idempotent execution');

  // All network calls in this process are intercepted. No provider key or live network.
  const fixtureKey='synthetic-reviewed-account-key', fixtureModel='openrouter/free';
  const {sealOpenRouterKey}=await jiti.import('../src/lib/assistant/openRouterConnection.ts');
  await db.assistantConnection.create({data:{userId:user.id,model:fixtureModel,
    encryptedKey:sealOpenRouterKey(user.id,fixtureKey)}});
  let calls=0;
  const plan={kind:'task_graph',edits:[{kind:'prioritize',target:'DSA',tier:'A'},{kind:'prioritize',target:'OS',tier:'S'}]};
  const question='review task graph give DSA a high priority then give OS urgent priority then start focus for 25 minutes';
  const answer='Redis is an in-memory data store.';
  globalThis.fetch=async(input,init)=>{
    assert.equal(String(input),'https://openrouter.ai/api/v1/chat/completions');
    assert.equal(init.headers.Authorization,`Bearer ${fixtureKey}`);
    calls++;
    const payload=JSON.parse(init.body);assert.equal(payload.model,fixtureModel);assert.equal(payload.tools,undefined);assert.equal(payload.stream,false);
    const message=payload.messages.at(-1).content;
    assert.ok([question,'Explain Redis'].includes(message));
    return Response.json({choices:[{message:{content:message===question?JSON.stringify(plan):answer},finish_reason:'stop'}]});
  };
  const post=(id,fields)=>background(new Request('http://localhost/api/assistant/background-text',{method:'POST',headers:{'Content-Type':'application/json','X-Karma-Account':user.id},body:JSON.stringify({message:'Explain Redis',requestId:id,startBefore:Date.now()+20000,...fields})}));
  const lookup=(id,view='background-answer',account=user.id)=>status({nextUrl:new URL(`http://localhost/api/assistant/workflow?view=${view}&requestId=${id}`),headers:new Headers({'X-Karma-Account':account})});
  const taskCount=await db.task.count({where:{userId:user.id}});
  const planId=randomUUID();const planned=await post(planId,{message:question,backgroundPurpose:'action-plan-v1'});assert.equal(planned.status,200);const planResult=await planned.json();assert.equal(planResult.workflowStatus,'COMPLETED');assert.deepEqual(JSON.parse(planResult.reply),plan);assert.equal((await lookup(planId)).status,404);
  assert.equal(await db.task.count({where:{userId:user.id}}),taskCount);
  const answerId=randomUUID();const sent=await post(answerId,{recoverAnswer:true});assert.equal(sent.status,200);const original=await sent.json();assert.equal(original.workflowStatus,'COMPLETED');
  const recovered=await lookup(answerId);assert.equal(recovered.status,200);assert.equal((await recovered.json()).reply,original.reply);assert.equal(recovered.headers.get('Cache-Control'),'private, no-store');
  const delivery=await (await lookup(answerId,'delivery')).json();assert.equal(delivery.reply,undefined);assert.equal(delivery[BACKGROUND_ANSWER_KEY],undefined);
  const workflow=await db.assistantWorkflow.findUniqueOrThrow({where:{userId_requestId:{userId:user.id,requestId:answerId}}});
  assert.equal(workflow.outcomeJson[BACKGROUND_ANSWER_KEY].reply,original.reply);
  const events=await db.assistantWorkflowEvent.findMany({where:{workflowId:workflow.id}});assert.ok(events.every(e=>!JSON.stringify(e.detailsJson).includes(answer)));
  assert.equal((await post(answerId,{recoverAnswer:true})).status,409);assert.equal(calls,2);
  assert.equal((await lookup(answerId,'background-answer',other.id)).status,403);
  globalThis.routineTestUser=other;assert.equal((await lookup(answerId,'background-answer',other.id)).status,404);globalThis.routineTestUser=user;
  const ordinaryId=randomUUID();assert.equal((await post(ordinaryId,{})).status,200);assert.equal((await lookup(ordinaryId)).status,404);
  await db.assistantWorkflow.update({where:{id:workflow.id},data:{outcomeJson:{...workflow.outcomeJson,[BACKGROUND_ANSWER_KEY]:{...workflow.outcomeJson[BACKGROUND_ANSWER_KEY],savedAt:Date.now()-BACKGROUND_ANSWER_WINDOW_MS-1000}}}});
  assert.equal((await lookup(answerId)).status,404);assert.equal(calls,3);
  assert.equal(await db.task.count({where:{userId:user.id}}),taskCount);
  console.log('PASS: tool-free graph plan, exact original answer recovery, opt-in isolation, expiry and no provider replay');
} finally {
  globalThis.fetch=realFetch;
  try {for (const u of users) await db.user.delete({where:{id:u.id}});} finally {await db.$disconnect();await pool.end();}
}
