import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
registerHooks({resolve(specifier,context,nextResolve){if(specifier.startsWith(".")&&!specifier.endsWith(".ts")&&context.parentURL&&existsSync(fileURLToPath(new URL(`${specifier}.ts`,context.parentURL))))return nextResolve(`${specifier}.ts`,context);return nextResolve(specifier,context);}});
const {installWorkflowIndexedDbModel}=await import("./fixtures/workflow-indexeddb-model.mjs");
const {parseLocalWorkflow,resolveLocalWorkflow,localWorkflowCandidate}=await import("../src/lib/assistant/localWorkflow.ts");
const {actionPlannerQuestion,compoundActionCandidate}=await import("../src/lib/assistant/backgroundActionPlan.ts");
const {completionDrafts,describeCompletionDraft,decodeCompletionDraft}=await import("../src/lib/assistant/durableCompletion.ts");
const {commitReviewedWorkflow,workflowQueuedReply}=await import("../src/lib/assistant/localWorkflowCommit.ts");
const {readLatestWorkflowStatus,reconcileWorkflowAck,verifyWorkflowPush,decodeWorkflowReceipt,formatWorkflowStatus,WORKFLOW_RECEIPT_PREFIX}=await import("../src/lib/offline/workflowReceipts.ts");
const {prepareWorkerCompletion}=await import("../src/lib/assistant/workerCompletionProposal.ts");
const {executeWorkerRead}=await import("../src/lib/assistant/workerReadCommand.ts");
const {getOutbox,getMeta,setMeta,putTasks,getLocalTasks,localTransaction,clearAccountData}=await import("../src/lib/offline/db.ts");
const suffix=" and then report the confirmed change";
const command="rename DSA to Algorithms"+suffix;
const id=()=>randomUUID();
test("only the explicit edit plus confirmed-change read is admitted, no extra action or provider call",()=>{
 for(const action of ["rename DSA to Algorithms","set DSA to tier A","move DSA to tomorrow"]){const input=action+suffix,p=parseLocalWorkflow(input);assert.equal(p.readAfter,"confirmed_change");assert.equal(p.steps.length,1);assert.equal(p.sequential,undefined);assert.deepEqual(parseLocalWorkflow(p.command),p);assert.ok(localWorkflowCandidate(input));assert.equal(actionPlannerQuestion(input),null);}
 for(const input of [command+" and start focus",command+" if possible","rename DSA to Algorithms and report the confirmed change","rename DSA to Algorithms and then start a focus timer","rename DSA to Algorithms and set OS to tier A"+suffix,"undo completion of DSA"+suffix,"rename DSA to Algorithms and then report its current state"]){assert.equal(parseLocalWorkflow(input),null,input);assert.ok(localWorkflowCandidate(input)||compoundActionCandidate(input),input);}
 assert.match(workflowQueuedReply(parseLocalWorkflow(command).command),/No change is confirmed yet/);
});
async function fixture(run,input=command){const restore=installWorkflowIndexedDbModel(),account="mixed-"+id(),nonce=id();try{
 const row={id:"a",userId:account,title:"DSA",type:"DAILY",tier:"C",version:1};await setMeta(account,"userProfile",{id:account});await putTasks(account,[row]);
 const plan=parseLocalWorkflow(input),targets=resolveLocalWorkflow(plan,[row]);const draft=await completionDrafts.saveWorkflow(account,nonce,id(),plan,targets,()=>true);assert.ok(draft);assert.match(describeCompletionDraft(draft),/historical result/);assert.equal(await completionDrafts.claim(account,nonce,draft.proof,()=>true),null);assert.equal(decodeCompletionDraft({...draft,proof:{...draft.proof,targets:[...targets,...targets]}},nonce,Date.now()),null);
 assert.equal(await commitReviewedWorkflow(account,nonce,draft.proof,id(),()=>true),"saved");const [m]=await getOutbox(account);assert.equal((await getOutbox(account)).length,1);await verifyWorkflowPush(account,[m],()=>{});const key=WORKFLOW_RECEIPT_PREFIX+draft.proof.proposalId;
 const receipt=()=>getMeta(account,key),status=()=>readLatestWorkflowStatus(account),ack={clientMutationId:m.clientMutationId,status:"APPLIED",data:{...row,title:"Algorithms",version:2}};
 await run({account,nonce,row,m,key,receipt,status,ack,draft,apply:(a=ack,current=()=>{})=>reconcileWorkflowAck(account,m,a,current)});
 }finally{await clearAccountData(account);restore();}}
