import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
registerHooks({resolve(specifier, context, nextResolve) {
  if (specifier.startsWith(".") && !specifier.endsWith(".ts") && context.parentURL && existsSync(fileURLToPath(new URL(`${specifier}.ts`, context.parentURL)))) return nextResolve(`${specifier}.ts`, context);
  return nextResolve(specifier, context);
}});
const {executeWorkerSync, backgroundSyncSignalKey} = await import("../src/lib/offline/workerSync.ts");
const {createSyncPassGuard, synchronizeNow} = await import("../src/lib/offline/syncEngine.ts");
const account = "synthetic-sync", nonce = randomUUID(), scope = createHash("sha256").update(`${account}\0${nonce}`).digest("hex");
const row = {clientMutationId:randomUUID(), operation:"CREATE_TASK", entityType:"TASK", entityId:"local_test", payload:{title:"test"}, createdAt:1,retries:0};
function fixture(rows = [], pull = false) {
  const store = new Map([["karma.mobile.account",account],["karma-wake-session-v1",nonce]]);
  const storage={getItem:key=>store.get(key)??null,setItem:(key,value)=>store.set(key,value)};
  let allowed=true, calls=0, requests=0;
  const native={allowed:(id,n)=>allowed&&id===account&&n===nonce,request:async()=>{requests++;return new Response("{}")}};
  const f={store,storage,native,rows,revoke:()=>{allowed=false},counts:()=>[calls,requests],sync:async(id,fresh,port)=>{calls++;assert.equal(id,account);assert.equal(fresh,false);assert.equal(port.current(),true);return {state:"synced"};}};
  f.run=(s=scope)=>executeWorkerSync(s,storage,async id=>({userProfile:{id},tasks:[]}),async()=>f.rows,async()=>pull,(...args)=>f.sync(...args),native);
  return f;
}
test("idle, rejected and conflict-only outbox causes no network or sync pass",async()=>{
  for(const rows of [[],[{...row,rejected:true}],[{...row,conflictServerTask:{id:"x"}}]]){const f=fixture(rows);assert.deepEqual(await f.run(),{status:"sync_no_work"});assert.deepEqual(f.counts(),[0,0]);}
});
test("background task sync never dispatches a native reminder cancellation",async()=>{
  const reminder={clientMutationId:randomUUID(),operation:"CANCEL_REMINDER",entityType:"REMINDER",entityId:"reminder-a",payload:{},createdAt:1,retries:0};
  const f=fixture([reminder]);assert.deepEqual(await f.run(),{status:"sync_pending"});assert.deepEqual(f.counts(),[0,0]);
});
test("future backoff is retained without a network request",async()=>{const f=fixture([{...row,nextRetryAt:Date.now()+60_000}]);assert.deepEqual(await f.run(),{status:"sync_pending"});assert.deepEqual(f.counts(),[0,0]);});
test("wrong scope or revoked session cannot sync",async()=>{const f=fixture([row]);assert.deepEqual(await f.run("f".repeat(64)),{status:"binding_mismatch"});f.revoke();assert.deepEqual(await f.run(),{status:"binding_mismatch"});assert.deepEqual(f.counts(),[0,0]);});
test("committed outbox is processed by the shared engine and emits an account-scoped signal",async()=>{const f=fixture([row]);f.sync=async(id,fresh,port)=>{assert.equal(id,account);assert.equal(port.current(),true);await port.request("/api/sync/push",{method:"POST"});f.rows=[];return {state:"synced"};};assert.deepEqual(await f.run(),{status:"sync_complete"});assert.ok(f.store.has(backgroundSyncSignalKey(account)));});
test("unfinished pull can recover even after the last push acknowledgement",async()=>{const f=fixture([],true);assert.deepEqual(await f.run(),{status:"sync_complete"});assert.deepEqual(f.counts(),[1,0]);});
test("revocation during sync does not signal stale account state",async()=>{const f=fixture([row]);f.sync=async()=>{f.revoke();return {state:"synced"};};assert.deepEqual(await f.run(),{status:"binding_mismatch"});assert.equal(f.store.has(backgroundSyncSignalKey(account)),false);});
test("authorization failure is terminal, and lock/budget deferrals are distinct",async()=>{const f=fixture([row]);for(const [message,status] of [["Push failed (HTTP 403)","sync_denied"],["Background sync lock busy","sync_deferred"],["Karma background sync budget exhausted","sync_deferred"],["Karma network request failed","sync_failed"]]){f.sync=async()=>{throw Error(message)};assert.deepEqual(await f.run(),{status});}});
test("request guard bounds a pass to eight requests, checks revocation before and after transport",async()=>{let current=true,calls=0;const guard=createSyncPassGuard({current:()=>current,request:async()=>{calls++;return new Response("{}")}});for(let i=0;i<8;i++)await guard.request("/api/sync/pull");await assert.rejects(guard.request("/api/sync/pull"),/budget exhausted/);assert.equal(calls,8);current=false;await assert.rejects(guard.request("/api/sync/pull"),/session changed/);current=true;const revoked=createSyncPassGuard({current:()=>current,request:async()=>{current=false;return new Response("{}")}});await assert.rejects(revoked.request("/api/sync/pull"),/session changed/);});
test("background sync cannot run without the shared cross-WebView lock",async()=>{const original=Object.getOwnPropertyDescriptor(globalThis,"navigator");Object.defineProperty(globalThis,"navigator",{configurable:true,value:{onLine:true}});try{await assert.rejects(synchronizeNow(account,false,{current:()=>true,request:async()=>{throw Error("must not send")}}),/cross-WebView locking/);}finally{if(original)Object.defineProperty(globalThis,"navigator",original);else delete globalThis.navigator;}});
test("busy UI lock causes no transport request",async()=>{const original=Object.getOwnPropertyDescriptor(globalThis,"navigator");Object.defineProperty(globalThis,"navigator",{configurable:true,value:{onLine:true,locks:{request:async(name,options,callback)=>{assert.equal(name,`karma-sync-${account}`);assert.equal(options.ifAvailable,true);return callback(null);}}}});try{await assert.rejects(synchronizeNow(account,false,{current:()=>true,request:async()=>{throw Error("must not send")}}),/lock busy/);}finally{if(original)Object.defineProperty(globalThis,"navigator",original);else delete globalThis.navigator;}});
