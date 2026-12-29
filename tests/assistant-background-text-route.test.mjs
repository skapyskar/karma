import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Exercise the actual route with synthetic authentication, database and provider.
// No real server, provider, credentials or persistent data.
const state = globalThis.__backgroundTextRouteFixture = {};
const modules = {
  "next/server": `export const NextRequest = Request; export const NextResponse = {json: (body, init) => Response.json(body, init)};`,
  "@/lib/api": `export const requireUser = async () => globalThis.__backgroundTextRouteFixture.auth;`,
  "@/lib/activeDeviceRequest": `export const activeDeviceLostResponse = () => null; export const withActiveDeviceWrite = () => {throw Error("GET must not write")};`,
  "@/lib/db": `export const prisma = {
    assistantSettings: {findUnique: async () => globalThis.__backgroundTextRouteFixture.settings},
    assistantMemory: {findMany: async () => {throw new Error('memory access forbidden in background text')}},
    assistantConnection: {findUnique: async () => null},
    assistantWorkflow: {findFirst: async () => ({status: globalThis.__backgroundTextRouteFixture.status}), findUnique: async ({where}) => {const f=globalThis.__backgroundTextRouteFixture; f.lookup=where; return where.userId_requestId.userId === "account-a" && where.userId_requestId.requestId === "test-request-12345" ? {id:"workflow-id",status:f.status,outcomeJson:f.outcome,createdAt:new Date(),updatedAt:new Date()} : null;}},
  };`,
  "@/lib/rate-limit": `export const checkRateLimit = () => ({allowed: true});`,
  "@/lib/assistant/openRouterConnection": `export const openRouterCredentials = () => {throw new Error('no connection fixture')};`,
  "@/lib/assistant/provider": `export const runBackgroundTextTurn = async (message, _personal, _signal, history, completionPlan) => { const f=globalThis.__backgroundTextRouteFixture; f.textCalls.push(message); f.history = history; f.completionPlan = completionPlan; return f.response ?? {reply:'Text answer',toolResults:[]}; };
    export const runAssistantTurn = async (...args) => {const f=globalThis.__backgroundTextRouteFixture;f.actionCalls++;f.actionOptions=args[11];return {reply:'Interactive answer',toolResults:[]};};`,
  "@/lib/assistant/timetable": `export const MAX_TIMETABLE_PERIODS=60; export const timetableTasks=()=>{throw Error("GET must not inspect timetables")};`,
  "@/lib/assistant/workflow": `export const beginAssistantWorkflow = async (input) => {const f=globalThis.__backgroundTextRouteFixture; f.begun.push(input); return {created:!f.duplicate,conflict:false,workflow:{id:'workflow-id',status:f.duplicate?'COMPLETED':'VALIDATING'}};};
    export const transitionAssistantWorkflow = async (_user,_id,status,_code,details) => {const f=globalThis.__backgroundTextRouteFixture;f.status=status;f.outcome=details;return true;}; export const getSavedAssistantWorkflowPlan = () => {throw Error("GET must not inspect plans");};
    export const classifyAssistantWorkflowOutcome = () => ({state:'COMPLETED',summary:{issue:null,successfulTools:[],failedTools:[],approvalIds:[]}});`,
};
registerHooks({resolve(specifier, context, nextResolve) {
  if (Object.hasOwn(modules,specifier)) return {url:`data:text/javascript,${encodeURIComponent(modules[specifier])}`,shortCircuit:true};
  if (specifier.startsWith("@/")) return nextResolve(new URL(`../src/${specifier.slice(2)}.ts`,import.meta.url).href,context);
  if (specifier.startsWith(".") && !specifier.endsWith(".ts") && context.parentURL?.startsWith("file:") &&
    existsSync(fileURLToPath(new URL(`${specifier}.ts`, context.parentURL)))) return nextResolve(`${specifier}.ts`, context);
  return nextResolve(specifier,context);
}});
const {POST: background} = await import("../src/app/api/assistant/background-text/route.ts");
const {GET: workflow} = await import("../src/app/api/assistant/workflow/route.ts");
const {POST: interactive} = await import("../src/app/api/assistant/chat/route.ts");
function reset(){Object.assign(state,{auth:{user:{id:"account-a"}},settings:{onlineEnabled:true,memoryEnabled:true,availabilityProfile:{invalid:true}},textCalls:[],actionCalls:0,begun:[],status:"VALIDATING",duplicate:false,response:undefined,outcome:undefined,lookup:undefined});}
function request(fields={}, account="account-a"){
  return new Request("https://example.invalid/api/assistant/background-text",{method:"POST",headers:{"Content-Type":"application/json","X-Karma-Account":account},body:JSON.stringify({message:"Explain Redis",requestId:"test-request-12345",startBefore:Date.now()+20_000,...fields})});
}
test("dedicated text route invokes only the text provider, with its own workflow fingerprint scene",async()=>{
  reset(); const r=await background(request());assert.equal(r.status,200);const body=await r.json();
  assert.equal(body.mode,"background-text-v1");assert.equal(body.requestId,"test-request-12345");assert.equal(body.workflowStatus,"COMPLETED");assert.deepEqual(body.toolResults,[]);
  assert.deepEqual(state.textCalls,["Explain Redis"]);assert.equal(state.actionCalls,0);assert.deepEqual(state.begun[0].scene,{screen:"background-text-v1",timeZone:"UTC"});
  assert.equal(r.headers.get("Cache-Control"),"private, no-store");
});
test("account mismatch and disabled online AI block provider and workflow admission",async()=>{
  reset();assert.equal((await background(request({},"other"))).status,403);
  state.settings.onlineEnabled=false;assert.equal((await background(request())).status,403);assert.deepEqual(state.begun,[]);assert.deepEqual(state.textCalls,[]);
});
test("text route rejects automatic app context, attachments and absent/expired deadlines",async()=>{
  reset(); for(const fields of [{history:[{role:"user",content:"my tasks"}]},{scene:{}},{attachment:{name:"a.txt",text:"test"}},{startBefore:undefined},{message:"x".repeat(4001)}]){
    assert.equal((await background(request(fields))).status,400);
  }
  assert.equal((await background(request({startBefore:Date.now()-1}))).status,408);assert.deepEqual(state.begun,[]);assert.deepEqual(state.textCalls,[]);
});
test("existing request IDs do not invoke provider again",async()=>{
  reset();state.duplicate=true;const r=await background(request());assert.equal(r.status,409);assert.equal((await r.json()).issue,"workflow-exists");assert.deepEqual(state.textCalls,[]);
});
test("original interactive route still selects its action provider, not text mode from body",async()=>{
  reset();state.settings={onlineEnabled:true,memoryEnabled:false};const r=await interactive(request({mode:"background-text-v1"}));assert.equal(r.status,200);assert.equal((await r.json()).mode,undefined);assert.equal(state.actionCalls,1);assert.deepEqual(state.actionOptions,{semanticDiscovery:true,v2ClientCompatible:false,pendingIntents:[],pendingProposals:[]});assert.deepEqual(state.textCalls,[]);
});