test("one approved edit, no read before ACK, historical result survives later changes and duplicate ACK",async()=>fixture(async f=>{
 let s=await f.status();assert.deepEqual(s.steps.map(x=>x.state),["pending","waiting"]);assert.equal(s.confirmedChange,undefined);assert.equal(s.complete,false);
 await assert.rejects(f.apply({...f.ack,data:{...f.ack.data,title:"Wrong"}}));assert.equal((await f.status()).complete,false);
 await Promise.all([f.apply(),f.apply()]);s=await f.status();assert.equal(s.complete,true);assert.equal(s.confirmedChange,"Title: Algorithms");assert.deepEqual(s.steps.map(x=>x.state),["applied","applied"]);assert.deepEqual(await getOutbox(f.account),[]);
 await putTasks(f.account,[{...f.row,title:"Later",version:3}]);await f.apply();assert.equal((await f.status()).confirmedChange,"Title: Algorithms");assert.equal((await getLocalTasks(f.account))[0].title,"Later");assert.match(formatWorkflowStatus(await f.status()),/not the current task state/);
}));
test("rejected, conflicting or uncertain mutation cannot produce a read result",async()=>{for(const [state,ack] of [["conflict",{status:"CONFLICT",data:{serverTask:{version:2}}}],["rejected",{status:"REJECTED"}],["uncertain",{status:"REJECTED",error:"Legacy receipt requires review"}]])await fixture(async f=>{await f.apply({...ack,clientMutationId:f.m.clientMutationId,...(ack.data&&{data:{serverTask:{...f.row,...ack.data.serverTask}}})});const s=await f.status();assert.deepEqual(s.steps.map(x=>x.state),[state,state==="uncertain"?"uncertain":"blocked"]);assert.equal(s.confirmedChange,undefined);assert.equal(s.complete,false);});});
test("missing outbox evidence, account revocation and malformed receipt never fabricate the result",async()=>fixture(async f=>{
 let calls=0;await assert.rejects(f.apply(f.ack,()=>{if(++calls===2)throw Error("revoked");}));assert.equal((await f.status()).complete,false);
 const raw=await f.receipt();for(const bad of [{...raw,readAfter:undefined},{...raw,readAfter:"other"},{...raw,dependency:"after_first_applied",release:"waiting"},{...raw,steps:[{...raw.steps[0],reviewedPayload:undefined}]},{...raw,steps:[{...raw.steps[0],outcome:{status:"applied",version:9}}]}])assert.equal(decodeWorkflowReceipt(bad,raw.proposalId),null);
 await localTransaction(f.account,["outbox"],"readwrite",tx=>{tx.objectStore("outbox").delete(f.m.clientMutationId);return()=>undefined;});assert.equal((await f.status()).complete,false);assert.equal((await f.status()).confirmedChange,undefined);await assert.rejects(f.apply());
}));
test("priority and pinned scheduled date are read from verified ACK, not a later clock",async()=>{for(const [action,field,value] of [["set DSA to tier A","tier","A"],["move DSA to tomorrow","scheduledDate",null]])await fixture(async f=>{const expected=value??f.m.payload[field];await f.apply({...f.ack,data:{...f.row,version:2,[field]:expected}});assert.equal((await f.status()).confirmedChange,field==="tier"?"Priority: tier A":`Scheduled date: ${expected}`);},action+suffix);});
test("background proposal and status use same durable account boundary",async()=>fixture(async f=>{
 const scope=createHash("sha256").update(`${f.account}\0${f.nonce}`).digest("hex");let account=f.account;const storage={getItem:k=>k==="karma.mobile.account"?account:k==="karma-wake-session-v1"?f.nonce:null};const read=async id=>({userProfile:{id},tasks:[f.row]});
 const proposed=await prepareWorkerCompletion(scope,command,parseLocalWorkflow(command).command,id(),storage,read,async()=>"saved",completionDrafts);assert.equal(proposed.status,"read_complete");assert.equal(JSON.parse(proposed.completionProposal).targets.length,1);
 await f.apply();const deny=async()=>assert.fail("unexpected side effect");const ports={readSnapshot:read,readWorkflowStatus:readLatestWorkflowStatus,readSync:deny,readOutbox:deny};const result=await executeWorkerRead(scope,"workflow status",storage,ports);assert.equal(result.status,"read_complete");assert.match(result.text,/Historical server-confirmed change: Title: Algorithms/);
 const revoked=await executeWorkerRead(scope,"workflow status",storage,{...ports,readWorkflowStatus:async id=>{const s=await readLatestWorkflowStatus(id);account="different";return s;}});assert.equal(revoked.status,"binding_mismatch");assert.equal(revoked.text,undefined);
}));
