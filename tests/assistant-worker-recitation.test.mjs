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
const {executeWorkerRecitation, selectRecitationReply} = await import("../src/lib/assistant/workerRecitation.ts");
const account="synthetic-account", nonce=randomUUID(), key=`karma-assistant-sessions-${account}`;
const scope=createHash("sha256").update(`${account}\0${nonce}`).digest("hex");
const chat=(text, at=1000, id=randomUUID())=>({id,starred:false,updatedAt:new Date(at).toISOString(),messages:[{role:"user",text:"question"},{role:"assistant",text}]});
function fixture() {
  const state=new Map([["karma.mobile.account",account],["karma-wake-session-v1",nonce]]);
  const storage={getItem:k=>state.get(k)??null};
  const pending=[]; const calls=[];
  const snapshot=async id=>{calls.push(["snapshot",id]);return {userProfile:{id:account},tasks:[]};};
  const readPending=async id=>{calls.push(["pending",id]);return pending;};
  return {state,storage,pending,calls,snapshot,run:(text="recite",bound=scope,read=readPending)=>executeWorkerRecitation(bound,text,storage,snapshot,read)};
}
test("recite reads a pending durable reply without any write or network port",async()=>{
  const f=fixture();f.pending.push(chat("**Study OS**"));
  assert.deepEqual(await f.run(),{status:"recite_complete",text:"Study OS"});
  assert.deepEqual(f.calls,[["snapshot",account],["pending",account]]);
});
test("non-recitation and compound requests never open storage",async()=>{
  const f=fixture();for(const t of ["recite and delete tasks","what are my tasks","read my calendar aloud"]) assert.equal((await f.run(t)).status,"unsupported");
  assert.deepEqual(f.calls,[]);
});
test("selected saved chat is used after inbox import; unrelated accounts and chats ignored",async()=>{
  const f=fixture(),active=chat("selected",1000),other=chat("other",2000);
  f.state.set(key,JSON.stringify([active,other]));f.state.set(`${key}:active`,active.id);
  f.state.set("karma-assistant-sessions-other",JSON.stringify([chat("private other account",4000)]));
  assert.equal((await f.run()).text,"selected");
  f.pending.push(chat("newest background",3000));assert.equal((await f.run()).text,"newest background");
});
test("import duplicate cannot replace updated selected transcript",()=>{
  const f=fixture(),pending=chat("old",2000),saved=chat("edited",1000,pending.id);
  f.state.set(key,JSON.stringify([saved]));f.state.set(`${key}:active`,saved.id);
  assert.equal(selectRecitationReply(f.storage,account,[pending]),"edited");
});
test("empty or non-readable replies do not generate a chat response",async()=>{
  const f=fixture();assert.equal((await f.run()).status,"recite_empty");
  f.pending.push(chat("```private code```"));assert.equal((await f.run()).status,"recite_empty");
});
test("invalid scopes and signed-out sessions never read pending private chats",async()=>{
  const f=fixture();assert.equal((await f.run("recite","f".repeat(64))).status,"binding_mismatch");
  f.state.delete("karma.mobile.account");assert.equal((await f.run()).status,"binding_missing");assert.deepEqual(f.calls,[]);
});
test("nonce rotation while reading the inbox prevents disclosure",async()=>{
  const f=fixture();assert.equal((await f.run("recite",scope,async()=>{f.state.set("karma-wake-session-v1",randomUUID());return [chat("private")];})).status,"binding_mismatch");
});
test("malformed saved chats and oversized replies fail closed",async()=>{
  const f=fixture();f.state.set(key,"not json");assert.equal((await f.run()).status,"storage_failed");
  f.state.delete(key);f.pending.push(chat("x".repeat(5001)));assert.equal((await f.run()).status,"reply_too_large");
});

test("recite uses newest imported background answer, not an older selected chat", async()=>{
  const f=fixture(),active=chat("selected",1000),latest={...chat("latest background",2000),backgroundSessionId:randomUUID(),backgroundRecordedAt:new Date(2000).toISOString()};
  f.state.set(key,JSON.stringify([latest,active])); f.state.set(`${key}:active`,active.id);
  assert.equal((await f.run()).text,"latest background");
});