test("only one explicit previous text exchange is admitted, and is fingerprinted",async()=>{
  reset();const history=[{role:"user",content:"Explain Redis"},{role:"assistant",content:"A cache.\n\n(No Karma actions were performed.)"}];
  const r=await background(request({message:"How does it expire?",history}));assert.equal(r.status,200);assert.deepEqual(state.history,history);assert.deepEqual(state.begun[0].history,history);assert.equal(state.actionCalls,0);
  reset();assert.equal((await background(request({history:[...history,...history]}))).status,400);assert.deepEqual(state.textCalls,[]);
});

test("completion proposals have a distinct workflow fingerprint and never enter the action provider",async()=>{
  reset(); const fields={message:"I finished my Reading habit",backgroundPurpose:"completion-plan-v1"};
  const r=await background(request(fields));assert.equal(r.status,200);assert.equal((await r.json()).mode,"completion-plan-v1");
  assert.equal(state.completionPlan,true);assert.equal(state.actionCalls,0);assert.equal(state.begun[0].scene.screen,"completion-plan-v1");
  reset();assert.equal((await interactive(request(fields))).status,400);assert.equal(state.actionCalls,0);assert.deepEqual(state.textCalls,[]);
  reset();assert.equal((await background(request({...fields,backgroundPurpose:"action-tools"}))).status,400);assert.deepEqual(state.begun,[]);
  reset();assert.equal((await background(request({...fields,history:[{role:"user",content:"previous"}]}))).status,400);assert.deepEqual(state.begun,[]);
});

