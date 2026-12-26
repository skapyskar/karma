import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
registerHooks({resolve(specifier, context, nextResolve) {
  if (specifier.startsWith(".") && !specifier.endsWith(".ts") && context.parentURL &&
    existsSync(fileURLToPath(new URL(`${specifier}.ts`, context.parentURL)))) return nextResolve(`${specifier}.ts`, context);
  return nextResolve(specifier, context);
}});
const { executeWorkerRead } = await import("../src/lib/assistant/workerReadCommand.ts");
const { restoreWorkerIdentity } = await import("../src/lib/assistant/workerReadiness.ts");
const account = "synthetic-account", nonce = "12345678-1234-4234-8234-123456789abc";
const scope = createHash("sha256").update(`${account}\0${nonce}`).digest("hex");
const ACCOUNT = "karma.mobile.account", NONCE = "karma-wake-session-v1";
function fixture() {
  const state = new Map([[ACCOUNT,account],[NONCE,nonce]]);
  const calls = [];
  const storage = {getItem: key => state.get(key) ?? null};
  const snapshot = {userProfile:{id:account},tasks:[{id:"a",title:"Synthetic confirmed task",type:"BACKLOG",version:1},{id:"b",title:"Synthetic pending task",type:"BACKLOG",version:1,_pendingLocal:true}]};
  const ports = {readSnapshot: async id=>{calls.push(["snapshot",id]);return snapshot;},readSync: async id=>{calls.push(["sync",id]);return {state:"pending",pendingCount:1,conflicts:[],lastSyncAt:null,lastFailureCode:null};},readOutbox: async id=>{calls.push(["outbox",id]);return [];}};
  return {state,calls,storage,snapshot,ports,run:(text,binding=scope)=>executeWorkerRead(binding,text,storage,ports)};
}
test("headless task list executes existing engine against projected offline state",async()=>{
  const f=fixture(); const result=await f.run("what are my tasks");
  assert.equal(result.status,"read_complete");assert.match(result.text,/Synthetic confirmed task/);assert.match(result.text,/Synthetic pending task/);assert.match(result.text,/waiting to sync/);
  assert.deepEqual(f.calls,[["snapshot",account],["sync",account]]);
});
test("mutation, retry, unknown or compound instructions are unsupported with no storage access",async()=>{
  const f=fixture();for(const text of ["delete Synthetic confirmed task","create a task called Test","complete Synthetic confirmed task","rename Synthetic confirmed task to New","sync now","what is the weather","create task Milk and create task Bread"]) assert.deepEqual(await f.run(text),{status:"unsupported"},text);
  assert.deepEqual(f.calls,[]);
});
test("wrong native scope cannot read local tasks",async()=>{
  const f=fixture();assert.deepEqual(await f.run("what are my tasks","f".repeat(64)),{status:"binding_mismatch"});assert.deepEqual(f.calls,[]);
});
test("signed-out local binding cannot read private tasks",async()=>{
  const f=fixture();f.state.delete(ACCOUNT);assert.deepEqual(await f.run("what are my tasks"),{status:"binding_missing"});assert.deepEqual(f.calls,[]);
});
test("cached profile mismatch never reveals task content",async()=>{
  const f=fixture();f.snapshot.userProfile.id="other";assert.deepEqual(await f.run("what are my tasks"),{status:"profile_missing"});
});
test("account changes during sync read discard private result",async()=>{
  const f=fixture();const readSync=f.ports.readSync;f.ports.readSync=async id=>{f.state.set(ACCOUNT,"other");return readSync(id);};
  assert.deepEqual(await f.run("what are my tasks"),{status:"binding_mismatch"});
});
test("same-account nonce rotation during read discards private result",async()=>{
  const f=fixture();const readSync=f.ports.readSync;f.ports.readSync=async id=>{f.state.set(NONCE,"12345678-1234-4234-8234-123456789abd");return readSync(id);};
  assert.deepEqual(await f.run("what are my tasks"),{status:"binding_mismatch"});
});
test("malformed or excessively long input and large replies are bounded",async()=>{
  const f=fixture();assert.deepEqual(await f.run(" "),{status:"unsupported"});assert.deepEqual(await f.run("a".repeat(4001)),{status:"unsupported"});
  f.snapshot.tasks[0].title="p".repeat(17000);assert.deepEqual(await f.run("what are my tasks"),{status:"reply_too_large"});
});
test("native identity handoff contains only account and nonce, no tasks or cookies",async()=>{
  const f=fixture();assert.deepEqual(await restoreWorkerIdentity(scope,f.storage,f.ports.readSnapshot),{status:"bound",account,nonce});
});
test("identity handoff rejects rotated nonce during snapshot",async()=>{
  const f=fixture();assert.deepEqual(await restoreWorkerIdentity(scope,f.storage,async()=>{f.state.set(NONCE,"12345678-1234-4234-8234-123456789abd");return f.snapshot;}),{status:"binding_mismatch"});
});

test("background read completes only after committed chat persistence", async () => {
  const f=fixture(); let release; let started; const entered=new Promise(resolve=>started=resolve); let finished=false;
  const result=executeWorkerRead(scope,"what are my tasks",f.storage,f.ports,{id:nonce,save:async (id,current,chat)=>{
    assert.equal(id,account); assert.equal(current(),true); assert.equal(chat.id,nonce);
    assert.equal(chat.messages[0].text,"what are my tasks"); assert.match(chat.messages[1].text,/Synthetic pending task/);
    await new Promise(resolve=>{release=resolve;started();}); return "saved";
  }}).then(value=>{finished=true;return value;});
  await entered; assert.equal(finished,false); release(); assert.equal((await result).status,"read_complete");
});
test("background read rejects journal errors and duplicate completion",async()=>{
  for(const status of ["journal_full","journal_invalid","duplicate"]){const f=fixture(); assert.deepEqual(await executeWorkerRead(scope,"what are my tasks",f.storage,f.ports,{id:nonce,save:async()=>status}),{status});}
});
test("background read suppresses stale account delivery after durable commit",async()=>{
  const f=fixture();assert.deepEqual(await executeWorkerRead(scope,"what are my tasks",f.storage,f.ports,{id:nonce,save:async()=>{f.state.delete(ACCOUNT);return "saved";}}),{status:"binding_mismatch"});
});
test("unsupported commands and oversized chats never call the journal",async()=>{
  const f=fixture();let writes=0;const p={id:nonce,save:async()=>{writes++;return "saved";}};
  assert.deepEqual(await executeWorkerRead(scope,"delete Synthetic confirmed task",f.storage,f.ports,p),{status:"unsupported"});
  f.snapshot.tasks[0].title="a".repeat(6000);
  assert.deepEqual(await executeWorkerRead(scope,"what are my tasks",f.storage,f.ports,p),{status:"reply_too_large"});assert.equal(writes,0);
});
