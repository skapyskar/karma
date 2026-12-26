import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { inspectWorkerReadiness } from "../src/lib/assistant/workerReadiness.ts";
const ACCOUNT = "karma.mobile.account";
const NONCE = "karma-wake-session-v1";
const id = "synthetic-a";
const nonce = "12345678-1234-4234-8234-123456789abc";
const scope = createHash("sha256").update(`${id}\0${nonce}`).digest("hex");
function fixture() {
  const store = new Map([[ACCOUNT, id], [NONCE, nonce]]);
  const snapshot = {userProfile:{id},tasks:[{id:"t",title:"private"},{id:"pending",_pendingLocal:true}]};
  return {store,snapshot,storage:{getItem:key=>store.get(key)??null}};
}
test("valid local binding restores only counts and never task or profile content", async()=>{
  const {storage,snapshot} = fixture();
  assert.deepEqual(await inspectWorkerReadiness(scope,storage,async account=>{assert.equal(account,id);return snapshot;}),
    {status:"ready",taskCount:2,pendingTaskCount:1});
});
test("missing binding does not create an account or read storage",async()=>{
  const {store,storage}=fixture();store.delete(NONCE);let reads=0;
  assert.deepEqual(await inspectWorkerReadiness(scope,storage,async()=>{reads++;return {tasks:[]};}),{status:"binding_missing"});assert.equal(reads,0);
});
test("invalid nonce is rejected before storage access",async()=>{
  const {store,storage}=fixture();store.set(NONCE,"not-a-nonce");let reads=0;
  assert.deepEqual(await inspectWorkerReadiness(scope,storage,async()=>{reads++;return {tasks:[]};}),{status:"binding_missing"});assert.equal(reads,0);
});
test("wrong native scope cannot read a different account",async()=>{
  const {storage}=fixture();let reads=0;
  assert.deepEqual(await inspectWorkerReadiness("f".repeat(64),storage,async()=>{reads++;return {tasks:[]};}),{status:"binding_mismatch"});
  assert.equal(reads,0);
});
test("cached profile must belong to the bound account",async()=>{
  const {storage}=fixture();
  assert.deepEqual(await inspectWorkerReadiness(scope,storage,async()=>({tasks:[],userProfile:{id:"b"}})),{status:"profile_missing"});
});
test("missing cached profile is not considered authenticated",async()=>{
  const {storage}=fixture();
  assert.deepEqual(await inspectWorkerReadiness(scope,storage,async()=>({tasks:[]})),{status:"profile_missing"});
});
test("account switch during read discards old private results",async()=>{
  const {storage,store,snapshot}=fixture();
  assert.deepEqual(await inspectWorkerReadiness(scope,storage,async()=>{store.set(ACCOUNT,"b");return snapshot;}),{status:"binding_mismatch"});
});
test("same account with rotated nonce discards old results",async()=>{
  const {storage,store,snapshot}=fixture();
  assert.deepEqual(await inspectWorkerReadiness(scope,storage,async()=>{store.set(NONCE,"12345678-1234-4234-8234-123456789abd");return snapshot;}),{status:"binding_mismatch"});
});
test("storage errors are redacted",async()=>{
  const {storage}=fixture();
  assert.deepEqual(await inspectWorkerReadiness(scope,storage,async()=>{throw Error("private");}),{status:"storage_failed"});
});
