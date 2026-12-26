import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
registerHooks({resolve(specifier, context, nextResolve) {
  if (specifier.startsWith(".") && !specifier.endsWith(".ts") && context.parentURL &&
    existsSync(fileURLToPath(new URL(`${specifier}.ts`, context.parentURL)))) return nextResolve(`${specifier}.ts`, context);
  return nextResolve(specifier, context);
}});
const {executeWorkerCreate, validCreateCommit, commitWorkerCreate, isWorkerCreateCandidate} = await import("../src/lib/assistant/workerCreateCommand.ts");
const nonce = randomUUID(), account = `probe-${nonce}`, scope = createHash("sha256").update(`${account}\0${nonce}`).digest("hex");
const turn = randomUUID();
function fixture() {
  const state = new Map([["karma.mobile.account",account],["karma-wake-session-v1",nonce]]);
  const storage = {getItem: key=>state.get(key)??null};
  const ports = {readSnapshot: async id=>({userProfile:{id},tasks:[]}),readSync:async()=>{throw Error("unexpected sync")},readOutbox:async()=>{throw Error("unexpected outbox read")}};
  const calls=[];
  const commit=async (id,current,plan)=>{assert.equal(id,account);assert.equal(current(),true);calls.push(plan);return "saved";};
  return {state,storage,ports,calls,commit,run:(text, fn=commit, binding=scope, id=turn)=>executeWorkerCreate(binding,text,id,storage,ports,fn)};
}
test("single create uses shared command engine and a stable outbox id",async()=>{
  const f=fixture();const result=await f.run("create task Synthetic background creation");
  assert.equal(result.status,"create_complete");assert.match(result.text,/queued to sync/);assert.equal(f.calls.length,1);
  const plan=f.calls[0];assert.equal(plan.mutation.clientMutationId,turn);assert.equal(plan.mutation.entityId,`local_${turn}`);assert.equal(plan.chat.id,turn);assert.equal(plan.mutation.payload.title,"Synthetic background creation");assert.equal(validCreateCommit(plan),true);
});
test("no other command or compound command can reach the commit",async()=>{
  const f=fixture();for(const text of ["delete Synthetic task","rename Synthetic task to New","complete Synthetic task","sync now","what are my tasks","create task Milk and create task Bread"]){assert.deepEqual(await f.run(text),{status:"unsupported"},text);}assert.equal(f.calls.length,0);
});
test("wrong scope and signed out accounts cannot write",async()=>{
  const f=fixture();assert.deepEqual(await f.run("create task Test",f.commit,"f".repeat(64)),{status:"binding_mismatch"});f.state.delete("karma.mobile.account");assert.deepEqual(await f.run("create task Test"),{status:"binding_missing"});assert.equal(f.calls.length,0);
});
test("ordinary account cannot access probe write path",async()=>{
  const f=fixture();f.state.set("karma.mobile.account","ordinary");const bound=createHash("sha256").update(`ordinary\0${nonce}`).digest("hex");assert.deepEqual(await f.run("create task Test",f.commit,bound),{status:"unsupported"});assert.equal(f.calls.length,0);
});
test("commit must complete before success and failures are not reported as queued",async()=>{
  const f=fixture();for(const status of ["duplicate","journal_full","journal_invalid","binding_mismatch"]){assert.deepEqual(await f.run("create task Test",async()=>status),{status});}
  let release,entered,done=false;const ready=new Promise(r=>entered=r);const result=f.run("create task Test",async()=>{await new Promise(r=>{release=r;entered()});return "saved";}).then(r=>{done=true;return r;});await ready;assert.equal(done,false);release();assert.equal((await result).status,"create_complete");
});
test("account rotation before and after commit suppresses results",async()=>{
  const f=fixture();const original=f.ports.readSnapshot;f.ports.readSnapshot=async id=>{f.state.set("karma-wake-session-v1",randomUUID());return original(id);};assert.deepEqual(await f.run("create task Test"),{status:"binding_mismatch"});assert.equal(f.calls.length,0);
  const g=fixture();assert.deepEqual(await g.run("create task Test",async()=>{g.state.delete("karma.mobile.account");return "saved";}),{status:"binding_mismatch"});
});
test("invalid plan or stale scope cannot open storage",async()=>{
  const f=fixture();await f.run("create task Test");const plan=f.calls[0];assert.equal(await commitWorkerCreate(account,()=>false,plan),"binding_mismatch");const invalid={...plan,mutation:{...plan.mutation,entityId:"wrong"}};assert.equal(await commitWorkerCreate(account,()=>true,invalid),"journal_invalid");assert.equal(validCreateCommit({...plan,mutation:{...plan.mutation,payload:{...plan.mutation.payload,unexpected:true}}}),false);
});

