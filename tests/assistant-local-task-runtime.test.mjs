import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
registerHooks({resolve(specifier, context, nextResolve) {
  if (specifier.startsWith(".") && !specifier.endsWith(".ts") && context.parentURL &&
    existsSync(fileURLToPath(new URL(`${specifier}.ts`, context.parentURL)))) return nextResolve(`${specifier}.ts`, context);
  return nextResolve(specifier, context);
}});
const { createLocalTaskRuntime } = await import("../src/lib/assistant/localTaskRuntime.ts");
const task = {id:"t", title:"Compiler", type:"BACKLOG", version:7, isCompleted:false};
const queued = {success:true,syncState:"queued"};
const sync = {state:"synced",pendingCount:0,conflicts:[],lastSyncAt:new Date().toISOString(),lastFailureCode:null};
function fixture(overrides={}) {
  const state={account:"a", epoch:0, calls:[]};
  const effect = name => async (...args) => {state.calls.push([name,...args]); return queued;};
  const ports={activeAccount:()=>state.account,accountEpoch:()=>state.epoch,readSnapshot:async account=>({tasks:[task],userProfile:{id:account}}),
    readSync:async()=>sync,readOutbox:async()=>[],synchronize:effect("sync"),isOnline:()=>false,confirmDuration:()=>null,
    createTask:async (...args)=>{state.calls.push(["create",...args]);return {...queued,task:{id:"new"}};},
    createTasks:effect("createMany"),updateTask:effect("update"),updateTasks:effect("updateMany"),createAndUpdateTasks:effect("batch"),
    completeTask:effect("complete"),uncompleteTask:effect("undo"),deleteTask:effect("delete"),setHabitOccurrenceSkipped:effect("skip"),...overrides};
  return {state,ports,runtime:createLocalTaskRuntime(ports)};
}
test("headless local commands read and mutate through explicit account ports without a DOM",async()=>{
  const {runtime,state}=fixture();
  const list=await runtime.runLocalTaskCommand("a",{kind:"list",list:"backlog"});
  assert.match(list.text,/Compiler/); assert.equal(list.references.userId,"a");
  const result=await runtime.runLocalTaskCommand("a",{kind:"complete",target:"Compiler"});
  assert.match(result.text,/queued to sync/);
  assert.deepEqual(state.calls,[["complete","a",{taskId:"t",durationMet:false,expectedVersion:7}]]);
});
test("no confirmation surface does not grant duration credit or mutate the task",async()=>{
  const {runtime,state}=fixture({readSnapshot:async()=>({tasks:[{...task,allocatedDuration:25}],userProfile:{id:"a"}})});
  assert.match((await runtime.runLocalTaskCommand("a",{kind:"complete",target:"Compiler"})).text,/No progress was changed/);
  assert.deepEqual(state.calls,[]);
});
test("explicit negative duration answer preserves the original normal completion semantics",async()=>{
  const {runtime,state}=fixture({readSnapshot:async()=>({tasks:[{...task,allocatedDuration:25}],userProfile:{id:"a"}}),confirmDuration:async()=>false});
  await runtime.runLocalTaskCommand("a",{kind:"complete",target:"Compiler"});
  assert.deepEqual(state.calls,[["complete","a",{taskId:"t",durationMet:false,expectedVersion:7}]]);
});
test("account changes during confirmation prevent completion in either account",async()=>{
  let state;const f=fixture({readSnapshot:async()=>({tasks:[{...task,allocatedDuration:25}],userProfile:{id:"a"}}),confirmDuration:async()=>{state.account="b";return true;}});state=f.state;
  assert.match((await f.runtime.runLocalTaskCommand("a",{kind:"complete",target:"Compiler"})).text,/account changed/);
  assert.deepEqual(state.calls,[]);
});
test("account changes while reading sync status suppress old private task output",async()=>{
  let state;const f=fixture({readSync:async()=>{state.account="b";return sync;}});state=f.state;
  const reply=await f.runtime.runLocalTaskCommand("a",{kind:"list",list:"backlog"});
  assert.match(reply.text,/account changed/); assert.doesNotMatch(reply.text,/Compiler/);assert.equal(reply.references,undefined);
});
test("wrong account is rejected before accessing storage",async()=>{
  const {runtime}=fixture({readSnapshot:async()=>assert.fail("must not read")});
  assert.match((await runtime.runLocalTaskCommand("b",{kind:"list",list:"backlog"})).text,/account changed/);
});
test("a mutation finishing after account switch reports uncertainty and never repeats",async()=>{
  let state;const f=fixture({completeTask:async (...args)=>{state.calls.push(args);state.account="b";return queued;}});state=f.state;
  const reply=await f.runtime.runLocalTaskCommand("a",{kind:"complete",target:"Compiler"});
  assert.match(reply.text,/Check the current account and sync status/);assert.doesNotMatch(reply.text,/Compiler/);assert.equal(state.calls.length,1);
});
test("delete remains a versioned preview until explicit approval",async()=>{
  const {runtime,state}=fixture();const {deleteProposal}=await runtime.runLocalTaskCommand("a",{kind:"delete",target:"Compiler"});
  assert.equal(deleteProposal.version,7);assert.deepEqual(state.calls,[]);
  assert.match(await runtime.approveLocalDelete("a",{...deleteProposal,version:6}),/changed/);assert.deepEqual(state.calls,[]);
  assert.match(await runtime.approveLocalDelete("a",deleteProposal),/queued to sync/);assert.deepEqual(state.calls,[["delete","a","t",7]]);
});
test("offline retry reports pending state without invoking synchronization",async()=>{
  const {runtime,state}=fixture();assert.match((await runtime.runLocalTaskCommand("a",{kind:"retrySync"})).text,/offline/);assert.deepEqual(state.calls,[]);
});

test("sign-out and sign-in to the same account invalidate pending confirmation",async()=>{
  let state;const f=fixture({readSnapshot:async()=>({tasks:[{...task,allocatedDuration:25}],userProfile:{id:"a"}}),confirmDuration:async()=>{state.epoch+=2;return true;}});state=f.state;
  assert.match((await f.runtime.runLocalTaskCommand("a",{kind:"complete",target:"Compiler"})).text,/account changed/);
  assert.deepEqual(state.calls,[]);
});
