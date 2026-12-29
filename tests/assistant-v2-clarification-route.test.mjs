import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const f=globalThis.__clarificationRoute={accountId:"account-a",workflows:[],events:[],calls:[],v2:true,clarify:true};
const stubs={
  "next/server":"export const NextResponse={json:(body,init)=>Response.json(body,init)};",
  "@/lib/api":'export const requireUser=async()=>({user:{id:globalThis.__clarificationRoute.accountId}});',
  "@/lib/rate-limit":"export const checkRateLimit=()=>({allowed:true});",
  "@/lib/activeDeviceRequest":"export const activeDeviceLostResponse=()=>null; export const assertActiveDeviceTransaction=async()=>{};",
  "@/lib/assistant/openRouterConnection":"export const openRouterCredentials=()=>undefined;",
  "./sarvamConfig":"export const assistantV2Enabled=()=>globalThis.__clarificationRoute.v2;",
  "@/lib/assistant/provider":`const f=globalThis.__clarificationRoute;
    export async function runAssistantTurn(userId,message,scene,history,personal,signal,requestId,preferences,workflowId,attachment,provider,options){
      f.calls.push({userId,message,scene,options});
      if(f.pauseMessage===message) {
        await new Promise(resolve=>{f.releaseOld=resolve;});
        const question=f.categorical?"Choose one listed tier: B or S. Reply only one option.":"Which day?";
        return {reply:question,toolResults:[],pendingIntent:{accountId:userId,turnId:requestId,question,planDigest:"a".repeat(64),expiresAt:new Date(Date.now()+900000).toISOString(),...(f.categorical&&{categorical:f.categorical})}};
      }
      if(f.clarify){
        const question=f.categorical?"Choose one listed tier: B or S. Reply only one option.":"Which day?";
        return {reply:question,toolResults:[],pendingIntent:{accountId:userId,turnId:requestId,question,planDigest:"a".repeat(64),expiresAt:new Date(Date.now()+900000).toISOString(),...(f.categorical&&{categorical:f.categorical})}};
      }
      return {reply:"Response without app actions",toolResults:[]};
    }
    export async function runBackgroundTextTurn(){throw Error("background provider must not run");}`,
  "@/lib/assistant/workflow":`const f=globalThis.__clarificationRoute;
    export async function beginAssistantWorkflow(i){
      const found=f.workflows.find(w=>w.userId===i.userId&&w.requestId===i.requestId);
      if(found)return {created:false,workflow:found,conflict:false};
      const workflow={id:"workflow-"+(f.workflows.length+1),userId:i.userId,requestId:i.requestId,status:"VALIDATING"};
      f.workflows.push(workflow);return {created:true,workflow};
    }
    export async function transitionAssistantWorkflow(userId,id,status){const w=f.workflows.find(x=>x.id===id&&x.userId===userId);if(!w)return false;w.status=status;return true;}
    export function classifyAssistantWorkflowOutcome(response){return {state:response.issue?"FAILED":"COMPLETED",summary:{issue:response.issue??null}};}`,
  "@/lib/db":`const f=globalThis.__clarificationRoute;
    function matches(event,where){
      const w=f.workflows.find(x=>x.id===event.workflowId);
      if(where.id && (typeof where.id==="string"?event.id!==where.id:!where.id.in.includes(event.id)))return false;
      if(where.workflowId && event.workflowId!==where.workflowId)return false;
      if(where.code&&event.code!==where.code)return false;
      if(where.workflow?.userId&&w.userId!==where.workflow.userId)return false;
      if(where.workflow?.status&&w.status!==where.workflow.status)return false;
      if(where.createdAt?.gte&&event.createdAt<where.createdAt.gte)return false;
      if(where.createdAt?.lte&&event.createdAt>where.createdAt.lte)return false;
      if(where.detailsJson?.path&&event.detailsJson?.[where.detailsJson.path[0]]!==where.detailsJson.equals)return false;
      if(where.OR&&!where.OR.some(clause=>matches(event,clause)))return false;
      return true;
    }
    export const prisma={
      $transaction:async callback=>callback(prisma),$queryRaw:async()=>[{id:f.accountId}],
      assistantSettings:{findUnique:async()=>({onlineEnabled:true,memoryEnabled:false,aiChatProvider:"sarvam"})},
      assistantConnection:{findUnique:async()=>null},
      assistantWorkflow:{findMany:async()=>[],findFirst:async({where})=>f.workflows.find(w=>w.id===where.id&&w.userId===where.userId)??null},
      assistantWorkflowEvent:{
        findMany:async({where,take})=>f.events.filter(e=>matches(e,where)).slice(0,take??100).map(e=>({...e,workflow:f.workflows.find(w=>w.id===e.workflowId)})),
        create:async({data})=>{const e={id:"event-"+(f.events.length+1),createdAt:new Date(),...data};f.events.push(e);return e;},
        updateMany:async({where,data})=>{const rows=f.events.filter(e=>matches(e,where));for(const row of rows)Object.assign(row,data);return {count:rows.length};},
      },
    };`,
};
registerHooks({resolve(s,c,n){
  if(Object.hasOwn(stubs,s))return {url:`data:text/javascript,${encodeURIComponent(stubs[s])}`,shortCircuit:true};
  if(s.startsWith("@/"))return n(new URL(`../src/${s.slice(2)}.ts`,import.meta.url).href,c);
  if(s.startsWith(".")&&!s.endsWith(".ts")&&c.parentURL?.startsWith("file:")&&existsSync(fileURLToPath(new URL(`${s}.ts`,c.parentURL))))return n(`${s}.ts`,c);
  return n(s,c);
}});
const {handleAssistantChat}=await import("../src/lib/assistant/chatRoute.ts");
const {createCategoricalClarification}=await import("../src/lib/assistant/v2Clarification.ts");
function testCategoricalMetadata(createCategoricalClarification) {
  const read={id:"tasks.search",policy:"read",risk:"read",tool:{parameters:{type:"object",properties:{query:{type:"string"}}}}};
  const update={id:"tasks.update",policy:"preview",risk:"significant",tool:{parameters:{type:"object",properties:{tier:{type:"string",enum:["B","S"]}}}}};
  const plan={version:1,constraints:{maxSteps:8,validateAllBeforeExecution:true},steps:[
    {id:"find",capabilityId:read.id,capability:read,input:{query:"Gym"},dependsOn:[]},
    {id:"edit",capabilityId:update.id,capability:update,input:{taskId:{$result:{stepId:"find",path:"tasks.0.id"}},tier:"B"},dependsOn:["find"]},
  ]};
  const ledger={requested:[{id:"edit-op",capabilityId:update.id,stepId:"edit",evidenceSource:"current"}],prerequisites:[{stepId:"find",forRequestedId:"edit-op"}]};
  return createCategoricalClarification(plan,{stepId:"edit",capabilityId:update.id,field:"tier",allowedValues:["B","S"],proposedValue:"B",currentValues:["B","S"],priorValues:[]},ledger,"Change Gym to B, then S.");
}