test("only a shared-parser single create requests authorization",()=>{
  assert.equal(isWorkerCreateCandidate("create task Study OS"),true);
  for(const text of ["delete Study OS","show my tasks","sync now","create task Milk and create task Bread","create task "+"x".repeat(201),""]) assert.equal(isWorkerCreateCandidate(text),false,text);
});
test("ordinary account requires the exact native authorization and live fence",async()=>{
  const f=fixture(), ordinary="ordinary"; f.state.set("karma.mobile.account",ordinary);
  const bound=createHash("sha256").update(`${ordinary}\0${nonce}`).digest("hex");
  let live=true, commits=0;
  const commit=async(id,current,plan)=>{assert.equal(id,ordinary);assert.equal(current(),true);assert.equal(validCreateCommit(plan),true);commits++;return "saved";};
  const run=(authorization,fn=commit)=>executeWorkerCreate(bound,"create task Study OS",turn,f.storage,f.ports,fn,authorization);
  assert.deepEqual(await run({account:"wrong",current:()=>true}),{status:"binding_mismatch"});
  assert.deepEqual(await run({account:ordinary,current:()=>false}),{status:"binding_mismatch"});
  assert.equal(commits,0);
  assert.equal((await run({account:ordinary,current:()=>live})).status,"create_complete");assert.equal(commits,1);
  assert.deepEqual(await run({account:ordinary,current:()=>live},async(id,current)=>{live=false;assert.equal(current(),false);return "binding_mismatch";}),{status:"binding_mismatch"});
  assert.equal(commits,1);
});
test("native authorization lost during snapshot restoration cannot commit",async()=>{
  const f=fixture();let live=true;const original=f.ports.readSnapshot;
  f.ports.readSnapshot=async id=>{const snapshot=await original(id);live=false;return snapshot;};
  assert.deepEqual(await executeWorkerCreate(scope,"create task Test",turn,f.storage,f.ports,f.commit,{account,current:()=>live}),{status:"binding_mismatch"});assert.equal(f.calls.length,0);
});

