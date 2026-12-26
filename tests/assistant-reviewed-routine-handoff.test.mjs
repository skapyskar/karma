import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID as id,createHash} from 'node:crypto';
import {registerHooks} from 'node:module';
import {existsSync,readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
registerHooks({resolve(s,c,n){if(s.startsWith('.')&&!s.endsWith('.ts')&&c.parentURL&&existsSync(fileURLToPath(new URL(`${s}.ts`,c.parentURL))))return n(`${s}.ts`,c);return n(s,c);}});
const {installWorkflowIndexedDbModel}=await import('./fixtures/workflow-indexeddb-model.mjs');
const {parseLocalWorkflow,resolveLocalWorkflow}=await import('../src/lib/assistant/localWorkflow.ts');
const {completionDrafts,describeCompletionDraft}=await import('../src/lib/assistant/durableCompletion.ts');
const {commitReviewedWorkflow}=await import('../src/lib/assistant/localWorkflowCommit.ts');
const {reconcileWorkflowAck,WORKFLOW_RECEIPT_PREFIX,LATEST_WORKFLOW_KEY}=await import('../src/lib/offline/workflowReceipts.ts');
const {readReviewedInventory}=await import('../src/lib/assistant/inventoryWorkflowHandoff.ts');
const {setMeta,getMeta,getOutbox,putTasks,clearAccountData}=await import('../src/lib/offline/db.ts');
const current=()=>true, ordered='rename DSA to Algorithms and then set OS to tier A and then list routines';
const json=(data)=>new Response(JSON.stringify(data),{status:200});
async function fixture(command,run,options={}){const restore=installWorkflowIndexedDbModel(options),account=id(),nonce=id();try{
 const rows=[{id:'dsa',userId:account,title:'DSA',type:'DAILY',tier:'C',version:1},{id:'os',userId:account,title:'OS',type:'DAILY',tier:'C',version:2}];await setMeta(account,'userProfile',{id:account});await putTasks(account,rows);
 const plan=parseLocalWorkflow(command),targets=resolveLocalWorkflow(plan,rows),draft=await completionDrafts.saveWorkflow(account,nonce,id(),plan,targets,current);assert.ok(draft);assert.match(describeCompletionDraft(draft),/no reminder is scheduled and no routine is run/);assert.equal(await commitReviewedWorkflow(account,nonce,draft.proof,id(),current),'saved');
 const key=WORKFLOW_RECEIPT_PREFIX+draft.proof.proposalId,receipt=()=>getMeta(account,key);
 const ack=async(i,state='APPLIED')=>{const r=await receipt(),m=(await getOutbox(account)).find(m=>m.clientMutationId===r.steps[i].mutationId);assert.ok(m);await reconcileWorkflowAck(account,m,{clientMutationId:m.clientMutationId,status:state,...(state==='APPLIED'&&{data:{...rows[i],...m.payload,version:rows[i].version+1}})},()=>{});};
 const read=(request,domain=plan.inventoryAfter,live=current)=>readReviewedInventory(account,nonce,domain,live,request);
 await run({account,nonce,receipt,ack,read,key,command:(text,request,live=current)=>reviewedRoutineCommand(account,nonce,text,live,request)});
 }finally{await clearAccountData(account);restore();}}
const {reviewedRoutineCommand,reservedReviewedRoutine,parseReviewedRoutineCommand}=await import('../src/lib/assistant/reviewedRoutineHandoff.ts');
const {reviewedRoutineIdentity,reviewedRoutineSteps}=await import('../src/lib/assistant/reviewedRoutineSpec.ts');
const routine={id:'routine-one',name:'Study plan',enabled:true,version:3,steps:[{capabilityId:'tasks.create',input:{title:'Study'}},{capabilityId:'tasks.priority.resolve',input:{}}]};
const list=(rows=[routine],version=1)=>json({reviewedServerRoutineVersion:version,routines:rows});
const preview='preview reviewed routine Study plan';
const ready=async f=>{await f.ack(0);await f.ack(1);await f.read(async()=>list());};
const review=async f=>{const result=await f.command(preview,async()=>list());assert.match(result,/version 3/);assert.match(result,/tasks.create/);return result.match(/run reviewed routine [a-f0-9-]+/)[0];};
const result=(body,extra={})=>json({routineId:routine.id,routineVersion:routine.version,requestId:body.requestId,runId:'run-one',status:'COMPLETED',results:routine.steps.map((s,i)=>({ordinal:i+1,capabilityId:s.capabilityId,ok:true})),...extra});
test('reviewed routine requires acknowledged ordered prerequisites, exact preview and one-shot run',async()=>fixture(ordered,async f=>{
 const no=async()=>{throw Error('must not call');};assert.match(await f.command(preview,no),/No matching/);await f.ack(0);assert.match(await f.command(preview,no),/No matching/);await f.ack(1);assert.match(await f.command(preview,no),/No matching/);await f.read(async()=>list());const cmd=await review(f);let calls=0;
 const run=async(path,init)=>{calls++;assert.equal(path,'/api/assistant/routines/routine-one/run');assert.equal(init.method,'POST');assert.equal(init.headers['X-Karma-Account'],f.account);const b=JSON.parse(init.body);assert.equal(b.expectedVersion,3);assert.equal(b.reviewedServerOnly,true);assert.equal(b.reviewedFingerprint,createHash('sha256').update(reviewedRoutineIdentity(routine.id,routine.name,routine.version,routine.steps)).digest('hex'));assert.equal(b.requestId,cmd.split(' ').at(-1));return result(b);};
 const replies=await Promise.all([f.command(cmd,run),f.command(cmd,run)]);assert.equal(calls,1);assert.equal(replies.filter(x=>x.includes('COMPLETED (recorded)')).length,1);assert.match(await f.command('status of reviewed routine',no),/COMPLETED/);
}));
test('old backend, duplicate name, disabled and device-containing routines cannot be reviewed',async()=>fixture(ordered,async f=>{
 await ready(f);for(const response of [()=>list([routine],0),()=>list([routine,{...routine,id:'other'}]),()=>list([{...routine,enabled:false}]),()=>list([{...routine,steps:[{capabilityId:'focus.start',input:{minutes:25}}]}])])assert.match(await f.command(preview,async()=>response()),/No routine was run/);assert.match(await f.command('status of reviewed routine',async()=>{throw Error('must not call');}),/No routine has been reviewed/);
}));
test('cancel wins before claim, and a different confirmation token cannot admit the run',async()=>fixture(ordered,async f=>{
 await ready(f);const cmd=await review(f);let calls=0;const no=async()=>{calls++;};assert.match(await f.command('run reviewed routine '+id(),no),/No matching/);assert.match(await f.command('cancel reviewed routine',no),/cancelled before admission/);assert.match(await f.command(cmd,no),/No matching/);assert.equal(calls,0);
}));
test('lost or malformed acknowledgement never replays a claimed run',async()=>{
 for(const mode of ['lost','wrong','partial-as-success','revoked'])await fixture(ordered,async f=>{await ready(f);const cmd=await review(f);let calls=0,live=true;const req=async(_p,init)=>{calls++;const b=JSON.parse(init.body);if(mode==='lost')throw Error('lost');if(mode==='revoked')live=false;return result(b,mode==='wrong'?{requestId:id()}:mode==='partial-as-success'?{results:[]}:{});};assert.match(await f.command(cmd,req,()=>live),/could not be durably confirmed/);assert.match(await f.command(cmd,req),/No matching/);assert.equal(calls,1);assert.match(await f.command('status of reviewed routine',req),/outcome uncertain/);});
});
test('superseded workflow, expiry and failed claim block dispatch',async()=>{
 await fixture(ordered,async f=>{await ready(f);const cmd=await review(f);await setMeta(f.account,LATEST_WORKFLOW_KEY,id());assert.match(await f.command(cmd,async()=>{throw Error('must not call');}),/No matching/);});
 await fixture(ordered,async f=>{await ready(f);const cmd=await review(f);const r=await f.receipt();await setMeta(f.account,f.key,{...r,inventoryAfter:{...r.inventoryAfter,expires:Date.now()-1}});assert.match(await f.command(cmd,async()=>{throw Error('must not call');}),/No matching/);});
 await fixture(ordered,async f=>{await ready(f);const cmd=await review(f);let calls=0;assert.match(await f.command(cmd,async()=>{calls++;}),/could not be durably confirmed/);assert.equal(calls,0);},{beforePut:v=>{if(v.key?.startsWith('nova.reviewed-routine.')&&v.value?.state==='claimed')throw Error('fault');}});
});
test('partial server outcome is distinct from completion; exact request binding and server guard',async()=>fixture(ordered,async f=>{
 await ready(f);const cmd=await review(f);assert.match(await f.command(cmd,async(_p,init)=>result(JSON.parse(init.body),{status:'PARTIALLY_COMMITTED',results:[]})),/PARTIALLY_COMMITTED/);assert.match(await f.command('status of reviewed routine',async()=>{}),/PARTIALLY_COMMITTED/);
 assert.ok(reservedReviewedRoutine('run reviewed routine nonsense and pause music'));assert.equal(parseReviewedRoutineCommand(cmd+' and pause music'),null);assert.equal(reviewedRoutineSteps([{capabilityId:'audio.music.control',input:{}}]),false);
 const source=readFileSync(new URL('../src/app/api/assistant/routines/[routineId]/run/route.ts',import.meta.url),'utf8');assert.ok(source.indexOf('body.reviewedServerOnly !== undefined')<source.indexOf('const priorRun ='));assert.match(source,/step.capability.target === "server"/);assert.match(source,/reviewedRoutineIdentity/);
}));