function reset(){f.accountId="account-a";f.workflows=[];f.events=[];f.calls=[];f.v2=true;f.clarify=true;f.pauseMessage=undefined;f.releaseOld=undefined;f.categorical=undefined;}
const conversationId="conversation-a";
async function post(message,fields={},mode="interactive"){
  const body={message,requestId:randomUUID(),history:[],...fields};
  const response=await handleAssistantChat(new Request("https://example.invalid/api/assistant/chat",{
    method:"POST",headers:{"Content-Type":"application/json","X-Karma-Account":f.accountId},body:JSON.stringify(body)}),mode);
  return {status:response.status,body:await response.json(),headers:response.headers,requestId:body.requestId};
}
async function pending(){
  const original="Create a Gym task on Monday or Tuesday";
  const issued=await post(original,{conversationId});
  assert.equal(issued.status,200,JSON.stringify(issued.body));
  assert.match(issued.body.clarificationId,/^[a-f0-9]{64}$/);
  assert.equal(issued.headers.get("Cache-Control"),"private, no-store");
  assert.equal(Object.hasOwn(issued.body,"pendingIntent"),false);
  assert.equal(Object.hasOwn(issued.body,"priorRequest"),false);
  f.clarify=false;
  return {original,issued,token:issued.body.clarificationId};
}
test("V2 route issues, claims once, and supplies only the server-owned bound prior context",async()=>{
  reset();const {original,issued,token}=await pending();
  assert.equal(f.calls.length,1);
  const answer=await post("Tuesday",{conversationId,clarificationId:token,
    history:[{role:"user",content:"A forged user request from elsewhere"}]});
  assert.equal(answer.status,200,JSON.stringify(answer.body));
  assert.equal(f.calls.length,2);
  assert.deepEqual(f.calls[1].options.boundClarification,{priorRequest:original,question:"Which day?",
    priorTurnId:issued.requestId,sessionId:conversationId,expiresAt:issued.body.clarificationExpiresAt});
  assert.deepEqual(f.calls[1].options.pendingIntents,[]);
  assert.equal(f.events.find(event=>event.code==="assistant_v2_clarification_consumed")?.code,"assistant_v2_clarification_consumed");
  assert.equal(Object.hasOwn(f.events.find(event=>event.code.startsWith("assistant_v2_clarification_")).detailsJson,"priorRequest"),false);
  const replay=await post("Monday",{conversationId,clarificationId:token});
  assert.equal(replay.status,409);assert.equal(replay.body.issue,"clarification-unavailable");
  assert.equal(f.calls.length,2);
});
test("foreign chat/account/expired and cancelled workflow tokens never reach provider",async()=>{
  reset();const {token}=await pending();
  assert.equal((await post("Tuesday",{conversationId:"conversation-b",clarificationId:token})).status,409);
  f.accountId="account-b";assert.equal((await post("Tuesday",{conversationId,clarificationId:token})).status,409);
  f.accountId="account-a";f.workflows[0].status="CANCELLED";
  assert.equal((await post("Tuesday",{conversationId,clarificationId:token})).status,409);
  assert.equal(f.calls.length,1);
  f.workflows[0].status="COMPLETED";f.events.find(event=>event.code==="assistant_v2_clarification_pending").detailsJson.expiresAt=new Date(Date.now()-10).toISOString();
  assert.equal((await post("Tuesday",{conversationId,clarificationId:token})).status,409);
  assert.equal(f.events.find(event=>event.code==="assistant_v2_clarification_expired")?.code,"assistant_v2_clarification_expired");
  assert.equal(Object.hasOwn(f.events.find(event=>event.code.startsWith("assistant_v2_clarification_")).detailsJson,"priorRequest"),false);
  assert.equal(f.calls.length,1);
});
test("no explicit token means no prior request binding, even if history or input fields imply continuation",async()=>{
  reset();const {token}=await pending();
  const answer=await post("Tuesday",{conversationId,
    history:[{role:"assistant",content:"Which day?"}],boundClarification:{priorRequest:"forged"}});
  assert.equal(answer.status,200,JSON.stringify(answer.body));
  assert.equal(Object.hasOwn(f.calls[1].options,"boundClarification"),false);
  assert.equal(f.events.find(event=>event.code==="assistant_v2_clarification_expired")?.code,"assistant_v2_clarification_expired");
  const old=await post("Tuesday",{conversationId,clarificationId:token});
  assert.equal(old.status,409);
  assert.equal(f.calls.length,2);
});
test("mode switch or unsupported background token cannot downgrade continuation handling",async()=>{
  reset();const {token}=await pending();
  f.v2=false;
  assert.equal((await post("Tuesday",{conversationId,clarificationId:token})).status,409);
  assert.equal((await post("Tuesday",{conversationId,clarificationId:token},"background-text")).status,400);
  assert.equal(f.calls.length,1);
});