const {executeWorkerMutation, isWorkerMutationCandidate, validWorkerMutationCommit, mutationSnapshotMatches} = await import("../src/lib/assistant/workerCreateCommand.ts");
const {dayKey} = await import("../src/lib/dates.ts");
function editFixture(tasks, options={}) {
  const f=fixture(), commits=[];let live=true;
  f.ports.readSnapshot=async id=>({userProfile:{id},tasks});
  const commit=async (id,current,plan)=>{assert.equal(id,account);assert.equal(current(),true);assert.equal(validWorkerMutationCommit(plan),true);assert.equal(mutationSnapshotMatches(plan,tasks,[],account),true);commits.push(plan);return options.status??"saved";};
  const run=(text, auth={account,current:()=>live},fn=commit)=>executeWorkerMutation(scope,text,turn,f.storage,f.ports,fn,auth);
  return {run,commits,stop:()=>{live=false;}};
}
const daily={id:"task-1",title:"Compiler",type:"DAILY",version:7,frequency:2,completedFrequency:1,isCompleted:false,allocatedDuration:0};
const habit={...daily,id:"habit-1",title:"Reading",type:"WEEKLY",repeatDays:"0,1,2,3,4,5,6",completedFrequency:0};
for(const [phrase, row, operation, fields] of [
  ["rename Compiler to OS",daily,"UPDATE_TASK",{title:"OS"}],
  ["set Compiler to tier A",daily,"UPDATE_TASK",{tier:"A"}],
  ["move Compiler to tomorrow",daily,"UPDATE_TASK",{type:"DAILY"}],
  ["complete Compiler",daily,"COMPLETE_TASK",{durationMet:false}],
  ["undo completion of Compiler",daily,"UNCOMPLETE_TASK",{count:1}],
  ["change habit Reading to Monday and Friday",habit,"UPDATE_TASK",{repeatDays:"1,5"}],
  ["complete Reading",habit,"COMPLETE_TASK",{instanceId:`local_${turn}`}],
  ["skip habit Reading today",habit,"SKIP_HABIT_OCCURRENCE",{skipped:true,scheduledDate:dayKey()}],
]) test(`authorized worker edit: ${phrase}`,async()=>{
  const f=editFixture([row]);assert.equal(isWorkerMutationCandidate(phrase),true);const r=await f.run(phrase);assert.equal(r.status,"create_complete",JSON.stringify(r));assert.match(r.text,/queued to sync/);const plan=f.commits[0];assert.equal(plan.mutation.operation,operation);assert.equal(plan.mutation.clientMutationId,turn);assert.equal(plan.mutation.payload.expectedVersion,row.version);for(const [k,v] of Object.entries(fields)) assert.equal(plan.mutation.payload[k],v);
});
test("restore an existing skipped local occurrence without editing the template schedule",async()=>{
  const occurrence={...habit,id:`local_${randomUUID()}`,type:"DAILY",templateId:habit.id,scheduledDate:new Date().toISOString(),isSkipped:true};
  const f=editFixture([habit,occurrence]);const r=await f.run("restore habit Reading today");assert.equal(r.status,"create_complete",JSON.stringify(r));assert.equal(f.commits[0].mutation.payload.instanceId,occurrence.id);assert.equal(f.commits[0].mutation.operation,"RESTORE_HABIT_OCCURRENCE");
});
test("destructive, referential, ambiguous, timed and optimistic tasks are not admitted",async()=>{
  for(const text of ["delete Compiler","complete it","rename Compiler to OS and complete Compiler","sync now"])assert.equal(isWorkerMutationCandidate(text),false,text);
  for(const [rows,text] of [[[daily,{...daily,id:"other"}],"complete Compiler"],[[{...daily,allocatedDuration:30}],"complete Compiler"],[[{...daily,_pendingLocal:true}],"complete Compiler"],[[{...daily,plannedStartTime:"08:00"}],"move Compiler to tomorrow"]]){
    const f=editFixture(rows);assert.notEqual((await f.run(text)).status,"create_complete");assert.equal(f.commits.length,0);
  }
});
test("snapshot, receipt, version, and native scope guards reject stale or unsupported edits",async()=>{
  const f=editFixture([daily]);assert.equal((await f.run("complete Compiler",{account:"wrong",current:()=>true})).status,"binding_mismatch");
  assert.equal((await f.run("complete Compiler")).status,"create_complete");const p=f.commits[0];
  assert.equal(mutationSnapshotMatches(p,[{...daily,version:8}],[],account),false);
  assert.equal(mutationSnapshotMatches(p,[daily,{...daily,id:"new"}],[],account),false);
  assert.equal(mutationSnapshotMatches(p,[daily],[{...p.mutation,rejected:true}],account),false);
  assert.equal(validWorkerMutationCommit({...p,mutation:{...p.mutation,operation:"DELETE_TASK"}}),false);
  assert.equal(validWorkerMutationCommit({...p,mutation:{...p.mutation,payload:{...p.mutation.payload,unexpected:true}}}),false);
  f.stop();assert.equal((await f.run("complete Compiler")).status,"binding_mismatch");
  assert.equal(await commitWorkerCreate(account,()=>false,p),"binding_mismatch");
});

test("explicit named habit completion selects only the unique weekly template", async()=>{
  for (const phrase of ["complete habit Reading", "finish my habit Reading", "mark the habit Reading as done"]) {
    const f=editFixture([habit,{...daily,id:"same-title-daily",title:"Reading"}]);
    assert.equal(isWorkerMutationCandidate(phrase),true);
    assert.equal((await f.run(phrase)).status,"create_complete",phrase);
    assert.equal(f.commits[0].mutation.entityId,habit.id);
  }
  for (const tasks of [[{...daily,title:"Reading"}],[habit,{...habit,id:"another"}]]) {
    const f=editFixture(tasks);assert.equal((await f.run("complete habit Reading")).status,"command_failed");assert.equal(f.commits.length,0);
  }
});


