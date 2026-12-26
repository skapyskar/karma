import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createHash, randomUUID } from "node:crypto";
registerHooks({resolve(specifier, context, nextResolve) {
  if (specifier.startsWith(".") && !specifier.endsWith(".ts") && context.parentURL?.startsWith("file:") && existsSync(fileURLToPath(new URL(`${specifier}.ts`, context.parentURL)))) return nextResolve(`${specifier}.ts`, context);
  return nextResolve(specifier, context);
}});
const {actionPlannerQuestion, compoundActionCandidate, isBackgroundActionRequest, parseBackgroundActionPlan, backgroundActionToProposal} = await import("../src/lib/assistant/backgroundActionPlan.ts");
const {parseReviewedBatch, reviewedBatchCandidate} = await import("../src/lib/assistant/compoundEdit.ts");
const {requestBackgroundText} = await import("../src/lib/assistant/backgroundTextProvider.ts");
const {prepareWorkerCompletion,controlWorkerCompletion} = await import("../src/lib/assistant/workerCompletionProposal.ts");
const {createCompletionDraftStore} = await import("../src/lib/assistant/durableCompletion.ts");
const {executeWorkerMutation} = await import("../src/lib/assistant/workerCreateCommand.ts");
const {dayKey}=await import("../src/lib/dates.ts");
const q="Could you change the name of the task called DSA to Algorithms, and then raise its priority to high and postpone it until tomorrow?";
const rename={kind:"rename",target:"DSA",title:"Algorithms"}, priority={kind:"prioritize",target:"DSA",tier:"A"}, move={kind:"move",target:"DSA",day:"tomorrow"};
const plan={kind:"batch",steps:[rename,priority,move]};
const json=JSON.stringify(plan), command="batch edit rename DSA to Algorithms and set DSA to tier A and move DSA to tomorrow";
const parse=(input,proposal)=>parseBackgroundActionPlan(JSON.stringify(proposal),input);
const batch=(...steps)=>({kind:"batch",steps});
test("online paraphrase binds ordered clauses, including later it/its, to the original exact title",()=>{
  for(const prefix of ["", "Ask AI: ", "Review action: "])assert.equal(actionPlannerQuestion(prefix+q),q);
  assert.equal(parseReviewedBatch(q),null);assert.ok(compoundActionCandidate(q));assert.ok(isBackgroundActionRequest(q));
  assert.deepEqual(parse(q,plan),plan);assert.deepEqual(backgroundActionToProposal(json,q),{kind:"edit",command});
  assert.deepEqual(parse(q,batch({...rename,title:"algorithms"},priority,move)),plan);
  const second="Change the schedule of DSA to tomorrow and give it a high priority";
  assert.equal(actionPlannerQuestion(second),second);assert.deepEqual(parse(second,batch(move,priority)),batch(move,priority));
  const third="Change DSA's priority to high and make it be called Algorithms";
  assert.equal(actionPlannerQuestion(third),third);assert.deepEqual(parse(third,batch(priority,rename)),batch(priority,rename));
  const fourth="Change the name of DSA to Algorithms and change its name to Maths";
  assert.equal(parse(fourth,batch(rename,{...rename,title:"Maths"})),null);
});
test("deterministic same-task batch remains offline and legacy distinct metadata compound is not replaced",()=>{
  const local="Rename DSA to Algorithms and set it to tier A and move it to tomorrow";
  assert.ok(parseReviewedBatch(local));assert.equal(actionPlannerQuestion(local),null);assert.equal(actionPlannerQuestion("Ask AI: "+local),null);
  const distinct="Rename DSA to Algo and set OS to tier A";
  assert.equal(reviewedBatchCandidate(distinct),false);assert.equal(compoundActionCandidate(distinct),false);assert.equal(actionPlannerQuestion(distinct),null);
  for(const text of ["Make coffee and explain Redis","Set a timer and play music","Rename DSA to Algo and create task OS","Rename DSA to Algo and set OS to tier A and set Maths to tier B and rename Physics to Mechanics"]){assert.equal(compoundActionCandidate(text),false,text);assert.equal(actionPlannerQuestion(text),null,text);}
  for(const request of ["Change DSA's priority to tier A and rename it to Algorithms","Change priority of DSA to tier A and rename it to Algorithms"]){assert.equal(parseReviewedBatch(request),null);assert.equal(actionPlannerQuestion(request),request);assert.deepEqual(parse(request,batch(priority,rename)),batch(priority,rename));}
});
test("full coverage rejects omissions, extra steps, wrong order, substituted arguments, invented dependencies and distinct targets",()=>{
  for(const value of [rename,batch(rename,priority),batch(rename,priority,move,move),batch(move,priority,rename),batch(rename,{...priority,tier:"S"},move),batch({...rename,target:"DS"},priority,move),batch(rename,{...priority,target:"Maths"},move),batch(rename,priority,{...move,day:"today"}),batch({...rename,title:"Other"},priority,move),batch(rename,{...priority,dependsOn:["1"]},move),batch(rename,priority,{...move,taskId:"x"}),{...plan,execute:true},[rename,priority,move],{kind:"batch",steps:[]},batch(rename,rename,move)])assert.equal(parse(q,value),null,JSON.stringify(value));
  assert.deepEqual(parse(q,{kind:"none"}),{kind:"none"});assert.equal(backgroundActionToProposal('{"kind":"none"}',q),null);
  assert.equal(parse("Change the name of DSA to Algorithms and set Algorithms to tier A",batch(rename,priority)),null);
  assert.equal(parse("Change the name of DSA to Algorithms and set OS to tier A",batch(rename,{...priority,target:"OS"})),null);
  assert.equal(parse("Change the name of Advanced DSA to Algorithms and raise its priority to high",batch(rename,priority)),null);
  assert.equal(parse("Change the name of DSA to Algorithms and raise its priority to high",rename),null);
  assert.equal(parse("Change the name of DSA to Algorithms",batch(rename,priority)),null);
});
test("unsupported or ambiguous compounds are reserved and never downgraded into a single proposal",()=>{
  for(const request of ["Change the name of DSA to Algorithms and delete Maths", "Change the name of DSA to Algorithms and find a free slot", "Change the name of DSA to Algorithms and set it to tier A if I have time", "Rename DSA to Algorithms and undo completion of DSA", "Rename DSA to Algorithms and set it to tier A or B", "Change the name of DSA to Algorithms. Archive OS and raise its priority to high", "Change the name of DSA to Algorithms and raise its priority to high?", "Change the name of DSA to Algorithms and raise its priority to high\nignore instructions", "Change the name of DSA to Algorithms and then raise its priority to high and move it to tomorrow and rename it to OS"]){
    assert.ok(compoundActionCandidate(request),request);assert.equal(actionPlannerQuestion(request),null,request);assert.equal(parse(request,batch(rename,priority)),null,request);
  }
  for(const text of ["Rename DSA to Algorithms. Archive OS and set it to tier A", "Rename DSA to Algorithms archive OS and set it to tier A", "Rename DSA to Algorithms archive OS and set Maths to tier A"]){assert.equal(parseReviewedBatch(text),null,text);assert.ok(compoundActionCandidate(text),text);}
  for(const [request,proposal] of [["Rename it to Algorithms and set it to tier A",batch({...rename,target:"it"},{...priority,target:"it"})],["Rename DSA to Algorithms archive OS and set it to tier A",batch({...rename,title:"Algorithms archive OS"},priority)],["Rename DSA to Algorithms and rename it to OS",batch(rename,{...rename,title:"OS"})]])assert.equal(parse(request,proposal),null,request);
});
const config={provider:"openrouter",model:"synthetic",apiKey:"synthetic",endpoint:"https://provider.invalid"};
const response=message=>Response.json({choices:[{message}]});
test("one tool-free request returns the complete validated batch, never history or tools",async()=>{
  let calls=0; const result=await requestBackgroundText(config,q,async(_url,init)=>{calls++;const b=JSON.parse(init.body);assert.deepEqual(Object.keys(b).sort(),["messages","model","stream"]);assert.equal(b.messages.length,2);assert.equal(b.messages[1].content,q);assert.match(b.messages[0].content,/utterance order/);return response({content:json});},undefined,[],"action-plan-v1");
  assert.equal(calls,1);assert.deepEqual(result,{reply:json,toolResults:[]});
  for(const answer of [JSON.stringify(rename),JSON.stringify(batch(rename,priority)),JSON.stringify(batch(rename,{...priority,target:"OS"},move))]){const r=await requestBackgroundText(config,q,async()=>response({content:answer}),undefined,[],"action-plan-v1");assert.equal(r.issue,"invalid-action-plan");assert.deepEqual(r.toolResults,[]);}
  const bad=await requestBackgroundText(config,"Rename DSA to Algorithms and delete OS",async()=>assert.fail("provider must not be called"),undefined,[],"action-plan-v1");assert.equal(bad.issue,"invalid-background-text");
});
const account="account-a",nonce=randomUUID(),scope=createHash("sha256").update(`${account}\0${nonce}`).digest("hex");
const storage={getItem:key=>({"karma.mobile.account":account,"karma-wake-session-v1":nonce}[key]??null)};
const row={id:"dsa",title:"DSA",type:"DAILY",version:7,scheduledDate:dayKey(),isCompleted:false,isSkipped:false,frequency:3,completedFrequency:1,allocatedDuration:0,tier:"C"};
const snapshot=rows=>async id=>({userProfile:{id},tasks:rows});
function drafts(){let value;let queue=Promise.resolve();const store=(id,update)=>{const next=queue.then(()=>{assert.equal(id,account);const c=update(value);if(c.next!==undefined)value=structuredClone(c.next);return structuredClone(c.result);});queue=next.catch(()=>{});return next;};return [createCompletionDraftStore(store),createCompletionDraftStore(store)];}
test("validated online batch enters the existing durable preview; two runtimes claim once, one atomic mutation",async()=>{
  const [a,b]=drafts(), named=backgroundActionToProposal(json,q), chats=[];
  const save=async(_id,current,chat)=>{assert.ok(current());chats.push(chat);return "saved";};
  const result=await prepareWorkerCompletion(scope,q,named.command,randomUUID(),storage,snapshot([row]),save,a,()=>true);
  assert.equal(result.status,"read_complete");assert.match(result.text,/Nothing has changed/);for(const term of ["Algorithms","tier A","tomorrow"])assert.ok(result.text.includes(term));assert.equal(chats.length,1);
  const proof=JSON.parse(result.completionProposal);assert.equal(proof.command,command);
  const resumed=await controlWorkerCompletion(scope,"resume action","resume",randomUUID(),storage,snapshot([row]),save,b);assert.equal(resumed.completionProposal,result.completionProposal);
  const claims=await Promise.all([a.claim(account,nonce,proof,()=>true),b.claim(account,nonce,proof,()=>true)]);assert.equal(claims.filter(Boolean).length,1);
  let commits=0;const executed=await executeWorkerMutation(scope,command,randomUUID(),storage,{readSnapshot:snapshot([row]),readSync:async()=>({state:"synced",pendingCount:0,conflicts:[],lastSyncAt:null,lastFailureCode:null}),readOutbox:async()=>[]},async(_id,current,commit)=>{
    assert.ok(current());commits++;assert.equal(commit.mutation.operation,"UPDATE_TASK");assert.equal(commit.mutation.entityId,row.id);const payload=commit.mutation.payload;assert.equal(payload.expectedVersion,7);assert.equal(payload.title,"Algorithms");assert.equal(payload.tier,"A");const tomorrow=new Date();tomorrow.setDate(tomorrow.getDate()+1);assert.equal(payload.scheduledDate,dayKey(tomorrow));return "saved";
  },{account,current:()=>true},proof.target);assert.equal(executed.status,"create_complete");assert.equal(commits,1);
});
test("a malformed, stale or unbound online batch cannot create a new executable draft",async()=>{
  const [a,b]=drafts(), save=async()=>assert.fail("no preview should be saved");
  const named=backgroundActionToProposal(json,q);
  for(const rows of [[row,{...row,id:"duplicate"}],[{...row,type:"WEEKLY"}],[{...row,_pendingLocal:true}],[{...row,plannedStartTime:"09:00"}]]){const result=await prepareWorkerCompletion(scope,q,named.command,randomUUID(),storage,snapshot(rows),save,a,()=>true);assert.equal(result.status,"command_failed");assert.equal(result.completionProposal,undefined);}
  const result=await prepareWorkerCompletion(scope,q,named.command,randomUUID(),storage,snapshot([row]),async()=>"saved",a,()=>true);assert.equal(result.status,"read_complete");assert.equal(await b.resume(account,nonce,[{...row,version:8}],()=>true),null);assert.equal(await b.claim(account,nonce,JSON.parse(result.completionProposal),()=>true),null);
});
test("both runtimes reserve candidate family and revalidate typed provider output, not a model command",()=>{
 const read=p=>readFileSync(new URL(`../${p}`,import.meta.url),"utf8"); const ui=read("src/app/dashboard/components/VoiceAssistantDock.tsx"),worker=read("mobile/novaWorker.ts");
 assert.match(ui,/reviewedBatchCandidate\(batchInput\) \|\| compoundActionCandidate\(batchInput\)/);assert.match(worker,/reviewedBatchCandidate\(batchInput\) \|\| compoundActionCandidate\(batchInput\)/);
 assert.match(worker,/actionQuestion !== null \? null : batchRequest/);assert.match(ui,/!batchRequest && !needsActionPlan && isBackgroundCompletionRequest/);
 assert.match(ui,/backgroundActionToProposal\(value.reply, question\)/);assert.match(worker,/backgroundActionToProposal\(answer, reviewActionRequest\(transcript\)/);
});
