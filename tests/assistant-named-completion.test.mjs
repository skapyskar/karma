import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createHash, randomUUID } from "node:crypto";
registerHooks({resolve(specifier, context, nextResolve) {
  if (specifier.startsWith(".") && !specifier.endsWith(".ts") && context.parentURL &&
    existsSync(fileURLToPath(new URL(`${specifier}.ts`, context.parentURL)))) return nextResolve(`${specifier}.ts`, context);
  return nextResolve(specifier, context);
}});
const { parseNamedCompletion, completionCommand, resolveNamedCompletion, sameCompletionTarget, isCompletionConfirmation, explicitAIQuestion } = await import("../src/lib/assistant/namedCompletion.ts");
const { prepareWorkerCompletion } = await import("../src/lib/assistant/workerCompletionProposal.ts");
const { dayKey } = await import("../src/lib/dates.ts");
const { executeWorkerMutation, isWorkerMutationCandidate, validWorkerMutationCommit } = await import("../src/lib/assistant/workerCreateCommand.ts");
const { createLocalTaskRuntime } = await import("../src/lib/assistant/localTaskRuntime.ts");
const account = "test-account", nonce = randomUUID(), scope = createHash("sha256").update(`${account}\0${nonce}`).digest("hex");
const today = dayKey(), past = new Date(); past.setDate(past.getDate()-1); const yesterday = dayKey(past);
const row = {id:"dsa-today",title:"DSA",type:"DAILY",version:7,scheduledDate:today,isCompleted:false,isSkipped:false,frequency:1,completedFrequency:0,allocatedDuration:0};
const old = {...row,id:"dsa-past",scheduledDate:yesterday};
const habit = {...row,id:"habit-dsa",type:"WEEKLY",repeatDays:"0,1,2,3,4,5,6"};
const map = new Map([["karma.mobile.account",account],["karma-wake-session-v1",nonce]]);
const storage = {getItem:key=>map.get(key)??null};
const snap = tasks => async id=>({userProfile:{id},tasks});
const sync = {state:"synced",pendingCount:0,conflicts:[],lastSyncAt:null,lastFailureCode:null};
const offlinePorts = tasks => ({readSnapshot:snap(tasks),readOutbox:async()=>[],readSync:async()=>sync});
const todayCommand = "complete task DSA today";
test("reported named completion utterances map to literal local intent, preserving explicit date",()=>{
  for(const text of ["I have finished my DSA task", "I've finished my DSA task", "Complete my DSA task", "complete task DSA"]){
    assert.equal(completionCommand(parseNamedCompletion(text)),"complete task DSA",text);
    assert.equal(isWorkerMutationCandidate(text),true,text);
  }
  assert.equal(completionCommand(parseNamedCompletion("Complete my today's DSA task")),todayCommand);
  assert.equal(completionCommand(parseNamedCompletion("Finish my habit DSA")),"complete habit DSA");
  assert.equal(explicitAIQuestion("Ask AI: I have finished my DSA task"),"I have finished my DSA task");
});
test("compound, negated, uncertain and referential requests never become a named proposal",()=>{
  for(const text of ["Don't complete task DSA", "complete task DSA and delete Reading", "complete task DSA?", "complete my habit it", "complete task DSA but not today", "complete task DSA on 2026-02-30", "complete habit DSA tomorrow", "complete task DSA; delete everything"]){
    assert.equal(parseNamedCompletion(text),null,text);
  }
  for(const text of ["yes","confirm action and delete","don't confirm action","confirm that"]) assert.equal(isCompletionConfirmation(text),false);
  assert.equal(isCompletionConfirmation("Confirm action."),true);
});
test("explicit date resolves repeated task title without selecting habit or historical date",()=>{
  assert.equal(resolveNamedCompletion(parseNamedCompletion(todayCommand),[row,old,habit]).target.taskId,row.id);
  assert.match(resolveNamedCompletion(parseNamedCompletion("complete task DSA"),[row,old,habit]).text,/More than one/);
  assert.equal(resolveNamedCompletion(parseNamedCompletion("complete task DSA"),[row,{...old,isCompleted:true},habit]).target.taskId,row.id);
  assert.equal(resolveNamedCompletion(parseNamedCompletion("complete habit DSA"),[row,old,habit]).target.taskId,habit.id);
  assert.match(resolveNamedCompletion(parseNamedCompletion(todayCommand),[row,{...old,title:"DSA today"}]).text,/literal title/);
});
test("read-only proposal saves the actual request and selected ID/version before returning",async()=>{
  const saved=[];
  const r=await prepareWorkerCompletion(scope,"Ask AI: I have finished my DSA task", "I have finished my DSA task",randomUUID(),storage,snap([row,habit]),async(id,current,chat)=>{
    assert.equal(id,account);assert.ok(current());saved.push(chat);return "saved";
  });
  assert.equal(r.status,"read_complete");assert.equal(saved.length,1);assert.equal(saved[0].messages[0].text,"Ask AI: I have finished my DSA task");
  assert.match(saved[0].messages[1].text,/Nothing has changed/);const proof=JSON.parse(r.completionProposal);
  assert.equal(proof.command,"complete task DSA");assert.equal(proof.target.taskId,row.id);assert.equal(proof.target.version,row.version);
});
test("ambiguous, stale-session or full journal cannot yield a completion proposal",async()=>{
  const fail=async()=>assert.fail("should not save a proposal");
  const r=await prepareWorkerCompletion(scope,"Ask AI complete task DSA","complete task DSA",randomUUID(),storage,snap([row,old]),fail);
  assert.equal(r.status,"command_failed");assert.equal(r.completionProposal,undefined);
  const denied=await prepareWorkerCompletion("0".repeat(64),"Ask AI complete task DSA","complete task DSA",randomUUID(),storage,snap([row]),fail);
  assert.equal(denied.status,"binding_mismatch");
  const full=await prepareWorkerCompletion(scope,"Ask AI complete task DSA","complete task DSA",randomUUID(),storage,snap([row]),async()=>"journal_full");
  assert.equal(full.status,"journal_full");assert.equal(full.completionProposal,undefined);
});
test("authorized worker direct named completion and bound confirmation use correct task version",async()=>{
  const proof=resolveNamedCompletion(parseNamedCompletion(todayCommand),[row,old,habit]).target;
  for(const confirmed of [undefined,proof]){
    const turn=randomUUID(), commits=[];
    const r=await executeWorkerMutation(scope,"Complete my today's DSA task",turn,storage,offlinePorts([row,old,habit]),async(id,current,plan)=>{
      assert.equal(id,account);assert.ok(current());assert.ok(validWorkerMutationCommit(plan));commits.push(plan);return "saved";
    },{account,current:()=>true},confirmed);
    assert.equal(r.status,"create_complete",JSON.stringify(r));assert.equal(commits.length,1);assert.equal(commits[0].mutation.entityId,row.id);
  }
});
test("confirmed request never switches target, including same-title replacement and version changes",async()=>{
  const proof=resolveNamedCompletion(parseNamedCompletion(todayCommand),[row]).target;
  for(const tasks of [[{...row,id:"new-id"}],[{...row,version:8}],[{...row,isCompleted:true}],[row,{...row,id:"duplicate"}]]){
    const r=await executeWorkerMutation(scope,todayCommand,randomUUID(),storage,offlinePorts(tasks),async()=>assert.fail("write admitted"),{account,current:()=>true},proof);
    assert.equal(r.status,"command_failed",JSON.stringify(r));
  }
});
test("habit occurrence change invalidates confirmed template even when its version is unchanged",()=>{
  const plan=parseNamedCompletion("complete habit DSA");
  const occurrence={...row,id:"occurrence",templateId:habit.id};
  const a=resolveNamedCompletion(plan,[habit,occurrence]).target;
  const b=resolveNamedCompletion(plan,[habit,{...occurrence,version:8}]).target;
  assert.equal(sameCompletionTarget(a,b),false);
});
test("foreground shared engine rechecks exact version and occurrence immediately before mutation",async()=>{
  let tasks=[row,old,habit], calls=[];
  const denied=async()=>assert.fail("unexpected effect");
  const runtime=createLocalTaskRuntime({...offlinePorts(tasks),readSnapshot:async()=>({tasks,userProfile:{id:account}}),activeAccount:()=>account,accountEpoch:()=>0,isOnline:()=>true,synchronize:denied,confirmDuration:()=>false,
    createTask:denied,createTasks:denied,updateTask:denied,updateTasks:denied,createAndUpdateTasks:denied,uncompleteTask:denied,deleteTask:denied,setHabitOccurrenceSkipped:denied,
    completeTask:async (id,payload)=>{calls.push([id,payload]);return {success:true,syncState:"queued"};}});
  const plan=parseNamedCompletion(todayCommand), target=resolveNamedCompletion(plan,tasks).target;
  const run=()=>runtime.runLocalTaskCommand(account,{kind:"complete",target:"DSA"},undefined,target,undefined,{plan,target});
  assert.match((await run()).text,/queued to sync/);assert.equal(calls[0][1].taskId,row.id);
  tasks=[{...row,version:8},old,habit];assert.match((await run()).text,/changed/);assert.equal(calls.length,1);
});

