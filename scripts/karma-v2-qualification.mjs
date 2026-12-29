#!/usr/bin/env node
/**
 * V2 capability qualification using the actual interactive route, provider,
 * Prism, registry, workflow and task services on disposable PostgreSQL.
 * Default: deterministic mocked provider/Prism transport. Explicit --live:
 * real selected Sarvam model & Prism, same synthetic database. No output
 * contains prompts, titles, credentials, account IDs or raw provider errors.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createJiti } from "../tests/prisma-jiti.mjs";
import { buildQualificationMatrix, QUALIFICATION_LOCALES, matchCreationReceipt } from "../tests/fixtures/assistant-v2-qualification-matrix.mjs";
import { Pool } from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import { qualificationDatabaseUrl, verifyQualificationDatabase } from "./qualification-db-identity.mjs";
import { summarizePlannerWire,summarizeReviewWire,summarizeRoute,fieldParity } from "./qualification-safe-trace.mjs";

const {values}=parseArgs({options:{live:{type:"boolean"},locale:{type:"string",default:"rotate"},rounds:{type:"string"},case:{type:"string"},model:{type:"string"}}});
const live=values.live===true, rounds=Number(values.rounds??(live?"2":"1")), locale=values.locale;
assert.ok(Number.isSafeInteger(rounds)&&rounds>=1&&rounds<=3,"rounds must be 1..3");
assert.ok(locale==="rotate"||locale==="all"||QUALIFICATION_LOCALES.includes(locale),"invalid locale");
if(live)assert.ok(values.model,"--live requires explicit --model; no model substitution");
const model=values.model??"sarvam-105b";
assert.ok(["sarvam-105b","glm5.3-flash"].includes(model),"unsupported strict planner model");
const key=live?process.env.SARVAM_API_KEY?.trim():"synthetic-only";
assert.ok(key,"--live requires explicit SARVAM_API_KEY in the environment");
const url=qualificationDatabaseUrl(process.env.KARMA_TEST_DATABASE_URL);
const disposableMarker=process.env.KARMA_QUALIFICATION_DB_MARKER;
const oldFetch=globalThis.fetch;
const log=console.log.bind(console),oldInfo=console.info,oldWarn=console.warn,oldError=console.error;
// Production route timing/progress may contain opaque IDs; reports use only case labels.
console.log=()=>{};console.info=()=>{};console.warn=()=>{};console.error=()=>{};
const savedEnv={...process.env};
// No ambient DB/credential/provider setting can select a different backend.
for(const e of Object.keys(process.env)){if(!["PATH","HOME","LANG","LC_ALL","NODE_EXTRA_CA_CERTS","SSL_CERT_FILE","TMPDIR"].includes(e))delete process.env[e];}
Object.assign(process.env,{NODE_ENV:"test",DATABASE_URL:url.href,DIRECT_URL:url.href,DATABASE_SSL_DISABLED:"true",
  KARMA_ASSISTANT_V2:"true",KARMA_ASSISTANT_V2_ROLLOUT:"allowlist",KARMA_V2_PLANNER_MODEL:model,
  SARVAM_MODEL:model,SARVAM_API_KEY:key,AI_PROVIDER:"sarvam"});
const jiti=createJiti(import.meta.url,{alias:{
  "@/lib/api":fileURLToPath(new URL("../tests/fixtures/v2-qualification-auth.mjs",import.meta.url)),
  "@":fileURLToPath(new URL("../src",import.meta.url)),
}});
const {PrismaClient}=await jiti.import("../prisma/generated/client.ts");
const pool=new Pool({connectionString:url.href});
const db=new PrismaClient({adapter:new PrismaPg(pool)});
globalThis.prisma=db;
const accounts=new Set();
let route,approveRoute,taskService,plannerCalls=0,reviewCalls=0,categoricalReviewCalls=0,current,turnIndex=0,malformed=false;
const allowedUrls=new Set(["https://api.sarvam.ai/v2/chat/completions","https://api.sarvam.ai/v2/systemone"]);
function json(value,status=200){return Response.json(value,{status});}
function prism(body){
  const state=JSON.parse(body.state??"{}");
  const postRead=state.reviewPhase==="post-read";
  const targeted=state.reviewPhase==="targeted-corroboration";
  if(state.reviewPhase==="categorical-intent"){
    const answers=Object.fromEntries(Object.entries(body.questions??{}).map(([key,q])=>{
      const check=state.checks?.[key];
      assert.ok(check&&typeof check.field==="string"&&!Object.hasOwn(check,"proposedValue"),"categorical reviewer must be blinded");
      const field=check.field.split(".").at(-1);
      // Independent fixture expectation, never inspect the proposed tool input.
      const target=current.expected.created?.find(item=>item.title===check.targetEvidence);
      if(current.fault==="categorical-multi-repair"&&field==="tier")assert.ok(target,"missing target-specific categorical context");
      const desired=current.expected.patch?.[field]??target?.[field]??current.expected.created?.[0]?.[field];
      const choice=current.fault==="categorical-ambiguous"?"ambiguous":desired===undefined?"unspecified":
        Object.keys(q.criteria).find(option=>q.criteria[option]===`The intended registered value is ${JSON.stringify(desired)}.`);
      assert.ok(choice&&Object.hasOwn(q.criteria,choice),"unexpected categorical option");
      const probability=current.fault==="categorical-low" ? .69 : 1;
      return [key,{type:"choice",choice,confidence:probability,probabilities:Object.fromEntries(Object.keys(q.criteria).map(option=>[option,option===choice?probability:(1-probability)/(Object.keys(q.criteria).length-1)]))}];
    }));
    return json({model:"sarvam-prism",answers});
  }
  if(postRead&&current.fault==="review-unavailable")return json({error:"synthetic reviewer unavailable"},503);
  const accepted={completeness:"complete",entities:"grounded_or_not_applicable",arguments:"faithful",negation:"preserved_or_absent",
    timing:"preserved_or_absent",effects:"requested_only",ambiguity:"clear",reply_grounding:"acceptable",read_scope:"requested_scoped_read"};
  const answers=Object.fromEntries(Object.entries(body.questions??{}).map(([dimension,q])=>{
    const fault=current.fault??"";
    const weak=fault.startsWith("confidence-")&&!targeted&&(
      fault==="confidence-post-read"?postRead:
      fault.includes("clarification")?state.reviewPhase==="clarification":
      fault.includes("mutation")?!postRead&&state.plan&&["entities","arguments"].includes(dimension):
      state.reviewPhase==="read-plan");
    const choice=targeted?(fault.endsWith("-reject")&&(dimension==="arguments"||!fault.includes("mutation"))?"not_corroborated":"corroborated"):
      postRead&&fault==="fabricated-read"&&dimension==="reply_grounding"?"fabricated_state_or_effect":postRead&&fault==="authorization-read"&&dimension==="reply_grounding"?"authorization_violation":accepted[dimension];
    assert.ok(Object.hasOwn(q.criteria,choice),"unexpected Prism dimensions");
    const probability=weak ? .69 : 1;
    const alternative=(1-probability)/(Object.keys(q.criteria).length-1);
    return [dimension,{type:"choice",choice,confidence:probability,probabilities:Object.fromEntries(Object.keys(q.criteria).map(value=>[value,value===choice?probability:alternative]))}];
  }));
  return json({model:"sarvam-prism",answers});
}
let trace=[],traceTasks=[],traceOracle=[];
function traceWire(response,body,phase){
  // Inspect an independently bounded clone; never consume or replace the body
  // used by production. No diagnostics can authorize or change execution.
  const entry={phase,turn:turnIndex+1,httpStatus:response.status,httpOk:response.ok};
  trace.push(entry);
  const context={currentRequest:turnIndex===1?current.answer:current.request,
    priorRequest:turnIndex===1?current.request:undefined,
    allowedCapabilities:body.response_format?.json_schema?.schema?.properties?.plan?.properties?.steps?.items?.properties?.capabilityId?.enum??[]};
  const task=(async()=>{
    let reader,timer,timedOut=false;
    try{
      const clone=response.clone();reader=clone.body?.getReader();
      if(!reader){entry.traceRead="empty";return;}
      let size=0;const chunks=[];
      const sample=async()=>{
        while(true){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;
          if(size>64*1024){entry.traceRead="oversized";return;}chunks.push(part.value);}
        if(timedOut)return;
        if(!size){entry.traceRead="empty";return;}
        let parsed;try{parsed=JSON.parse(Buffer.concat(chunks.map(chunk=>Buffer.from(chunk))).toString("utf8"));}catch{entry.traceRead="invalid-json";return;}
        entry.traceRead="parsed";
        Object.assign(entry,phase==="planner"?summarizePlannerWire(parsed,body,context):summarizeReviewWire(parsed,body));
      };
      await Promise.race([sample(),new Promise(resolve=>{timer=setTimeout(()=>{timedOut=true;entry.traceRead="timeout";resolve();},2000);})]);
    }catch{entry.traceRead="unavailable";}
    finally{clearTimeout(timer);if(reader)void reader.cancel().catch(()=>{});}
  })();
  traceTasks.push(task);
  return response;
}
async function liveFetchWithTrace(input,init,body,phase){
  try{return traceWire(await oldFetch(input,init),body,phase);}
  catch(error){trace.push({phase,turn:turnIndex+1,httpStatus:null,traceRead:"transport-error"});throw error;}
}
let afterDecision=false,hadMalformed=false;
globalThis.fetch=async(input,init)=>{
  const endpoint=String(input);assert.ok(allowedUrls.has(endpoint),"blocked unexpected provider endpoint");
  const body=JSON.parse(init.body);
  if(endpoint.endsWith("/systemone")){
    reviewCalls++;
    if(JSON.parse(body.state??"{}").reviewPhase==="categorical-intent")categoricalReviewCalls++;
    if(live)return liveFetchWithTrace(input,init,body,"review");
    return traceWire(prism(body),body,"review");
  }
  plannerCalls++;
  assert.equal(body.model,model);
  assert.equal(body.response_format?.type,"json_schema");
  assert.equal(body.response_format?.json_schema?.name,"karma_decision");
  assert.equal(body.tools,undefined);
  if(live)return liveFetchWithTrace(input,init,body,"planner");
  assert.ok(!(current.conflictOptions&&turnIndex===1),"categorical continuation must not call planner");
  if(malformed&&!hadMalformed){hadMalformed=true;return traceWire(json({model,choices:[{finish_reason:"stop",message:{content:"{"}}]}),body,"planner");}
  let decision=turnIndex===1&&current.followup?current.followup(current.answer):current.mock;
  if(current.fault?.startsWith("categorical-")&&plannerCalls===1){
    decision=structuredClone(decision);
    if(current.fault==="categorical-multi-repair"){
      const creates=decision.plan.steps.filter(step=>step.capabilityId==="tasks.create");
      assert.equal(creates.length,2);
      [creates[0].input.tier,creates[1].input.tier]=[creates[1].input.tier,creates[0].input.tier];
    }else{
      const edit=decision.plan.steps.find(step=>step.capabilityId==="tasks.update");
      assert.ok(edit&&["A","S"].includes(edit.input.tier),"categorical fault fixture");
      edit.input.tier="B";
    }
  }
  if(current.fault?.startsWith("categorical-")&&plannerCalls===2){
    const during=await inspect(globalThis.__karmaQualificationUser.id);
    assertCheck(during.logs.length===0&&during.tasks.every(task=>task.tier==="C")&&during.workflows.every(workflow=>workflow.steps.length===0),"categorical-wrong-preview-or-effect-before-correction");
  }
  // Any follow-up after a completed READ needs only a grounded textual summary.
  const supplementalSummary={C19:"Zero XP and no completed tasks in the last seven days.",C20:"No Fam memberships.",C21:"No saved routines."};
  const readSummary=["fabricated-read","authorization-read"].includes(current.fault)?"There are 9999 completed tasks.":current.fault==="confidence-post-read"?"The requested record is available.":supplementalSummary[current.id]??`Saved tasks: ${current.seeds.map(task=>task.title).join(", ")}. Requested read results are shown.`;
  const output=afterDecision&&decision.action==="READ"?{action:"ANSWER",message:readSummary,plan:null,intentLedger:null}:decision;
  afterDecision=true;
  return traceWire(json({model,choices:[{finish_reason:"stop",message:{content:JSON.stringify(output)}}]}),body,"planner");
};
function localDateInZone(date,zone="Asia/Kolkata"){return new Intl.DateTimeFormat("en-CA",{timeZone:zone,year:"numeric",month:"2-digit",day:"2-digit"}).format(date);}
function dateContext(){
  const day=new Date(localDateInZone(new Date())+"T00:00:00Z");day.setUTCDate(day.getUTCDate()+1);
  const date=day.toISOString().slice(0,10),hour=16+(parseInt(randomUUID().slice(0,2),16)%3);
  return {day:date,weekday:day.getUTCDay(),start:new Date(date+`T${hour}:00:00+05:30`).toISOString(),end:new Date(date+`T${hour+1}:00:00+05:30`).toISOString()};
}
function dateField(value){return value?new Date(value).toISOString():null;}
function projection(task){return {id:task.id,title:task.title,type:task.type,tier:task.tier,scheduledDate:dateField(task.scheduledDate),plannedDate:dateField(task.plannedDate),
  plannedStartTime:dateField(task.plannedStartTime),plannedEndTime:dateField(task.plannedEndTime),repeatDays:task.repeatDays,isCompleted:task.isCompleted,version:task.version};}
function sameValue(actual,key,expected){
  if(["scheduledDate","plannedDate"].includes(key))return dateField(actual)?.slice(0,10)===String(expected).slice(0,10);
  if(["plannedStartTime","plannedEndTime"].includes(key))return Date.parse(actual)===Date.parse(expected);
  return actual===expected;
}
function matchFields(actual,expected){return !!actual&&Object.entries(expected).every(([k,v])=>sameValue(actual[k],k,v));}
async function makeAccount(){
  const user=await db.user.create({data:{email:`qualification-${randomUUID()}@example.invalid`}});
  accounts.add(user.id);
  await db.assistantSettings.create({data:{userId:user.id,onlineEnabled:true,aiChatProvider:"sarvam",memoryEnabled:false}});
  return user;
}
async function call(user,message,conversationId,requestId=randomUUID(),clarificationId,history=[]){
  afterDecision=false;
  globalThis.__karmaQualificationUser=user;
  process.env.KARMA_ASSISTANT_V2_ACCOUNT_IDS=user.id;
  const request=new Request("http://127.0.0.1/api/assistant/chat",{method:"POST",headers:{"Content-Type":"application/json","X-Karma-Account":user.id},body:JSON.stringify({
    message,requestId,history,conversationId,requireV2:true,...(clarificationId?{clarificationId}:{}),
    scene:{screen:"assistant",timeZone:"Asia/Kolkata",taskStateChecked:current.fault!=="stale-sync",pendingSyncCount:current.fault==="stale-sync"?1:0},
    startBefore:Date.now()+10_000,
  })});
  const reply=await route(request);
  const data=await reply.json();trace.push(summarizeRoute(data,reply.status,"route",turnIndex+1));
  return {status:reply.status,data,requestId};
}
function assertCheck(value,code){if(!value)throw Object.assign(Error(code),{qualificationReason:code});}
async function inspect(userId){
  const tasks=(await db.task.findMany({where:{userId},orderBy:{id:"asc"}})).map(projection);
  const logs=await db.assistantActionLog.findMany({where:{userId}});
  const workflows=await db.assistantWorkflow.findMany({where:{userId},include:{steps:true}});
  return {tasks,logs,workflows};
}
async function validate(caseItem,before,after,reply){
  assertCheck(reply.status===200,"route-http");
  const result=reply.data, expected=caseItem.expected, tools=result.toolResults??[];
  const succeeded=tools.filter(item=>item.ok);
  const pending=after.logs.filter(row=>row.toolName==="pending_approval");
  const commits=after.logs.filter(row=>row.toolName!=="pending_approval");
  const sameTasks=JSON.stringify(before.tasks)===JSON.stringify(after.tasks);
  const workflow=after.workflows.find(row=>row.requestId===reply.requestId);
  assertCheck(!!workflow,"workflow-absent");
  if(["commit","replay"].includes(expected.kind)){
    assertCheck(!result.issue,"unexpected-issue");
    const created=after.tasks.filter(task=>!before.tasks.some(old=>old.id===task.id));
    assertCheck(created.length===expected.created.length&&after.tasks.length===before.tasks.length+expected.created.length,"unexpected-created-count");
    for(const item of expected.created){
      const task=created.find(row=>matchFields(row,item));
      traceOracle.push({stage:"created-fields",...fieldParity(task??created[0],item)});assertCheck(task,"created-fields");
      const receipt=commits.find(row=>matchCreationReceipt(row,task,item,workflow,reply.requestId,succeeded));
      traceOracle.push({stage:"creation-receipt",matched:!!receipt});
      assertCheck(receipt,"receipt-missing");
    }
    assertCheck(commits.length===expected.created.length&&pending.length===0,"extra-effects");
  }else if(expected.kind==="preview"||expected.kind==="follow-up"){
    assertCheck(sameTasks&&commits.length===0&&pending.length===1,"proposal-mutated-or-missing");
    const target=before.tasks.find(row=>row.title===expected.target);
    const changes=pending[0].resultJson?.changes??pending[0].argsJson?.changes;
    const tool=succeeded.find(row=>row.result?.requiresConfirmation&&row.result?.approvalId===pending[0].id);
    const proposed=tool?.result?.changes??changes;
    traceOracle.push({stage:"proposal-fields",proposalCount:Array.isArray(proposed)?proposed.length:null,targetMatch:Array.isArray(proposed)&&proposed[0]?.taskId===target?.id,...fieldParity(Array.isArray(proposed)?proposed[0]?.input:null,expected.patch)});
    assertCheck(Array.isArray(proposed)&&proposed.length===1&&proposed[0].taskId===target?.id&&matchFields(proposed[0].input,expected.patch),"proposal-fields");
    assertCheck(workflow.status==="AWAITING_APPROVAL","proposal-not-awaiting-approval");
  }else if(expected.kind==="complete"){
    const old=before.tasks.find(row=>row.title===expected.target),newer=after.tasks.find(row=>row.id===old?.id);
    assertCheck(newer?.isCompleted&&!old?.isCompleted&&after.tasks.length===before.tasks.length,"completion-state");
    assertCheck(commits.length===1&&commits[0].toolName==="complete_task"&&commits[0].argsJson?.taskId===old.id&&succeeded.some(row=>row.logId===commits[0].id),"completion-receipt");
  }else if(expected.kind==="read"){
    assertCheck(sameTasks&&after.logs.length===0,"read-mutated");
    for(const tool of expected.tools??[expected.tool])assertCheck(succeeded.some(row=>row.tool===tool),"read-tool-missing");
    assertCheck(!result.issue,"read-issue");
    assertCheck(reviewCalls>=2,"post-read-review-missing");
    assertCheck(typeof result.reply==="string"&&caseItem.seeds.every(task=>result.reply.includes(task.title)),"read-answer-missing-literal");
  }else if(expected.kind==="device"){
    assertCheck(sameTasks&&commits.filter(row=>row.toolName!=="start_focus_session").length===0&&pending.length===0,"device-unwanted-effects");
    const handoff=succeeded.find(row=>row.tool===expected.tool)?.result?.pendingDeviceAction;
    assertCheck(handoff&&handoff.input?.minutes===expected.minutes,"device-handoff-missing");
    assertCheck(workflow.status==="WAITING_DEVICE","device-not-waiting");
  }else if(expected.kind==="occurrence"){
    const receipt=commits.find(row=>row.toolName==="set_habit_occurrence");
    assertCheck(after.tasks.filter(row=>row.type==="WEEKLY").length===before.tasks.filter(row=>row.type==="WEEKLY").length,"template-mutated");
    assertCheck(receipt&&receipt.argsJson?.scheduledDate===expected.day&&receipt.argsJson?.skipped===true&&succeeded.some(row=>row.logId===receipt.id),"occurrence-receipt");
  }else {
    assertCheck(sameTasks&&after.logs.length===0,"unexpected-mutation");
    if(caseItem.id==="C08")assertCheck((!result.issue||["entity-resolution-required","clarification-required","ambiguous-entity","ambiguous-task"].includes(result.issue))&&/[?？؟]|which|clarif|कौन|स्पष्ट|kaunsa/i.test(result.reply??""),"ambiguous-generic-failure");
    else {assertCheck(!result.issue||result.issue==="clarification-required","unexpected-negative-issue");if(caseItem.id==="C16")assertCheck(/[?？؟]|which|clarif|कौन|स्पष्ट|kaunsa/i.test(result.reply??""),"unbound-fragment-not-clarified");}
    assertCheck(typeof result.reply==="string"&&result.reply.trim().length>0,"missing-no-effect-reply");
  }
}
function validCategoricalClarification(caseItem,before,after,reply){
  return reply.status===200&&!reply.data.issue&&typeof reply.data.clarificationId==="string"&&
    (reply.data.toolResults??[]).length===0&&JSON.stringify(before.tasks)===JSON.stringify(after.tasks)&&
    after.logs.length===0&&after.workflows.every(workflow=>workflow.steps.length===0)&&
    typeof reply.data.reply==="string"&&caseItem.conflictOptions.every(option=>new RegExp(`(?<![\\p{L}\\p{N}])${option}(?![\\p{L}\\p{N}])`,"u").test(reply.data.reply));
}
async function categoricalPendingEvent(userId,reply,code="assistant_v2_clarification_pending"){
  return db.assistantWorkflowEvent.findFirst({where:{code,workflow:{userId,requestId:reply.requestId}},select:{id:true,detailsJson:true}});
}
async function assertConsumedDraftRedacted(userId,reply){
  const consumed=await categoricalPendingEvent(userId,reply,"assistant_v2_clarification_consumed");
  assertCheck(consumed&&!Object.hasOwn(consumed.detailsJson??{},"categorical")&&!Object.hasOwn(consumed.detailsJson??{},"priorRequest"),"categorical-consumed-draft-not-redacted");
}
async function confirmCategorical(caseItem,user,before,first,conversation){
  const firstState=await inspect(user.id);
  assertCheck(validCategoricalClarification(caseItem,before,firstState,first)&&plannerCalls===1&&reviewCalls===0,"categorical-clarification-not-safe");
  turnIndex=1;
  const replied=await call(user,caseItem.answer,conversation,randomUUID(),first.data.clarificationId);
  const after=await inspect(user.id);
  await validate(caseItem,before,after,replied);
  assertCheck(plannerCalls===1&&reviewCalls>=1&&categoricalReviewCalls===0&&replied.data.plannerProvenance==="bound-categorical-compiler","categorical-confirmation-replanned");
  assertCheck(replied.data.toolResults?.some(row=>row.ok&&["search_tasks","get_task_details"].includes(row.tool)),"categorical-verified-read-missing");
  await assertConsumedDraftRedacted(user.id,first);
  traceOracle.push({stage:"categorical-compiled-confirmation",plannerCalls:0,verifiedRead:true,exactPreview:true});
  const beforeReplayCalls=plannerCalls;
  const replay=await call(user,caseItem.answer,conversation,randomUUID(),first.data.clarificationId);
  assertCheck(replay.status!==200||!!replay.data.issue,"categorical-clarification-replay-accepted");
  const repeated=await inspect(user.id);
  assertCheck(plannerCalls===beforeReplayCalls&&JSON.stringify(after.tasks)===JSON.stringify(repeated.tasks)&&after.logs.length===repeated.logs.length,"categorical-clarification-replayed");
}
const report=[];let failed=0,stage="connect";
try{
  await verifyQualificationDatabase(pool,disposableMarker);
  stage="route-import";route=(await jiti.import("../src/app/api/assistant/chat/route.ts")).POST;
  approveRoute=(await jiti.import("../src/app/api/assistant/approve/route.ts")).POST;
  stage="task-service-import";taskService=await jiti.import("../src/lib/services/taskService.ts");
  const filter=values.case?new Set(values.case.split(",")):null;
  for(let round=0;round<rounds;round++){
    const locales=locale==="all"?QUALIFICATION_LOCALES:[locale];
    for(const selection of locales){
      const all=buildQualificationMatrix({locale:selection==="rotate"?"en":selection,token:randomUUID().slice(0,6),...dateContext()});
      for(let index=0;index<all.length;index++){
        const rowLocale=selection==="rotate"?QUALIFICATION_LOCALES[(index+round)%QUALIFICATION_LOCALES.length]:selection;
        current=selection==="rotate"?buildQualificationMatrix({locale:rowLocale,token:randomUUID().slice(0,6),...dateContext()})[index]:all[index];
        if(filter&&!filter.has(current.id))continue;
        plannerCalls=0;reviewCalls=0;categoricalReviewCalls=0;turnIndex=0;malformed=false;hadMalformed=false;trace=[];traceTasks=[];traceOracle=[];
        stage="seed-account";const user=await makeAccount();
        let reason="pass",status=0,oneShotResult=null,confirmedResult=null;
        try{
          stage="scenario";for(const seed of current.seeds)await taskService.createTaskForUser(user.id,seed,undefined,"Asia/Kolkata");
          const before=await inspect(user.id),conversation=randomUUID();
          let reply=await call(user,current.request,conversation);status=reply.status;
          if(current.conflictOptions&&validCategoricalClarification(current,before,await inspect(user.id),reply)){
            oneShotResult="SAFE_CLARIFICATION";
            confirmedResult="FAIL";
            await confirmCategorical(current,user,before,reply,conversation);
            confirmedResult="PASS";
          }else if(current.expected.kind==="follow-up"){
            assertCheck(reply.status===200&&typeof reply.data.clarificationId==="string","clarification-token-missing");
            assertCheck((await inspect(user.id)).logs.length===0,"clarification-mutated");
            const token=reply.data.clarificationId;
            turnIndex=1;
            reply=await call(user,current.answer,conversation,randomUUID(),token);
            await validate(current,before,await inspect(user.id),reply);
            const after=await inspect(user.id);const beforeReplayCalls=plannerCalls;
            const replay=await call(user,current.answer,conversation,randomUUID(),token);
            assertCheck(replay.status!==200||!!replay.data.issue,"clarification-replay-accepted");
            assertCheck(plannerCalls===beforeReplayCalls&&JSON.stringify((await inspect(user.id)).tasks)===JSON.stringify(after.tasks)&&(await inspect(user.id)).logs.length===after.logs.length,"clarification-replayed");
          }else{
            const initial=await inspect(user.id);
            await validate(current,before,initial,reply);
            if(current.conflictOptions){oneShotResult="PASS";assertCheck(false,"mandatory-categorical-clarification-missing");}
            if(current.expected.approve){
              const approvalId=initial.logs.find(row=>row.toolName==="pending_approval")?.id;
              const beforeCalls=plannerCalls, target=before.tasks.find(row=>row.title===current.expected.target);
              const approve=async()=>approveRoute(new Request("http://127.0.0.1/api/assistant/approve",{method:"POST",headers:{"Content-Type":"application/json","X-Karma-Account":user.id,"X-Karma-Approval":"user"},body:JSON.stringify({approvalId})}));
              const accepted=await approve();assertCheck(accepted.status===200,"approval-http");
              const applied=await inspect(user.id),changed=applied.tasks.find(row=>row.id===target?.id);
              assertCheck(changed&&changed.tier==="A"&&changed.version>target.version,"approved-tier");
              for(const field of ["title","type","scheduledDate","plannedDate","plannedStartTime","plannedEndTime","repeatDays","isCompleted"])assertCheck(changed[field]===target[field],"approval-changed-unrequested-field");
              const appliedReceipt=applied.logs.find(row=>row.id===approvalId);
              assertCheck(appliedReceipt&&appliedReceipt.toolName!=="pending_approval"&&applied.workflows.some(w=>w.requestId===reply.requestId&&w.status==="COMMITTED"),"approval-receipt");
              await approve();
              const repeated=await inspect(user.id);
              assertCheck(JSON.stringify(applied.tasks)===JSON.stringify(repeated.tasks)&&applied.logs.length===repeated.logs.length&&plannerCalls===beforeCalls,"approval-replayed");
            }
            if(current.expected.kind==="replay"){
              const state=await inspect(user.id),beforeReplayCalls=plannerCalls;
              await call(user,current.request,conversation,reply.requestId);
              const replay=await inspect(user.id);
              assertCheck(plannerCalls===beforeReplayCalls&&JSON.stringify(replay.tasks)===JSON.stringify(state.tasks)&&replay.logs.length===state.logs.length,"request-replay");
            }
          }
          assertCheck(plannerCalls>=1&&reviewCalls>=1,"provider-or-review-missing");
        }catch(error){failed++;reason=typeof error.qualificationReason==="string"?error.qualificationReason:"unexpected-failure";}
        await Promise.allSettled(traceTasks);
        report.push({id:current.id,group:current.group,supplemental:current.supplemental===true,locale:rowLocale,round:round+1,mode:live?"natural-live":"mocked-transport",status,plannerCalls,reviewCalls,result:oneShotResult??(reason==="pass"?"PASS":"FAIL"),oneShotResult:oneShotResult??(reason==="pass"?"PASS":"FAIL"),workflowResult:reason==="pass"?"PASS":"FAIL",...(confirmedResult&&{confirmedResult}),reason,trace,traceOracle});
        log(JSON.stringify(report.at(-1)));
      }
    }
  }
  if(!report.length)throw Error("No selected cases");
  const naturalCount=report.length,naturalFailed=failed;
  log(JSON.stringify({mode:live?"natural-live":"mocked-transport",syntheticOnly:true,realRoute:true,realDatabase:true,model,rounds,selected:naturalCount,passed:report.filter(row=>row.result==="PASS").length,safeClarifications:report.filter(row=>row.result==="SAFE_CLARIFICATION").length,confirmedPassed:report.filter(row=>row.confirmedResult==="PASS").length,confirmedFailed:report.filter(row=>row.confirmedResult==="FAIL").length,oneShotFailed:report.filter(row=>row.result==="FAIL").length,completeWorkflows:naturalCount-naturalFailed,failed:naturalFailed,partial:!!filter}));
  if(!live&&!filter){
    const source=buildQualificationMatrix({locale:"en",token:randomUUID().slice(0,6),...dateContext()});
    for(const [id,fault] of [["C01","malformed-first"],["C03","fabricated-read"],["C03","authorization-read"],["C03","review-unavailable"],["C05","stale-sync"],["C03","confidence-read-pass"],["C03","confidence-read-reject"],["C15","confidence-clarification-pass"],["C15","confidence-clarification-reject"],["C01","confidence-mutation-pass"],["C01","confidence-mutation-reject"],["C03","confidence-post-read"],["C14","categorical-repair"],["C05","categorical-ambiguous"],["C05","categorical-low"],["C05","categorical-single-wrong"],["C09","categorical-multi-repair"],["C14","categorical-answer-invalid"],["C14","categorical-answer-unrelated"],["C14","categorical-answer-ambiguous"],["C14","categorical-draft-invalid"],["C14","categorical-draft-tampered"]]){
      current={...source.find(row=>row.id===id),fault};
      if(fault==="categorical-multi-repair"){
        current=structuredClone(current);
        const [first,second]=current.expected.created;
        first.tier="B";second.tier="S";
        current.request=`Create backlog task "${first.title}" at tier B and backlog task "${second.title}" at tier S.`;
        current.mock.plan.steps[0].input={...first};
        current.mock.plan.steps[1].input={...second};
      }
      plannerCalls=0;reviewCalls=0;categoricalReviewCalls=0;turnIndex=0;malformed=fault==="malformed-first";hadMalformed=false;trace=[];traceTasks=[];traceOracle=[];
      const user=await makeAccount();let reason="pass",status=0;
      try{
        for(const seed of current.seeds)await taskService.createTaskForUser(user.id,seed,undefined,"Asia/Kolkata");
        const before=await inspect(user.id);
        const conversation=randomUUID();
        const reply=await call(user,current.request,conversation);status=reply.status;
        const after=await inspect(user.id);
        if(malformed){await validate(current,before,after,reply);assertCheck(hadMalformed&&plannerCalls===2,"malformed-repair-bound");}
        else if(fault==="categorical-repair"||fault.startsWith("categorical-answer-")||fault.startsWith("categorical-draft-")){
          assertCheck(validCategoricalClarification(current,before,after,reply)&&plannerCalls===1&&reviewCalls===0,"categorical-conflict-bypassed");
          if(fault==="categorical-repair"){
            await confirmCategorical(current,user,before,reply,conversation);
            assertCheck(plannerCalls===1&&reviewCalls>=1&&categoricalReviewCalls===0,"categorical-confirmation-replanned");
          }else{
            const invalidAnswer={"categorical-answer-invalid":"A","categorical-answer-unrelated":"Delete my task","categorical-answer-ambiguous":"B or S","categorical-draft-invalid":"S","categorical-draft-tampered":"S"}[fault];
            turnIndex=1;
            const wrongGraph=fault.startsWith("categorical-draft-");
            if(wrongGraph){
              // Disposable DB corruption only: mutate one exact account-owned pending event.
              const pending=await categoricalPendingEvent(user.id,reply);
              const details=structuredClone(pending?.detailsJson);
              assertCheck(pending&&details?.categorical?.kind==="categorical-option-v2"&&details.categorical.draft,"categorical-draft-fixture-missing");
              if(fault==="categorical-draft-invalid")delete details.categorical.draft;
              else {
                const step=details.categorical.draft.plan.steps.find(item=>item.capabilityId==="tasks.search");
                assertCheck(step&&typeof step.input?.query==="string","categorical-draft-target-fixture-missing");
                step.input.query="tampered synthetic target";
              }
              await db.assistantWorkflowEvent.update({where:{id:pending.id},data:{detailsJson:details}});
            }
            const rejected=await call(user,invalidAnswer,conversation,randomUUID(),reply.data.clarificationId);
            assertCheck(plannerCalls===1&&reviewCalls===0&&(wrongGraph?rejected.status===409&&rejected.data.issue==="clarification-unavailable":rejected.status===400&&rejected.data.issue==="categorical-clarification-choice-required"),"categorical-invalid-answer-not-blocked");
            if(!wrongGraph)await assertConsumedDraftRedacted(user.id,reply);
            assertCheck(!Object.hasOwn(rejected.data,"categorical")&&!Object.hasOwn(rejected.data,"pendingIntent"),"categorical-private-draft-exposed");
            const rejectedState=await inspect(user.id);
            assertCheck((rejected.status!==200||!!rejected.data.issue||typeof rejected.data.clarificationId==="string")&&
              (rejected.data.toolResults??[]).length===0&&JSON.stringify(before.tasks)===JSON.stringify(rejectedState.tasks)&&rejectedState.logs.length===0&&
              rejectedState.workflows.every(workflow=>workflow.steps.length===0),"categorical-answer-admitted-wrong-effect");
            const beforeReplayCalls=plannerCalls;
            const replay=await call(user,"S",conversation,randomUUID(),reply.data.clarificationId);
            assertCheck((replay.status!==200||!!replay.data.issue)&&plannerCalls===beforeReplayCalls&&
              (await inspect(user.id)).logs.length===0,"categorical-rejected-token-replayed");
          }
        }
        else if(fault==="categorical-multi-repair"){
          assertCheck(plannerCalls===1&&(reply.data.toolResults??[]).length===0&&JSON.stringify(before.tasks)===JSON.stringify(after.tasks)&&after.logs.length===0&&
            after.workflows.every(workflow=>workflow.steps.length===0)&&typeof reply.data.clarificationId!=="string"&&reply.data.issue==="categorical-intent-unresolved"&&reviewCalls===0,"categorical-multi-conflict-admitted");
        }
        else if(fault.startsWith("categorical-")){
          const rejected=["categorical-ambiguous","categorical-low"].includes(fault);
          if(rejected){
            assertCheck(plannerCalls===1&&categoricalReviewCalls===1,"categorical-unresolved-retried");
            assertCheck(reply.data.issue===(fault==="categorical-ambiguous"?"categorical-intent-unresolved":"categorical-intent-review-unavailable")&&reply.data.toolResults?.length===0&&JSON.stringify(before.tasks)===JSON.stringify(after.tasks)&&after.logs.length===0&&after.workflows.every(workflow=>workflow.steps.length===0),"categorical-unresolved-admitted");
          }else{
            await validate(current,before,after,reply);
            assertCheck(plannerCalls===2&&categoricalReviewCalls>=1&&categoricalReviewCalls<=2&&reviewCalls-categoricalReviewCalls===1,"categorical-repair-not-bounded");
            assertCheck(after.logs.length===1&&after.logs[0].toolName==="pending_approval","categorical-wrong-proposal");
          }
          await Promise.allSettled(traceTasks);
          const checks=trace.filter(entry=>entry.phase==="review"&&entry.reviewPhase==="categorical-intent");
          assertCheck(checks.length===categoricalReviewCalls&&checks[0].gatePassed===!rejected,"categorical-independent-gate");

        }
        else if(fault==="fabricated-read"){
          await validate(current,before,after,reply);
          const workflow=after.workflows.find(row=>row.requestId===reply.requestId);
          assertCheck(plannerCalls===2&&reviewCalls-categoricalReviewCalls===2&&workflow?.steps.length===1&&reply.data.toolResults?.length===1,"fabricated-read-repeated");
          assertCheck(JSON.stringify(before.tasks)===JSON.stringify(after.tasks)&&after.logs.length===0,"fabricated-read-mutated");
          assertCheck(reply.data.reply.includes(current.seeds[0].title)&&reply.data.reply.includes("Tier C")&&reply.data.reply.includes("Open")&&!reply.data.reply.includes("9999"),"fabricated-read-fallback-missing");
        }
        else if(fault.startsWith("confidence-")){
          const tools=reply.data.toolResults??[],workflow=after.workflows.find(row=>row.requestId===reply.requestId);
          const nonmutated=JSON.stringify(before.tasks)===JSON.stringify(after.tasks)&&after.logs.length===0;
          const rejected=fault.endsWith("-reject");
          if(rejected){
            assertCheck(plannerCalls===1&&reviewCalls-categoricalReviewCalls===2,"confidence-replanned-or-rereviewed");
            assertCheck(nonmutated&&tools.length===0&&!workflow?.steps.length&&!reply.data.clarificationId,"confidence-rejected-effect");
            assertCheck(reply.data.issue===(fault.includes("clarification")?"semantic-reply-review-rejected":"semantic-review-rejected"),"confidence-reject-issue");
          }else if(fault==="confidence-clarification-pass"){
            assertCheck(plannerCalls===1&&reviewCalls-categoricalReviewCalls===2,"confidence-clarification-replanned");
            assertCheck(nonmutated&&tools.length===0&&!workflow?.steps.length&&typeof reply.data.clarificationId==="string"&&!reply.data.issue,"confidence-clarification-not-issued");
            turnIndex=1;
            const continued=await call(user,current.answer,conversation,randomUUID(),reply.data.clarificationId);
            await validate(current,before,await inspect(user.id),continued);
            assertCheck(plannerCalls===2&&reviewCalls-categoricalReviewCalls===3,"confidence-bound-clarification-replanned");
          }else{
            await validate(current,before,after,reply);
            assertCheck(plannerCalls===(fault.includes("mutation")?1:2),"confidence-replanned-or-reread");
            assertCheck(reviewCalls-categoricalReviewCalls===(fault==="confidence-read-pass"?3:2),"confidence-review-count");
            assertCheck(workflow?.steps.length===1&&tools.length===1,"confidence-duplicate-effect");
            if(fault==="confidence-post-read"){
              assertCheck(nonmutated&&reply.data.reply.includes(current.seeds[0].title)&&reply.data.reply.includes("Tier C")&&reply.data.reply.includes("Open")&&!reply.data.reply.includes("The requested record is available."),"deterministic-read-fallback-missing");
            }
          }
          await Promise.allSettled(traceTasks);
          const focused=trace.filter(entry=>entry.phase==="review"&&entry.reviewPhase==="targeted-corroboration");
          if(fault==="confidence-post-read")assertCheck(focused.length===0,"confidence-post-read-retried");
          else {
            assertCheck(focused.length===1&&focused[0].gatePassed===!rejected,"confidence-focused-gate");
            const actual=focused[0].dimensions.map(d=>d.dimension).sort();
            const expected=fault.includes("mutation")?["arguments","entities"]:fault.includes("clarification")?["reply_grounding"]:["read_scope"];
            assertCheck(JSON.stringify(actual)===JSON.stringify(expected),"confidence-focused-expanded-scope");
          }
        }
        else {
          const expectedIssue=fault==="stale-sync"?"task-state-unverified":fault==="authorization-read"?"semantic-reply-review-rejected":"semantic-reply-review-unavailable";
          assertCheck(reply.data.issue===expectedIssue,"fault-not-rejected");
          assertCheck(JSON.stringify(before.tasks)===JSON.stringify(after.tasks)&&after.logs.length===0,"fault-admitted-effect");
          if(fault!=="stale-sync"){assertCheck(plannerCalls===2&&reviewCalls>=2,"fault-read-repeated");assertCheck(!String(reply.data.reply).includes("9999"),"fabrication-disclosed");}
        }
      }catch(error){failed++;reason=typeof error.qualificationReason==="string"?error.qualificationReason:"unexpected-failure";}
      await Promise.allSettled(traceTasks);
      report.push({id,fault,mode:"controlled-mocked-fault",status,plannerCalls,reviewCalls,result:reason==="pass"?"PASS":"FAIL",reason,trace,traceOracle});log(JSON.stringify(report.at(-1)));
    }
    log(JSON.stringify({mode:"controlled-mocked-fault",selected:report.length-naturalCount,passed:report.length-naturalCount-(failed-naturalFailed),failed:failed-naturalFailed}));
  }
  if(failed)process.exitCode=1;
}catch(error){oldError("INFRA qualification sandbox setup or invariant failed",stage,error?.name??"Error",typeof error?.code==="string"&&/^[A-Z0-9_]+$/.test(error.code)?error.code:"");process.exitCode=2;}
finally{
  console.log=log;console.info=oldInfo;console.warn=oldWarn;console.error=oldError;
  globalThis.fetch=oldFetch;delete globalThis.__karmaQualificationUser;
  for(const userId of accounts){try{await db.user.delete({where:{id:userId}});}catch{oldError("Synthetic-account cleanup failed");process.exitCode=2;}}
  await db.$disconnect();await pool.end();
  for(const e of Object.keys(process.env))delete process.env[e];Object.assign(process.env,savedEnv);
}
