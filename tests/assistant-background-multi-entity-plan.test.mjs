import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createHash, randomUUID } from "node:crypto";
registerHooks({resolve(specifier,context,nextResolve) {
  if (specifier.startsWith(".") && !specifier.endsWith(".ts") && context.parentURL?.startsWith("file:") && existsSync(fileURLToPath(new URL(`${specifier}.ts`, context.parentURL)))) return nextResolve(`${specifier}.ts`, context);
  return nextResolve(specifier,context);
}});
const {actionPlannerQuestion, compoundActionCandidate, parseBackgroundActionPlan, backgroundActionToProposal} = await import("../src/lib/assistant/backgroundActionPlan.ts");
const {parseLocalWorkflow, resolveLocalWorkflow} = await import("../src/lib/assistant/localWorkflow.ts");
const {requestBackgroundText} = await import("../src/lib/assistant/backgroundTextProvider.ts");
const {createCompletionDraftStore} = await import("../src/lib/assistant/durableCompletion.ts");
const {prepareWorkerCompletion, controlWorkerCompletion} = await import("../src/lib/assistant/workerCompletionProposal.ts");
const {planWorkflowCommit} = await import("../src/lib/assistant/localWorkflowCommit.ts");
const {summarizeWorkflow} = await import("../src/lib/offline/workflowReceipts.ts");
const {dayKey} = await import("../src/lib/dates.ts");
const rename={kind:"rename",target:"DSA",title:"Algorithms"}, priority={kind:"prioritize",target:"OS",tier:"A"}, move={kind:"move",target:"OS",day:"tomorrow"};
const workflow=(...steps)=>({kind:"workflow",steps});
const q="Could you change the name of DSA to Algorithms and raise the priority of OS to high?";
const json=JSON.stringify(workflow(rename,priority));
const compile=(request,proposal)=>backgroundActionToProposal(JSON.stringify(proposal),request);
const canonical="rename DSA to Algorithms and set OS to tier A";
const account="acct",nonce=randomUUID(),scope=createHash("sha256").update(`${account}\0${nonce}`).digest("hex");
const storage={getItem:key=>({"karma.mobile.account":account,"karma-wake-session-v1":nonce}[key]??null)};
const rows=[{id:"dsa",userId:account,title:"DSA",type:"DAILY",version:7,tier:"C",scheduledDate:dayKey(),isCompleted:false,isSkipped:false},{id:"os",userId:account,title:"OS",type:"BACKLOG",version:3,tier:"C",isCompleted:false,isSkipped:false}];
const snapshot=rows=>async id=>({userProfile:{id},tasks:rows});
const draftStore=()=>{let data;return createCompletionDraftStore(async(id,update)=>{assert.equal(id,account);const c=update(data);if(c.next!==undefined)data=structuredClone(c.next);return structuredClone(c.result);});};
test("two explicit independently named clauses compile into the existing workflow envelope",()=>{
 assert.equal(actionPlannerQuestion(q),q);assert.equal(actionPlannerQuestion("Review action: "+q),q);assert.equal(actionPlannerQuestion("Ask AI: "+q),q);
 assert.deepEqual(parseBackgroundActionPlan(json,q),workflow(rename,priority));assert.deepEqual(backgroundActionToProposal(json,q),parseLocalWorkflow(canonical));
 assert.equal(actionPlannerQuestion(canonical),null);
 for(const [request,steps] of [["Change DSA's name to Algorithms and postpone OS until tomorrow",[rename,move]],["Change the name of DSA to Algorithms and give OS a high priority",[rename,priority]],["Change the name of DSA to Algorithms; set OS to tier A",[rename,priority]]]){
   assert.ok(compile(request,workflow(...steps)),request);
 }
});
test("wrong order, incomplete clauses, ungrounded targets and invented dependency metadata are rejected",()=>{
 for(const proposal of [workflow(priority,rename),workflow(rename),workflow(rename,priority,move),workflow({...rename,title:"Maths"},priority),workflow(rename,{...priority,target:"DSA"}),workflow(rename,{...priority,tier:"S"}),workflow(rename,{...priority,dependsOn:[0]}),{...workflow(rename,priority),execute:true},{kind:"batch",steps:[rename,priority]},rename]) assert.equal(compile(q,proposal),null,JSON.stringify(proposal));
 assert.equal(compile("Change the name of Advanced DSA to Algorithms and raise the priority of OS to high",workflow(rename,priority)),null);
});
test("independent workflows never flatten ordering, conditions, pronouns, or mixed capabilities",()=>{
 for(const request of ["Change the name of DSA to Algorithms then raise the priority of OS to high","Change the name of DSA to Algorithms and raise the priority of OS to high if possible","Change the name of DSA to Algorithms and start focus for 25 minutes","Change the name of DSA to Algorithms and raise its priority to high","Change the name of DSA to Algorithms and raise the priority of OS to high and move Maths to tomorrow"]){
   assert.equal(compile(request,workflow(rename,priority)),null,request);assert.ok(compoundActionCandidate(request),request);
 }
 assert.equal(compile("Rename DSA to Algorithms and set DSA to tier A",workflow(rename,{...priority,target:"DSA"})),null);
 assert.equal(compile("Rename DSA to Algorithms and set their to tier A",workflow(rename,{...priority,target:"their"})),null);
 assert.equal(compile("Rename DSA to Algorithms and undo completion of OS",workflow(rename,{kind:"undo",target:"OS"})),null);
});
test("provider sends no account data, history or tools and validates typed independent workflow",async()=>{
 const config={provider:"openrouter",model:"synthetic",apiKey:"synthetic",endpoint:"https://provider.invalid"};let calls=0;
 const request=async(_url,init)=>{calls++;const b=JSON.parse(init.body);assert.deepEqual(Object.keys(b).sort(),["messages","model","stream"]);assert.equal(b.messages.length,2);assert.equal(b.messages[1].content,q);assert.match(b.messages[0].content,/two different explicitly named original tasks/);return Response.json({choices:[{message:{content:json}}]});};
 const result=await requestBackgroundText(config,q,request,undefined,[],"action-plan-v1");assert.deepEqual(result,{reply:json,toolResults:[]});assert.equal(calls,1);
 assert.equal((await requestBackgroundText(config,q,async()=>Response.json({choices:[{message:{content:JSON.stringify(workflow(priority,rename))}}]}),undefined,[],"action-plan-v1")).issue,"invalid-action-plan");
});
test("AI workflow uses the same durable review and local admission, with separate outcome evidence",async()=>{
 const plan=backgroundActionToProposal(json,q), store=draftStore(), turn=randomUUID();
 const proposed=await prepareWorkerCompletion(scope,q,plan.command,turn,storage,snapshot(rows),async()=>"saved",store,()=>true);
 assert.equal(proposed.status,"read_complete");assert.match(proposed.text,/Nothing has changed/);assert.match(proposed.text,/server sync may apply them separately/);
 const proof=JSON.parse(proposed.completionProposal);assert.deepEqual(proof.targets.map(t=>t.taskId),["dsa","os"]);
 const resumed=await controlWorkerCompletion(scope,"Resume action","resume",randomUUID(),storage,snapshot(rows),async()=>"saved",store);assert.equal(resumed.completionProposal,proposed.completionProposal);
 assert.equal(await store.claim(account,nonce,proof,()=>true),null); // no legacy single-action write
 const draft=await store.resume(account,nonce,rows,()=>true), now=Date.now(), ids=[randomUUID(),randomUUID()];
 const admitted=planWorkflowCommit(account,nonce,proof,draft,rows,[],0,now,randomUUID(),ids);assert.ok(admitted);
 assert.deepEqual(admitted.mutations.map(m=>[m.entityId,m.payload.expectedVersion]),[["dsa",7],["os",3]]);assert.deepEqual(admitted.receipt.steps.map(s=>s.mutationId),ids);
 assert.equal(admitted.mutations[0].payload.title,"Algorithms");assert.equal(admitted.mutations[1].payload.tier,"A");
 assert.equal(summarizeWorkflow(admitted.receipt,admitted.mutations).complete,false);
 assert.equal(planWorkflowCommit(account,nonce,proof,draft,[rows[0],{...rows[1],version:4}],[],0,now,randomUUID(),ids),null);
});
test("wrong account, duplicate targets, stale targets or revoked authorization cannot create an executable draft",async()=>{
 const plan=backgroundActionToProposal(json,q), save=async()=>assert.fail("must not present invalid workflow");
 for(const changed of [[...rows,{...rows[1],id:"duplicate"}],[rows[0],{...rows[1],type:"WEEKLY"}],[rows[0],{...rows[1],_pendingLocal:true}],[rows[0],{...rows[1],id:"dsa"}]]){
  const store=draftStore();const result=await prepareWorkerCompletion(scope,q,plan.command,randomUUID(),storage,snapshot(changed),save,store,()=>true);assert.equal(result.status,"command_failed");assert.equal(result.completionProposal,undefined);
 }
 const store=draftStore();assert.equal((await prepareWorkerCompletion(scope,q,plan.command,randomUUID(),storage,snapshot(rows),save,store,()=>false)).status,"binding_mismatch");
 assert.equal((await prepareWorkerCompletion(scope,q,plan.command,randomUUID(),storage,async()=>({userProfile:{id:"other"},tasks:rows}),save,store,()=>true)).status,"profile_missing");
 assert.equal(resolveLocalWorkflow(plan,[rows[0],{...rows[1],title:"Other"}]),null);
});
test("foreground and background reuse the same workflow proposal path instead of sending provider commands to execution",()=>{
 const read=path=>readFileSync(new URL(`../${path}`,import.meta.url),"utf8");const ui=read("src/app/dashboard/components/VoiceAssistantDock.tsx"), worker=read("mobile/novaWorker.ts");
 assert.match(ui,/if \(parsed.kind === "workflow"\) plannedWorkflow = parsed/);assert.match(ui,/completionDrafts.saveWorkflow\(userId, nonce, requestId, plannedWorkflow, targets, current\)/);
 assert.match(worker,/planned.kind === "workflow" \? planned.command : namedActionCommand\(planned\)/);assert.match(worker,/prepareWorkerCompletion\(scope, transcript, proposalCommand/);
});
