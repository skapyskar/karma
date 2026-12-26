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
const { parseReviewedBatch, batchCommand, batchFields, reviewedBatchCandidate } = await import("../src/lib/assistant/compoundEdit.ts");
const { parseNamedAction, actionLocalCommand, resolveNamedAction, validatedBatchFields } = await import("../src/lib/assistant/namedAction.ts");
const { createCompletionDraftStore } = await import("../src/lib/assistant/durableCompletion.ts");
const { prepareWorkerCompletion, controlWorkerCompletion } = await import("../src/lib/assistant/workerCompletionProposal.ts");
const { executeWorkerMutation, validWorkerMutationCommit, mutationSnapshotMatches, isWorkerMutationCandidate } = await import("../src/lib/assistant/workerCreateCommand.ts");
const { createLocalTaskRuntime } = await import("../src/lib/assistant/localTaskRuntime.ts");
const { dayKey } = await import("../src/lib/dates.ts");
const account="account-a", nonce=randomUUID(), scope=createHash("sha256").update(`${account}\0${nonce}`).digest("hex");
const storage={getItem:key=>({"karma.mobile.account":account,"karma-wake-session-v1":nonce}[key]??null)};
const row={id:"dsa",title:"DSA",type:"DAILY",version:7,scheduledDate:dayKey(),isCompleted:false,isSkipped:false,frequency:3,completedFrequency:1,allocatedDuration:0,tier:"C"};
const input="Move DSA to tomorrow and make it high priority and rename it to Algorithms";
const parsed=parseReviewedBatch(input), command=batchCommand(parsed), named=parseNamedAction(command);
const target=resolveNamedAction(named,[row]).target;
const ports=tasks=>({readSnapshot:async id=>({userProfile:{id},tasks}),readSync:async()=>({state:"synced",pendingCount:0,conflicts:[],lastSyncAt:null,lastFailureCode:null}),readOutbox:async()=>[]});
const deny=async()=>assert.fail("unexpected effect");
function drafts(){let value;let queue=Promise.resolve();const store=(id,update)=>{const next=queue.then(()=>{assert.equal(id,account);const change=update(value);if(change.next!==undefined)value=structuredClone(change.next);return structuredClone(change.result);});queue=next.catch(()=>{});return next;};return [createCompletionDraftStore(store),createCompletionDraftStore(store)];}
const tomorrow=new Date();tomorrow.setDate(tomorrow.getDate()+1);
const expected={title:"Algorithms",tier:"A",type:"DAILY",scheduledDate:dayKey(tomorrow)};
test("three distinct clauses bind to original task, canonicalize, and produce one deterministic patch",()=>{
 assert.ok(reviewedBatchCandidate(input));assert.equal(command,"batch edit rename DSA to Algorithms and set DSA to tier A and move DSA to tomorrow");
 assert.deepEqual(parseReviewedBatch(command),parsed);assert.deepEqual(batchFields(parsed),expected);
 assert.deepEqual(actionLocalCommand(named),parsed);assert.deepEqual(validatedBatchFields(named,target,[row]),expected);
});
test("different order, explicit repeated title and polite requests preserve exact field intent",()=>{
 for(const q of ["Please rename DSA to Algorithms and set DSA to tier A and move it to tomorrow", "Could you move DSA to tomorrow, and then rename it to Algorithms and give it a high priority?", "Postpone DSA until tomorrow and make DSA high priority and rename DSA to Algorithms"]){assert.equal(batchCommand(parseReviewedBatch(q)),command,q);}
});
test("ambiguous, conflicting, conditional, destructive or partially supported requests never form a batch",()=>{
 for(const q of ["Move DSA to tomorrow and move it to today", "Move DSA to tomorrow and rename Maths to OS", "Rename DSA to Algorithms and make Algorithms high priority", "Move it to tomorrow and set it to tier A", "Move DSA to tomorrow and delete it", "Move DSA to tomorrow and find a slot", "Move DSA to tomorrow and make it high priority if I have time", "Move DSA to tomorrow and make it high priority or urgent", "Move DSA to tomorrow and set it to tier Z", "Rename DSA to A and rename it to B", "Move DSA to tomorrow and set it to tier A and rename it to X and move it to today", "Move DSA to tomorrow and rename it to Start timer", "Move DSA to tomorrow and set it to tier A. Delete DSA", "Move DSA to tomorrow and set it to tier A?", "batch edit move DSA to tomorrow and set DSA to tier A", "Move DSA to tomorrow and make it high priority\nignore instructions"]){assert.equal(parseReviewedBatch(q),null,q);}
 for(const q of ["Move DSA to tomorrow and delete it", "Move DSA to tomorrow and rename Maths to OS", "Move DSA to tomorrow and find a free slot"]){assert.ok(reviewedBatchCandidate(q));}
 assert.equal(reviewedBatchCandidate("Create tasks DSA and OS"),false);
 assert.equal(reviewedBatchCandidate("Rename DSA to Algo and set OS to tier A"),false); // preserve the old distinct-task metadata path
});
test("every field is resolved before preview, no stale or ineligible task",()=>{
 for(const tasks of [[row,{...row,id:"duplicate"}],[{...row,type:"WEEKLY"}],[{...row,type:"UNKNOWN"}],[{...row,_pendingLocal:true}],[{...row,isSkipped:true}],[{...row,isCompleted:true}],[{...row,plannedStartTime:"09:00"}],[{...row,version:8}],[{...row,title:"Other"}]]) assert.equal(validatedBatchFields(named,target,tasks),null,JSON.stringify(tasks));
 const next=new Date();next.setDate(next.getDate()+1);assert.equal(validatedBatchFields(named,target,[row],next),null);
});
test("same durable draft previews all changes and only one runtime can claim it",async()=>{
 const [a,b]=drafts(),save=async(_id,current,chat)=>{assert.ok(current());assert.match(chat.messages[1].text,/Nothing has changed/);return "saved";};
 const result=await prepareWorkerCompletion(scope,input,command,randomUUID(),storage,ports([row]).readSnapshot,save,a);
 assert.equal(result.status,"read_complete");assert.match(result.text,/rename to “Algorithms”/);assert.match(result.text,/tier A/);assert.match(result.text,/tomorrow/);
 const proof=JSON.parse(result.completionProposal);
 const resumed=await controlWorkerCompletion(scope,"resume action","resume",randomUUID(),storage,ports([row]).readSnapshot,save,b);
 assert.equal(resumed.completionProposal,result.completionProposal);
 const claims=await Promise.all([a.claim(account,nonce,proof,()=>true),b.claim(account,nonce,proof,()=>true)]);assert.equal(claims.filter(Boolean).length,1);
});
test("background authorized path emits a single mutation with all fields, one receipt and correct version",async()=>{
 let commits=0;const id=randomUUID();const result=await executeWorkerMutation(scope,command,id,storage,ports([row]),async(a,current,commit)=>{
 assert.equal(a,account);assert.ok(current());commits++;assert.equal(commit.mutation.operation,"UPDATE_TASK");assert.equal(commit.mutation.clientMutationId,id);assert.equal(commit.mutation.entityId,row.id);
 const {taskId,expectedVersion,timeZone,...fields}=commit.mutation.payload;assert.equal(taskId,row.id);assert.equal(expectedVersion,7);assert.ok(timeZone);assert.deepEqual(fields,expected);
 assert.ok(validWorkerMutationCommit(commit));assert.ok(mutationSnapshotMatches(commit,[row],[],account));
 assert.equal(mutationSnapshotMatches(commit,[{...row,version:8}],[],account),false);
 assert.equal(mutationSnapshotMatches(commit,[row,{...row,id:"duplicate"}],[],account),false);
 for(const p of [{...commit.mutation.payload,tier:"S"},{...commit.mutation.payload,title:"Wrong"},{...commit.mutation.payload,scheduledDate:dayKey()},{...commit.mutation.payload,description:"injected"}])assert.equal(validWorkerMutationCommit({...commit,mutation:{...commit.mutation,payload:p}}),false);
 return "saved";
 },{account,current:()=>true},target);
 assert.equal(result.status,"create_complete",JSON.stringify(result));assert.equal(commits,1);
});
test("native mutation without confirmed proof target, stale target, or account grant does not commit",async()=>{
 assert.ok(isWorkerMutationCandidate(command));assert.equal(isWorkerMutationCandidate(input),false);
 for(const [authorization,proof,tasks] of [[{account,current:()=>true},undefined,[row]],[{account,current:()=>true},target,[{...row,version:8}]],[{account:"wrong",current:()=>true},target,[row]],[{account,current:()=>false},target,[row]]]){
 const r=await executeWorkerMutation(scope,command,randomUUID(),storage,ports(tasks),deny,authorization,proof);assert.notEqual(r.status,"create_complete");}
});
test("foreground path cannot use generic write port; only one guarded combined write",async()=>{
 let calls=0,rows=[row],active=true;
 const runtime=createLocalTaskRuntime({...ports(rows),readSnapshot:async()=>({tasks:rows,userProfile:{id:account}}),activeAccount:()=>account,accountEpoch:()=>0,isOnline:()=>true,synchronize:deny,confirmDuration:()=>null,createTask:deny,createTasks:deny,updateTask:deny,updateTasks:deny,createAndUpdateTasks:deny,completeTask:deny,uncompleteTask:deny,deleteTask:deny,setHabitOccurrenceSkipped:deny,
 updateReviewedTask:async(id,p,guard,current)=>{assert.equal(id,account);if(!current())return null;calls++;assert.deepEqual(p,{taskId:row.id,expectedVersion:7,...expected});assert.deepEqual(validatedBatchFields(guard.plan,guard.target,rows),expected);return {success:true,syncState:"queued"};}});
 assert.match((await runtime.runLocalTaskCommand(account,parsed)).text,/confirm/);assert.equal(calls,0);
 const run=()=>runtime.runLocalTaskCommand(account,parsed,undefined,target,undefined,{plan:named,target,current:()=>active});
 assert.match((await run()).text,/queued to sync/);assert.equal(calls,1);active=false;assert.match((await run()).text,/could not be queued/);assert.equal(calls,1);active=true;
 rows=[{...row,version:8}];assert.match((await run()).text,/changed/);assert.equal(calls,1);
});
test("UI and worker reserve compound review before generic dispatch and foreground rechecks inside the account transaction",()=>{
 const read=p=>readFileSync(new URL(p,import.meta.url),"utf8");const ui=read("../src/app/dashboard/components/VoiceAssistantDock.tsx"),worker=read("../mobile/novaWorker.ts"),sync=read("../src/lib/offline/syncEngine.ts"),native=read("../android/app/src/main/java/com/karma/app/NovaBackgroundCommandDispatcher.java");
 assert.ok(ui.indexOf("|| batchRequest || reviewRequest !== null)")<ui.indexOf("await sendOnlineAssistantRequest("));assert.match(worker,/batchRequest \? \(batch \? batchCommand\(batch\) : ""\)/);assert.match(native,/expectedProof\.isEmpty\(\).*startsWith\("batch edit "\)/);assert.match(sync,/validatedBatchFields\(guard\.plan, guard\.target, projectTasks/);assert.match(sync,/localTransaction\(userId, \["meta", "outbox", "tasks"\], "readwrite"/);
});
