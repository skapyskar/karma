import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { registerHooks } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
registerHooks({resolve(specifier, context, nextResolve) {
  if (specifier.startsWith(".") && !specifier.endsWith(".ts") && context.parentURL && existsSync(fileURLToPath(new URL(`${specifier}.ts`, context.parentURL)))) return nextResolve(`${specifier}.ts`, context);
  return nextResolve(specifier, context);
}});
const { createCompletionDraftStore, completionControl } = await import("../src/lib/assistant/durableCompletion.ts");
const { prepareWorkerCompletion, controlWorkerCompletion } = await import("../src/lib/assistant/workerCompletionProposal.ts");
const { parseNamedCompletion, resolveNamedCompletion } = await import("../src/lib/assistant/namedCompletion.ts");
const { dayKey } = await import("../src/lib/dates.ts");
const account = "account-a", nonce = randomUUID(), scope = createHash("sha256").update(`${account}\0${nonce}`).digest("hex");
const plan = parseNamedCompletion("complete task DSA today");
const row = {id:"dsa-today",title:"DSA",type:"DAILY",version:7,scheduledDate:dayKey(),isCompleted:false,isSkipped:false,frequency:1,completedFrequency:0,allocatedDuration:0};
const target = resolveNamedCompletion(plan,[row]).target;
const storage = {getItem:key=>({"karma.mobile.account":account,"karma-wake-session-v1":nonce}[key]??null)};
const snapshot = async id => ({userProfile:{id},tasks:[row]});
// Model serialized IDB readwrite transactions. Both runtimes use the same
// backing store; a new runtime instance intentionally has no in-memory proof.
function fixture() {
  const data = new Map(); let queue=Promise.resolve(), time=Date.now(), current=true;
  const tx = (id, update) => {const next=queue.then(()=>{const change=update(data.get(id));if(change.next===null)data.delete(id);else if(change.next!==undefined)data.set(id,structuredClone(change.next));return structuredClone(change.result);});queue=next.catch(()=>{});return next;};
  const fresh = () => createCompletionDraftStore(tx,()=>time);
  const a=fresh(), b=fresh(), valid=()=>current;
  return {a,b,fresh,data,valid,advance:ms=>time+=ms,revoke:()=>current=false,save:()=>a.save(account,nonce,randomUUID(),plan,target,valid)};
}
test("separate runtime explicitly resumes the exact saved target without extending lifetime",async()=>{const f=fixture(), d=await f.save();f.advance(30_000);const resumed=await f.fresh().resume(account,nonce,[row],f.valid);assert.deepEqual(resumed,d);assert.equal(resumed.expires,d.expires);});
test("two racing confirmations have only one winner and no automatic replay",async()=>{const f=fixture(), d=await f.save();const claims=await Promise.all([f.a.claim(account,nonce,d.proof,f.valid),f.b.claim(account,nonce,d.proof,f.valid)]);assert.equal(claims.filter(Boolean).length,1);assert.equal(await f.fresh().resume(account,nonce,[row],f.valid),null);assert.equal(await f.fresh().claim(account,nonce,d.proof,f.valid),null);});
test("expiry, backwards clock, changed nonce and revoked account block claims",async()=>{for(const mode of ["expiry","clock","nonce","revoke"]){const f=fixture(),d=await f.save();if(mode==="expiry")f.advance(120_000);if(mode==="clock")f.advance(-1);if(mode==="revoke")f.revoke();assert.equal(await f.b.claim(account,mode==="nonce"?randomUUID():nonce,d.proof,f.valid),null,mode);}});
test("wrong account, changed ID, different command and target version cannot claim",async()=>{const f=fixture(), d=await f.save();assert.equal(await f.b.claim("account-b",nonce,d.proof,f.valid),null);for(const proof of [{...d.proof,proposalId:randomUUID()},{...d.proof,command:"complete task Other"},{...d.proof,target:{...target,version:8}}])assert.equal(await f.b.claim(account,nonce,proof,f.valid),null);assert.ok(await f.b.claim(account,nonce,d.proof,f.valid));});
test("changed target and newly ambiguous match invalidate saved drafts",async()=>{for(const rows of [[{...row,version:8}],[row,{...row,id:"duplicate"}],[{...row,isCompleted:true}],[{...row,id:"replacement"}],[{...row,_pendingLocal:true}]]){const f=fixture(),d=await f.save();assert.equal(await f.b.resume(account,nonce,rows,f.valid),null);assert.equal(await f.a.claim(account,nonce,d.proof,f.valid),null);}});
test("explicit discard and newer proposal prevent confirmation of a previous draft",async()=>{const f=fixture(),old=await f.save(),next=await f.save();assert.equal(await f.a.claim(account,nonce,old.proof,f.valid),null);assert.equal(await f.b.discard(account,nonce,f.valid),true);assert.equal(await f.a.claim(account,nonce,next.proof,f.valid),null);});
test("malformed or oversized records are not usable",async()=>{const f=fixture(),d=await f.save();f.data.set(account,{...d,plan:{...plan,kind:"delete"}});assert.equal(await f.b.resume(account,nonce,[row],f.valid),null);assert.equal(await f.a.save(account,nonce,randomUUID(),plan,{...target,occurrence:"a".repeat(2100)},f.valid),null);});
test("worker persists proof, new worker reviews it, and discard invalidates it",async()=>{const f=fixture(), id=randomUUID(), chats=[];const save=async(a,c,chat)=>{assert.equal(a,account);assert.ok(c());chats.push(chat);return "saved"};const p=await prepareWorkerCompletion(scope,"Ask AI complete task DSA today","complete task DSA today",id,storage,snapshot,save,f.a);assert.equal(p.status,"read_complete");const proof=JSON.parse(p.completionProposal);assert.equal(proof.proposalId,id);const resume=await controlWorkerCompletion(scope,"Resume completion","resume",randomUUID(),storage,snapshot,save,f.b);assert.equal(resume.completionProposal,p.completionProposal);assert.equal(chats.length,2);const discard=await controlWorkerCompletion(scope,"Discard completion","discard",randomUUID(),storage,snapshot,save,f.b);assert.match(discard.text,/Discarded/);assert.equal(await f.a.claim(account,nonce,proof,f.valid),null);});
test("failed chat persistence removes the unpresented proof",async()=>{const f=fixture(), id=randomUUID();const p=await prepareWorkerCompletion(scope,"Ask AI complete task DSA today","complete task DSA today",id,storage,snapshot,async()=>"journal_full",f.a);assert.equal(p.status,"journal_full");assert.equal(await f.b.resume(account,nonce,[row],f.valid),null);});
test("controls are exact and cannot trigger generic AI or implicit approval",()=>{assert.equal(completionControl("Resume completion."),"resume");assert.equal(completionControl("discard completion"),"discard");for(const text of ["resume","yes","confirm action","resume completion and delete","don't resume completion"])assert.equal(completionControl(text),null);const ui=readFileSync(new URL("../src/app/dashboard/components/VoiceAssistantDock.tsx",import.meta.url),"utf8"), worker=readFileSync(new URL("../mobile/novaWorker.ts",import.meta.url),"utf8");assert.match(ui,/completionDrafts\.claim\(userId, nonce, priorCompletion\.draft\.proof, current\)/);assert.match(ui,/if \(confirmingCompletion \|\| completionControlRequest \|\| namedRequest \|\| needsCompletionPlan \|\| needsActionPlan \|\| batchRequest \|\| reviewRequest !== null\)/);assert.match(worker,/completionDrafts\.claim\(account, binding\.nonce, proof, current\)/);assert.match(worker,/host\.NovaWorkerResult\.mutationAllowed\(token, account\)/);});
