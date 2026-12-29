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
const { taskCopyForDestination } = await import("../src/lib/assistant/taskDuplication.ts");
const { pasteScheduleConflict } = await import("../src/lib/taskClipboard.ts");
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

test("offline named task copies are preflighted and queued through the account outbox",async()=>{
  const source={...task,description:"",venue:null,tier:"B",category:"ACADEMICS",repeatDays:null,allocatedDuration:null,frequency:1,
    plannedDate:new Date(),scheduledDate:null,deadline:null,deadlineTime:null,plannedStartTime:null,plannedEndTime:null};
  const {runtime,state}=fixture({readSnapshot:async account=>({tasks:[source],userProfile:{id:account}})});
  const result=await runtime.runLocalTaskCommand("a",{kind:"duplicate",title:"Compiler",destination:"DAILY"});
  assert.match(result.text,/Queued 1 copy on this device/i);
  assert.equal(state.calls.length,1);
  assert.equal(state.calls[0][0],"createMany");
  assert.deepEqual(state.calls[0][2].map(({title,type})=>({title,type})),[{title:"Compiler",type:"DAILY"}]);
});

test("independent offline copy primitives queue together after every source is resolved",async()=>{
  const compiler={...task,description:"",venue:null,tier:"B",category:"ACADEMICS",repeatDays:null,allocatedDuration:null,frequency:1,
    plannedDate:new Date(),scheduledDate:null,deadline:null,deadlineTime:null,plannedStartTime:null,plannedEndTime:null};
  const review={...compiler,id:"review",title:"Review",version:3};
  const {runtime,state}=fixture({readSnapshot:async account=>({tasks:[compiler,review],userProfile:{id:account}})});
  const result=await runtime.runLocalTaskCommand("a",{kind:"compound",actions:[
    {kind:"duplicate",title:"Compiler",destination:"BACKLOG"},
    {kind:"duplicate",title:"Review",destination:"WEEKLY"},
  ]});
  assert.match(result.text,/Queued 2 copies/);
  assert.equal(state.calls.length,1);
  assert.deepEqual(state.calls[0][2].map(({title,type})=>({title,type})),[
    {title:"Compiler",type:"BACKLOG"},{title:"Review",type:"WEEKLY"},
  ]);
});

test("offline copy reports a fenced account transition without exposing the prior account result",async()=>{
  const source={...task,description:"",venue:null,tier:"B",category:"ACADEMICS",repeatDays:null,allocatedDuration:null,frequency:1,
    plannedDate:new Date(),scheduledDate:null,deadline:null,deadlineTime:null,plannedStartTime:null,plannedEndTime:null};
  let state;
  const f=fixture({readSnapshot:async account=>({tasks:[source],userProfile:{id:account}}),
    createTasks:async(account,payloads)=>{state.calls.push(["createMany",account,payloads]);state.account="b";return queued;}});
  state=f.state;
  const result=await f.runtime.runLocalTaskCommand("a",{kind:"duplicate",title:"Compiler",destination:"BACKLOG"});
  assert.match(result.text,/active account changed/i);
  assert.doesNotMatch(result.text,/Compiler/);
  assert.equal(state.calls.length,1);
  assert.equal(state.calls[0][1],"a");
});

test("offline copy ambiguity or schedule collision prevents every batched write",async()=>{
  const source={...task,description:"",venue:null,tier:"B",category:"ACADEMICS",repeatDays:null,allocatedDuration:null,frequency:1,
    plannedDate:null,scheduledDate:null,deadline:null,deadlineTime:null,plannedStartTime:null,plannedEndTime:null};
  const ambiguous=fixture({readSnapshot:async account=>({tasks:[source,{...source,id:"t2",version:2}],userProfile:{id:account}})});
  const ambiguousReply=await ambiguous.runtime.runLocalTaskCommand("a",{kind:"compound",actions:[
    {kind:"create",title:"New item",list:"backlog"},{kind:"duplicate",title:"Compiler",destination:"DAILY"},
  ]});
  assert.match(ambiguousReply.text,/more than one task/i);
  assert.equal(ambiguous.state.calls.length,0);

  const referenceDate=new Date();
  const timeZone=Intl.DateTimeFormat().resolvedOptions().timeZone||"UTC";
  const timedSource={...source,plannedDate:referenceDate,plannedStartTime:new Date(referenceDate.getTime()+60*60_000),
    plannedEndTime:new Date(referenceDate.getTime()+2*60*60_000)};
  const candidate=taskCopyForDestination(timedSource,7,"DAILY",timeZone,referenceDate);
  assert.equal(candidate.ok,true);
  const occupied={id:"busy",title:"Occupied",type:"DAILY",version:1,plannedStartTime:candidate.input.plannedStartTime,
    plannedEndTime:candidate.input.plannedEndTime,repeatDays:null};
  assert.match(pasteScheduleConflict({...candidate.input,pasteTimeZone:timeZone},[occupied]),/Time clash/i);
  const conflict=fixture({readSnapshot:async account=>({tasks:[timedSource,occupied],userProfile:{id:account}})});
  const conflictReply=await conflict.runtime.runLocalTaskCommand("a",{kind:"duplicate",title:"Compiler",destination:"DAILY"});
  assert.match(conflictReply.text,/Time clash/i);
  assert.equal(conflict.state.calls.length,0);
});

