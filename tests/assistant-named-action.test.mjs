import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createHash, randomUUID } from "node:crypto";
registerHooks({resolve(specifier, context, nextResolve) {
  if (specifier.startsWith(".") && !specifier.endsWith(".ts") && context.parentURL && existsSync(fileURLToPath(new URL(`${specifier}.ts`, context.parentURL)))) return nextResolve(`${specifier}.ts`, context);
  return nextResolve(specifier, context);
}});
const {parseNamedAction, parseNamedEdit, actionLocalCommand, resolveNamedAction, reviewActionRequest, describeNamedAction} = await import("../src/lib/assistant/namedAction.ts");
const {createCompletionDraftStore, completionControl} = await import("../src/lib/assistant/durableCompletion.ts");
const {executeWorkerMutation, validWorkerMutationCommit} = await import("../src/lib/assistant/workerCreateCommand.ts");
const {prepareWorkerCompletion, controlWorkerCompletion} = await import("../src/lib/assistant/workerCompletionProposal.ts");
const {createLocalTaskRuntime} = await import("../src/lib/assistant/localTaskRuntime.ts");
const {dayKey} = await import("../src/lib/dates.ts");
const account="account-a", nonce=randomUUID(), scope=createHash("sha256").update(`${account}\0${nonce}`).digest("hex");
const row={id:"task-dsa",title:"DSA",type:"DAILY",version:7,scheduledDate:dayKey(),isCompleted:false,isSkipped:false,frequency:3,completedFrequency:1,allocatedDuration:0,tier:"C"};
const storage={getItem:key=>({"karma.mobile.account":account,"karma-wake-session-v1":nonce}[key]??null)};
const snapshot=tasks=>async id=>({userProfile:{id},tasks});
const ports=tasks=>({readSnapshot:snapshot(tasks),readSync:async()=>({state:"synced",pendingCount:0,conflicts:[],lastSyncAt:null,lastFailureCode:null}),readOutbox:async()=>[]});
const cases=[
 ["Rename DSA to Algorithms", "rename DSA to Algorithms", "UPDATE_TASK", "title", "Algorithms"],
 ["make DSA high priority", "set DSA to tier A", "UPDATE_TASK", "tier", "A"],
 ["push DSA back to tomorrow", "move DSA to tomorrow", "UPDATE_TASK", "type", "DAILY"],
 ["undo completion of DSA", "undo completion of DSA", "UNCOMPLETE_TASK", "count", 1],
];
for(const [text,canonical,operation,field,value] of cases){
 test(`review and authorized worker use the same plan: ${text}`,async()=>{
   const plan=parseNamedEdit(text);assert.deepEqual(plan,{kind:"edit",command:canonical});
   const target=resolveNamedAction(plan,[row]).target;assert.equal(target.taskId,row.id);assert.ok(describeNamedAction(plan,target).includes("DSA"));
   const calls=[];const turn=randomUUID();const r=await executeWorkerMutation(scope,canonical,turn,storage,ports([row]),async(a,current,commit)=>{assert.equal(a,account);assert.ok(current());assert.ok(validWorkerMutationCommit(commit));calls.push(commit);return "saved";},{account,current:()=>true},target);
   assert.equal(r.status,"create_complete",JSON.stringify(r));assert.equal(calls.length,1);assert.equal(calls[0].mutation.operation,operation);assert.equal(calls[0].mutation.payload[field],value);assert.equal(calls[0].mutation.entityId,row.id);assert.equal(calls[0].mutation.clientMutationId,turn);
 });
 test(`foreground shares edit guard and exact effect: ${text}`,async()=>{
   let tasks=[row], calls=[];const deny=async()=>assert.fail("unexpected effect");
   const runtime=createLocalTaskRuntime({...ports(tasks),readSnapshot:async()=>({tasks,userProfile:{id:account}}),activeAccount:()=>account,accountEpoch:()=>0,isOnline:()=>true,synchronize:deny,confirmDuration:()=>null,createTask:deny,createTasks:deny,updateTasks:deny,createAndUpdateTasks:deny,completeTask:deny,deleteTask:deny,setHabitOccurrenceSkipped:deny,
    updateTask:async(a,p)=>{calls.push([a,p]);return {success:true,syncState:"queued"}},uncompleteTask:async(a,id,count,version)=>{calls.push([a,{taskId:id,count,expectedVersion:version}]);return {success:true,syncState:"queued"}}});
   const plan=parseNamedEdit(text),target=resolveNamedAction(plan,tasks).target;
   const run=()=>runtime.runLocalTaskCommand(account,actionLocalCommand(plan),undefined,target,undefined,{plan,target});
   assert.match((await run()).text,/queued to sync/);assert.equal(calls[0][1].taskId,row.id);assert.equal(calls[0][1][field],value);
   tasks=[{...row,version:8}];assert.match((await run()).text,/changed/);assert.equal(calls.length,1);
 });
}
test("review grammar rejects destructive, compound, uncertain, referential and unsupported commands",()=>{
 for(const text of ["delete DSA","rename it to OS","rename DSA to OS and delete Reading","do not rename DSA to OS","move DSA to tomorrow?","rename DSA to OS; delete all","change habit Reading to Friday","skip Reading today","create task X","rename all to OS","undo completion of the previous task","set DSA to tier Z"])assert.equal(parseNamedEdit(text),null,text);
 assert.equal(reviewActionRequest("Review action: rename DSA to Algorithms"),"rename DSA to Algorithms");assert.equal(reviewActionRequest("review action"),"");assert.equal(reviewActionRequest("explain Redis"),null);assert.ok(parseNamedAction("complete task DSA"));
 assert.equal(completionControl("Resume action"),"resume");assert.equal(completionControl("Discard action."),"discard");
});
test("no ambiguous, recurring, pending, skipped or stale edit reaches a write",async()=>{
 const plan=parseNamedEdit("rename DSA to Algorithms"),target=resolveNamedAction(plan,[row]).target;
 for(const tasks of [[row,{...row,id:"duplicate"}],[row,{...row,type:"WEEKLY",id:"habit"}],[{...row,_pendingLocal:true}],[{...row,isSkipped:true}],[{...row,type:"WEEKLY"}],[{...row,id:"replacement"}],[{...row,version:9}],[{...row,tier:"S"}]]){
   const r=await executeWorkerMutation(scope,plan.command,randomUUID(),storage,ports(tasks),async()=>assert.fail("unexpected commit"),{account,current:()=>true},target);assert.equal(r.status,"command_failed",JSON.stringify(r));
 }
 assert.match(resolveNamedAction(parseNamedEdit("move DSA to tomorrow"),[{...row,plannedStartTime:"2026-12-22T10:00:00Z"}]).text,/timed/);
 assert.match(resolveNamedAction(parseNamedEdit("undo completion of DSA"),[{...row,completedFrequency:0}]).text,/no completion/);
});
test("edit proposals share durable storage and require one exact single-use claim",async()=>{
 let data=new Map(), queue=Promise.resolve();const tx=(id,update)=>{const next=queue.then(()=>{const c=update(data.get(id));if(c.next===null)data.delete(id);else if(c.next!==undefined)data.set(id,structuredClone(c.next));return structuredClone(c.result)});queue=next.catch(()=>{});return next;};
 const a=createCompletionDraftStore(tx),b=createCompletionDraftStore(tx),current=()=>true, chats=[];
 const save=async(id,valid,chat)=>{assert.equal(id,account);assert.ok(valid());chats.push(chat);return "saved"};
 const p=await prepareWorkerCompletion(scope,"Review action rename DSA to Algorithms","rename DSA to Algorithms",randomUUID(),storage,snapshot([row]),save,a);assert.equal(p.status,"read_complete");assert.match(p.text,/rename DSA.*Algorithms/);const proof=JSON.parse(p.completionProposal);
 const resumed=await controlWorkerCompletion(scope,"Resume action","resume",randomUUID(),storage,snapshot([row]),save,b);assert.equal(resumed.completionProposal,p.completionProposal);assert.equal(chats.length,2);
 assert.equal(await b.claim(account,nonce,{...proof,command:"set DSA to tier S"},current),null);
 const claims=await Promise.all([a.claim(account,nonce,proof,current),b.claim(account,nonce,proof,current)]);assert.equal(claims.filter(Boolean).length,1);
});
test("invalid review cannot become an effect or a proposal",async()=>{
 const r=await prepareWorkerCompletion(scope,"Review action delete DSA","delete DSA",randomUUID(),storage,snapshot([row]),async()=>assert.fail("unexpected chat save"));assert.equal(r.status,"command_failed");assert.equal(r.completionProposal,undefined);
});
test("review is handled before provider routing; native proof dispatch remains authorized",()=>{
 const native=readFileSync(new URL("../android/app/src/main/java/com/karma/app/NovaBackgroundCommandDispatcher.java",import.meta.url),"utf8");
 const worker=readFileSync(new URL("../mobile/novaWorker.ts",import.meta.url),"utf8");
 assert.ok(native.indexOf("NovaWorkerHost.executeDispatchRead(")>=0 && native.indexOf("NovaWorkerHost.executeDispatchRead(")<native.indexOf("NovaBackgroundTextDispatcher.execute(app,"));
 assert.match(worker,/review !== null \? review : explicit && parseNamedAction\(explicit\)/);
 assert.match(worker,/resolveNamedAction\(claimed.plan, binding.snapshot.tasks\)/);
 assert.match(native,/executeAuthorizedCreate\(app, scope, transcript, turnId, grant, valid, expectedProof, reply\)/);
});