test("action planning has a new workflow fingerprint and cannot invoke the interactive provider", async()=>{
  reset(); const fields={message:"Could you change the name of DSA to Algorithms?",backgroundPurpose:"action-plan-v1"};
  const r=await background(request(fields)); assert.equal(r.status,200); const body=await r.json();
  assert.equal(body.mode,"action-plan-v1"); assert.equal(state.completionPlan,"action-plan-v1"); assert.equal(state.actionCalls,0); assert.deepEqual(state.begun[0].scene,{screen:"action-plan-v1",timeZone:"UTC"});
  reset();assert.equal((await interactive(request(fields))).status,400); assert.equal(state.actionCalls,0); assert.deepEqual(state.begun,[]);
  for(const extra of [{history:[{role:"user",content:"Explain Redis"},{role:"assistant",content:"A cache.\n\n(No Karma actions were performed.)"}]},{message:"Delete DSA"},{message:"Change the name of DSA to Algorithms and delete Maths"},{scene:{}},{attachment:{name:"x.txt",text:"test"}}]) {
    reset(); assert.equal((await background(request({...fields,...extra}))).status,400); assert.deepEqual(state.begun,[]); assert.deepEqual(state.textCalls,[]);
  }
});


test("compound task planning stays tool-free and rejects unsupported clauses before provider admission", async()=>{
  reset(); const fields={message:"Could you change the name of DSA to Algorithms and raise its priority to high?",backgroundPurpose:"action-plan-v1"};
  const r=await background(request(fields)); assert.equal(r.status,200); assert.equal(state.completionPlan,"action-plan-v1"); assert.equal(state.actionCalls,0);assert.deepEqual(state.textCalls,[fields.message]);
  reset();assert.equal((await interactive(request(fields))).status,400);assert.equal(state.actionCalls,0);assert.deepEqual(state.begun,[]);
  for(const message of ["Change the name of DSA to Algorithms and delete Maths", "Change the name of DSA to Algorithms and find a study slot", "Change the name of DSA to Algorithms and raise its priority to high if free", "Rename DSA to A and undo completion of DSA"]){
    reset();assert.equal((await background(request({...fields,message}))).status,400,message);assert.deepEqual(state.textCalls,[]);assert.deepEqual(state.begun,[]);
  }
});