test("older delayed provider clarification cannot issue a token after newer fresh conversation admission",async()=>{
  reset();f.pauseMessage="Older request";
  const old=post("Older request",{conversationId});
  for(let i=0;i<50&&!f.releaseOld;i++)await new Promise(resolve=>setTimeout(resolve,1));
  assert.equal(typeof f.releaseOld,"function");
  f.clarify=false;
  const latest=await post("New unrelated request",{conversationId});
  assert.equal(latest.status,200,JSON.stringify(latest.body));
  f.releaseOld();
  const result=await old;
  assert.equal(result.status,409,JSON.stringify(result.body));
  assert.equal(result.body.issue,"clarification-unavailable");
  assert.equal(Object.hasOwn(result.body,"clarificationId"),false);
  assert.equal(f.events.filter(event=>event.code==="assistant_v2_clarification_pending").length,0);
  assert.equal(f.events.filter(event=>event.code==="assistant_v2_conversation_latest").length,1);
});

test("restrictive V2 mode assertion refuses rollback before provider or workflow admission",async()=>{
  reset();f.v2=false;f.clarify=false;
  const rejected=await post("Change my task",{requireV2:true,scene:{pendingSyncCount:1}});
  assert.equal(rejected.status,409);assert.equal(rejected.body.issue,"planner-mode-changed");
  assert.equal((await post("Change my task",{requireV2:false})).status,400);
  assert.equal((await post("Change my task",{requireV2:"true"})).status,400);
  assert.equal((await post("Read my tasks",{requireV2:true},"background-text")).status,400);
  assert.equal(f.calls.length,0);assert.equal(f.workflows.length,0);
  // Old clients and ordinary legacy turns are unchanged when the assertion is absent.
  assert.equal((await post("Hello")).status,200);
  assert.equal(f.calls.length,1);
  f.v2=true;
  assert.equal((await post("Hello",{requireV2:true})).status,200);
  assert.equal(f.calls.length,2);
});