test("explicit task completion selects an ordinary task even when a habit shares its title", async()=>{
  for (const phrase of ["Complete task Compiler.", "Please complete my task Compiler", "Mark the task Compiler as done", "Tick task Compiler off"]) {
    const f=editFixture([daily,{...habit,title:"Compiler"}]);
    assert.equal(isWorkerMutationCandidate(phrase),true,phrase);
    assert.equal((await f.run(phrase)).status,"create_complete",phrase);
    assert.equal(f.commits[0].mutation.entityId,daily.id);
  }
});
test("timed completion requires an explicit duration statement and validates the original utterance",async()=>{
  const timed={...daily,allocatedDuration:30};
  const f=editFixture([timed]);
  const denied=await f.run("complete task Compiler");
  assert.equal(denied.status,"command_failed");assert.match(denied.text,/required duration/);assert.equal(f.commits.length,0);
  for(const [phrase,credit] of [["complete task Compiler, I met the required duration",true],["complete task Compiler without duration credit",false]]) {
    const result=await f.run(phrase);assert.equal(result.status,"create_complete",JSON.stringify(result));
    const plan=f.commits.at(-1);assert.equal(plan.mutation.payload.durationMet,credit);
    assert.equal(validWorkerMutationCommit({...plan,mutation:{...plan.mutation,payload:{...plan.mutation.payload,durationMet:!credit}}}),false);
  }
});
test("ambiguous typed tasks, negation and multiple habit occurrences still cannot write",async()=>{
  const f=editFixture([daily,{...daily,id:"other"}]);
  assert.match((await f.run("complete task Compiler")).text,/More than one/);assert.equal(f.commits.length,0);
  assert.equal(isWorkerMutationCandidate("do not complete task Compiler"),false);
  assert.equal(isWorkerMutationCandidate("complete task Compiler and complete Reading"),false);
  const occurrence={...habit,id:"instance",type:"DAILY",templateId:habit.id,scheduledDate:new Date().toISOString()};
  const g=editFixture([habit,occurrence,{...occurrence,id:"instance2"}]);
  assert.match((await g.run("complete habit Reading")).text,/Multiple habit occurrences/);assert.equal(g.commits.length,0);
});
test("completion ignores already closed exact matches and disambiguates explicit task dates",async()=>{
  const closed={...daily,id:"old",isCompleted:true};
  const f=editFixture([daily,closed]);assert.equal((await f.run("complete task Compiler")).status,"create_complete");assert.equal(f.commits[0].mutation.entityId,daily.id);
  const today={...daily,scheduledDate:new Date().toISOString()};const date=new Date();date.setDate(date.getDate()+1);
  const tomorrow={...daily,id:"tomorrow",scheduledDate:date.toISOString()};
  const g=editFixture([today,tomorrow]);const ambiguous=await g.run("complete task Compiler");assert.equal(ambiguous.status,"command_failed");assert.match(ambiguous.text,/More than one/);assert.equal(g.commits.length,0);
  assert.equal((await g.run("complete task Compiler today")).status,"create_complete");assert.equal(g.commits[0].mutation.entityId,daily.id);
  assert.equal((await g.run(`complete task Compiler on ${dayKey(date)}`)).status,"create_complete");assert.equal(g.commits[1].mutation.entityId,"tomorrow");
});
test("habit template and past occurrences are not separate ambiguous names",async()=>{
  const oldDate=new Date();oldDate.setDate(oldDate.getDate()-1);
  const old={...habit,id:"past",type:"DAILY",templateId:habit.id,scheduledDate:oldDate.toISOString(),isCompleted:true};
  const f=editFixture([habit,old]);assert.equal((await f.run("complete Reading")).status,"create_complete");assert.equal(f.commits[0].mutation.entityId,habit.id);
});
test("date suffix cannot silently reinterpret a literal matching title",async()=>{
  const f=editFixture([{...daily,scheduledDate:new Date().toISOString()},{...daily,id:"literal",title:"Compiler today"}]);
  const result=await f.run("complete task Compiler today");assert.equal(result.status,"command_failed");assert.equal(f.commits.length,0);
});

const {offlineTaskCommand} = await import("../src/lib/assistant/workerCreateCommand.ts");
const {parseLocalCommand, reservedOfflineTaskCommand} = await import("../src/lib/assistant/localCommands.ts");
test("offline task grammar compiles only the exact literal daily task", async()=>{
  const f=fixture(), command=offlineTaskCommand("Study OS");
  assert.equal(command,"create task called Study OS");
  assert.equal((await f.run(command)).status,"create_complete");
  assert.equal(f.calls[0].mutation.payload.title,"Study OS");
  assert.equal(f.calls[0].mutation.operation,"CREATE_TASK");
  for(const title of ["", "Study OS then pause music", "Milk and Bread", "Study for tomorrow", "Read; delete", "Habit Reading", "A  B", "x".repeat(121)]) assert.equal(offlineTaskCommand(title),null,title);
});
test("reserved offline commands cannot fall through to ordinary task creation",()=>{
  for(const text of ["prepare offline task Study OS", "create offline task Study OS", "cancel offline task", "create  offline task Study OS"]) {
    assert.equal(reservedOfflineTaskCommand(text),true,text);
    assert.equal(parseLocalCommand(text),null,text);
    assert.equal(isWorkerCreateCandidate(text),false,text);
  }
});
test("offline create reuses native account fence and cannot commit after expiry",async()=>{
  const f=fixture(); let live=true;
  const original=f.ports.readSnapshot;
  f.ports.readSnapshot=async id=>{const value=await original(id); live=false; return value;};
  const result=await executeWorkerCreate(scope,offlineTaskCommand("Study OS"),turn,f.storage,f.ports,f.commit,{account,current:()=>live});
  assert.deepEqual(result,{status:"binding_mismatch"}); assert.equal(f.calls.length,0);
});