const answer = "Redis is a cache.\n\n(No Karma actions were performed.)";
const lookup = (account="account-a", requestId="test-request-12345", view="background-answer") => {
  const url = new URL(`https://example.invalid/api/assistant/workflow?view=${view}&requestId=${requestId}`);
  return workflow({nextUrl:url,headers:new Headers({"X-Karma-Account":account})});
};
test("opt-in text answer survives lost HTTP reply, recovers read-only, and does not leak into delivery projection",async()=>{
  reset();state.response={reply:answer,toolResults:[]};
  const post=await background(request({recoverAnswer:true}));assert.equal(post.status,200);
  assert.equal(state.begun[0].scene.screen,"background-text-recovery-v1");
  assert.equal(state.outcome.backgroundAnswerV1.reply,answer);
  assert.deepEqual(Object.keys(state.outcome.backgroundAnswerV1).sort(),["mode","reply","requestId","savedAt"]);
  const r=await lookup();assert.equal(r.status,200);assert.equal(r.headers.get("Cache-Control"),"private, no-store");
  assert.deepEqual(await r.json(),{mode:"background-text-v1",requestId:"test-request-12345",reply:answer,workflowId:"workflow-id",status:"COMPLETED"});
  assert.deepEqual(state.lookup,{userId_requestId:{userId:"account-a",requestId:"test-request-12345"}});
  assert.deepEqual(await (await lookup("account-a","test-request-12345","delivery")).json(),{workflowId:"workflow-id",status:"COMPLETED",issue:null});
  assert.equal((await lookup("account-b")).status,403);state.auth={user:{id:"account-b"}};assert.equal((await lookup("account-b")).status,404);
  assert.equal(state.textCalls.length,1);assert.equal(state.actionCalls,0);
});
test("non-opt-in, action-plan, incomplete, malformed, expired or mismatched evidence is not recoverable",async()=>{
  reset();state.response={reply:answer,toolResults:[]};assert.equal((await background(request())).status,200);assert.equal((await lookup()).status,404);
  reset();assert.equal((await interactive(request({recoverAnswer:true}))).status,400);
  assert.equal((await background(request({recoverAnswer:true,message:"I finished my Reading habit",backgroundPurpose:"completion-plan-v1"}))).status,400);
  assert.equal((await background(request({recoverAnswer:true,message:"Could you change the name of DSA to Algorithms?",backgroundPurpose:"action-plan-v1"}))).status,400);
  assert.equal((await background(request({recoverAnswer:"true"}))).status,400);assert.deepEqual(state.textCalls,[]);
  for(const response of [{reply:answer,toolResults:[{}]},{reply:answer,toolResults:[],issue:"incomplete-answer"},{reply:"truncated",toolResults:[]},{reply:"x".repeat(5001)+answer,toolResults:[]}]){
    reset();state.response=response;await background(request({recoverAnswer:true}));assert.equal((await lookup()).status,404);
  }
  reset();state.response={reply:answer,toolResults:[]};await background(request({recoverAnswer:true}));const original=structuredClone(state.outcome);
  for(const changed of [{savedAt:Date.now()-86_400_001},{savedAt:Date.now()+10000},{requestId:"another-request"},{mode:"action-plan-v1"},{reply:"partial"},{extra:"unexpected"}]){
    state.outcome=structuredClone(original);Object.assign(state.outcome.backgroundAnswerV1,changed);assert.equal((await lookup()).status,404);
  }
  state.outcome=original;state.status="EXECUTING";assert.equal((await lookup()).status,404);
});

const {backgroundAnswerEventDetails, makeBackgroundAnswer, readBackgroundAnswer} = await import("../src/lib/assistant/backgroundAnswerRecovery.ts");
test("answer metadata is excluded from workflow diagnostic events and the recovery window is exact",()=>{
  const now=1_800_000_000_000, requestId="test-request-12345", receipt=makeBackgroundAnswer(requestId,{reply:answer,toolResults:[]},now);
  const details={issue:null,backgroundAnswerV1:receipt,successfulTools:[]};
  assert.deepEqual(backgroundAnswerEventDetails(details),{issue:null,successfulTools:[]});assert.equal(details.backgroundAnswerV1.reply,answer);
  assert.equal(readBackgroundAnswer(details,"COMPLETED",requestId,now+86_400_000).reply,answer);
  assert.equal(readBackgroundAnswer(details,"COMPLETED",requestId,now+86_400_001),null);
  assert.equal(readBackgroundAnswer({...details,issue:"provider-timeout"},"COMPLETED",requestId,now),null);
});