test("manual task editor fields update through one version-bound offline mutation",async()=>{
  const {runtime,state}=fixture();
  const result=await runtime.runLocalTaskCommand("a",{kind:"editFields",target:"Compiler",updates:{
    venue:"Room 402",allocatedDuration:25,frequency:3,
  }});
  assert.match(result.text,/Updated “Compiler” details/i);
  assert.deepEqual(state.calls,[[
    "update","a",{taskId:"t",expectedVersion:7,venue:"Room 402",allocatedDuration:25,frequency:3},
  ]]);
});

test("offline task editor schedule and deadline fields are typed and version-bound",async()=>{
  const daily={...task,type:"DAILY",scheduledDate:new Date("2026-12-28T06:30:00.000Z"),deadlineTime:null};
  const {runtime,state}=fixture({readSnapshot:async account=>({tasks:[daily],userProfile:{id:account}})});
  const scheduledDate=new Date("2026-12-30T12:00:00").toISOString();
  const deadlineTime=new Date("2026-12-30T17:00:00").toISOString();
  const result=await runtime.runLocalTaskCommand("a",{kind:"editFields",target:"Compiler",updates:{scheduledDate,deadlineTime}});
  assert.match(result.text,/Updated “Compiler” details/i);
  assert.deepEqual(state.calls,[[
    "update","a",{taskId:"t",expectedVersion:7,scheduledDate,deadlineTime},
  ]]);
  const weekly=fixture({readSnapshot:async account=>({tasks:[{...daily,type:"WEEKLY"}],userProfile:{id:account}})});
  const rejected=await weekly.runtime.runLocalTaskCommand("a",{kind:"editFields",target:"Compiler",updates:{scheduledDate}});
  assert.match(rejected.text,/Only daily tasks/i);
  assert.equal(weekly.state.calls.length,0);
});

test("offline task-field edits reject ambiguous sources and invalid values before queueing",async()=>{
  const duplicate={...task,id:"t2",version:2};
  const ambiguous=fixture({readSnapshot:async account=>({tasks:[task,duplicate],userProfile:{id:account}})});
  const reply=await ambiguous.runtime.runLocalTaskCommand("a",{kind:"editFields",target:"Compiler",updates:{venue:"Lab"}});
  assert.match(reply.text,/Which task did you mean/i);
  assert.equal(ambiguous.state.calls.length,0);

  const invalid=fixture();
  const invalidReply=await invalid.runtime.runLocalTaskCommand("a",{kind:"editFields",target:"Compiler",updates:{frequency:0,venue:"x".repeat(201)}});
  assert.match(invalidReply.text,/valid venue|repetition count/i);
  assert.equal(invalid.state.calls.length,0);
});

test("offline task-field updates report stale and account-switched writes without claiming a save",async()=>{
  const stale=fixture({updateTask:async()=>null});
  const staleReply=await stale.runtime.runLocalTaskCommand("a",{kind:"editFields",target:"Compiler",updates:{frequency:2}});
  assert.match(staleReply.text,/needs attention|could not queue/i);

  let state;
  const switched=fixture({updateTask:async(...args)=>{state.calls.push(["update",...args]);state.account="b";return queued;}});
  state=switched.state;
  const switchedReply=await switched.runtime.runLocalTaskCommand("a",{kind:"editFields",target:"Compiler",updates:{venue:"Lab"}});
  assert.match(switchedReply.text,/active account changed/i);
  assert.doesNotMatch(switchedReply.text,/Updated|Lab/);
  assert.equal(state.calls.length,1);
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