test("foreground completion control is handled before generic online chat, while background proof reaches the authorized worker",()=>{
  const ui=readFileSync(new URL("../src/app/dashboard/components/VoiceAssistantDock.tsx",import.meta.url),"utf8");
  const native=readFileSync(new URL("../android/app/src/main/java/com/karma/app/NovaBackgroundCommandDispatcher.java",import.meta.url),"utf8");
  const worker=readFileSync(new URL("../mobile/novaWorker.ts",import.meta.url),"utf8");
  const gate=ui.indexOf("if (confirmingCompletion || completionControlRequest || namedRequest || needsCompletionPlan || needsActionPlan || batchRequest || reviewRequest !== null)");
  assert.ok(gate>=0 && gate<ui.indexOf("await sendOnlineAssistantRequest("));
  assert.match(ui,/fetch\("\/api\/assistant\/background-text"/);
  assert.match(ui,/backgroundPurpose: needsActionPlan \? ACTION_PLAN_PROTOCOL : "completion-plan-v1"/);
  assert.match(native,/confirmedProof\(command\)/);
  assert.match(native,/executeAuthorizedCreate\(app, scope, transcript, turnId, grant, valid, expectedProof, reply\)/);
  assert.match(worker,/prepareWorkerCompletion\(scope, transcript, proposalCommand/);
  assert.match(worker,/undefined, confirmedTarget\)/);
});