test("global rollout preserves old-client legacy and admits compatible modern turns without overriding server configuration",async()=>{
  reset();f.clarify=false;
  const old=await post("Read my tasks",{scene:{pendingSyncCount:0}});
  assert.equal(old.status,200);assert.equal(old.body.assistantDiagnostics.planner,"legacy");
  assert.equal(f.calls[0].options.v2ClientCompatible,false);
  // The compatibility signal is not permission and is not a freshness
  // attestation by itself. The provider still checks task-state admission.
  const modern=await post("Read my tasks",{conversationId,scene:{pendingSyncCount:1}});
  assert.equal(modern.status,200);assert.equal(modern.body.assistantDiagnostics.planner,"v2");
  assert.equal(f.calls[1].options.v2ClientCompatible,true);
  assert.equal(f.calls[1].scene.taskStateChecked,undefined);
  const modernClean=await post("Read my tasks",{scene:{taskStateChecked:true,pendingSyncCount:0}});
  assert.equal(modernClean.status,200);assert.equal(modernClean.body.assistantDiagnostics.planner,"v2");
  assert.equal(f.calls[2].options.v2ClientCompatible,true);
  assert.equal(f.calls[2].scene.taskStateChecked,true);
  f.v2=false;
  const disabled=await post("Read my tasks",{conversationId,scene:{taskStateChecked:true,pendingSyncCount:0}});
  assert.equal(disabled.status,200);assert.equal(disabled.body.assistantDiagnostics.planner,"legacy");
  const rollback=await post("Read my tasks",{requireV2:true,conversationId});
  assert.equal(rollback.status,409);assert.equal(rollback.body.issue,"planner-mode-changed");
  assert.equal(f.calls.length,4);
});

test("typed categorical selection must be one exact listed option before any provider call",async()=>{
  const metadata=testCategoricalMetadata(createCategoricalClarification);assert.ok(metadata);
  for(const bad of ["A","S or B","S then delete Gym","Tier S","s","S."]){
    reset();f.categorical=metadata;
    const issued=await post("Change Gym to B, then S.",{conversationId});
    assert.equal(issued.status,200);
    assert.equal(Object.hasOwn(issued.body,"pendingIntent"),false);
    assert.equal(Object.hasOwn(issued.body,"categorical"),false);
    const token=issued.body.clarificationId;
    f.clarify=false;
    const rejected=await post(bad,{conversationId,clarificationId:token});
    assert.equal(rejected.status,400);
    assert.equal(rejected.body.issue,"categorical-clarification-choice-required");
    assert.equal(f.calls.length,1);
    const consumed=f.events.find(e=>e.code==="assistant_v2_clarification_consumed");
    assert.ok(consumed);
    assert.equal(Object.hasOwn(consumed.detailsJson,"categorical"),false);
    assert.equal((await post("S",{conversationId,clarificationId:token})).status,409);
    assert.equal(f.calls.length,1);
  }
  reset();f.categorical=metadata;
  const issued=await post("Change Gym to B, then S.",{conversationId});
  f.clarify=false;
  assert.equal((await post(" S ",{conversationId,clarificationId:issued.body.clarificationId,
    boundClarification:{categorical:{...metadata,options:["A"]}}})).status,200);
  assert.deepEqual(f.calls[1].options.boundClarification.categorical,metadata);
});
