import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createHash, randomUUID } from "node:crypto";
registerHooks({resolve(specifier, context, nextResolve) {
  if (specifier.startsWith(".") && !specifier.endsWith(".ts") && context.parentURL &&
    existsSync(fileURLToPath(new URL(`${specifier}.ts`, context.parentURL)))) return nextResolve(`${specifier}.ts`, context);
  return nextResolve(specifier, context);
}});
const {requestBackgroundText} = await import("../src/lib/assistant/backgroundTextProvider.ts");
const {saveWorkerText} = await import("../src/lib/assistant/workerTextSave.ts");
const config = {provider:"openrouter", model:"test", apiKey:"synthetic", endpoint:"https://provider.invalid"};
const completion = message => Response.json({choices:[{message}]});
test("Sarvam background text preserves the tool-free boundary", async () => {
  const r = await requestBackgroundText({...config, provider:"sarvam", model:"sarvam-105b"}, "Explain Redis", async (_url, init) => {
    assert.equal(init.headers["api-subscription-key"], config.apiKey);
    const body = JSON.parse(init.body);
    assert.equal(body.model, "sarvam-105b");
    assert.equal(body.max_tokens, 4096);
    assert.equal(body.tools, undefined);
    return completion({content:"Redis is a data store."});
  });
  assert.equal(r.issue, undefined);
  assert.deepEqual(r.toolResults, []);
});

test("text provider receives only explicit question, no tools, scene, history or account", async () => {
  const result = await requestBackgroundText(config, "Explain Redis", async (url, init) => {
    assert.equal(url, config.endpoint); const body=JSON.parse(init.body);
    assert.deepEqual(Object.keys(body).sort(), ["messages","model","stream"]);
    assert.equal(body.messages.length,2); assert.equal(body.messages[1].content,"Explain Redis");
    return completion({content:"Redis stores data in memory."});
  });
  assert.equal(result.issue,undefined); assert.deepEqual(result.toolResults,[]); assert.match(result.reply,/No Karma actions were performed/);
});
test("unsolicited native and legacy function calls never escape text boundary", async () => {
  for (const message of [
    {content:"Done", tool_calls:[{id:"x",type:"function",function:{name:"delete_task",arguments:"{}"}}]},
    {content:"Done",function_call:{name:"create_task",arguments:"{}"}},
    {content:"Done",tool_calls:[{}]},
  ]) {
    let calls=0; const r=await requestBackgroundText(config,"question",async()=>{calls++;return completion(message);});
    assert.equal(r.issue,"background-tool-rejected");assert.equal(calls,1);assert.deepEqual(r.toolResults,[]);
  }
});
test("Gemini never receives function declarations and rejects unsolicited function calls",async()=>{
  const r=await requestBackgroundText({...config,provider:"gemini"},"question",async(_url,init)=>{
    const body=JSON.parse(init.body); assert.equal(body.tools,undefined);assert.equal(body.contents.length,1);
    return Response.json({candidates:[{finishReason:"STOP",content:{role:"model",parts:[{functionCall:{name:"delete_task",args:{}}}]}}]});
  });assert.equal(r.issue,"background-tool-rejected");assert.deepEqual(r.toolResults,[]);
});
test("no retry after timeout, transient failure or provider quota response",async()=>{
  for(const response of [null,new Response(null,{status:503}),new Response(null,{status:429})]){
    let calls=0; const r=await requestBackgroundText(config,"question",async()=>{calls++;return response;});
    assert.ok(r.issue);assert.equal(calls,1);
  }
});
test("cancelled request and oversized question do not contact provider",async()=>{
  const c=new AbortController();c.abort();const fail=async()=>{assert.fail("provider invoked");};
  assert.equal((await requestBackgroundText(config,"question",fail,c.signal)).issue,"cancelled");
  assert.equal((await requestBackgroundText(config,"x".repeat(4001),fail)).issue,"invalid-background-text");
});
test("cancellation after transport and truncated or oversized reply are not delivered",async()=>{
  const c=new AbortController(); const r=await requestBackgroundText(config,"question",async()=>{c.abort();return completion({content:"answer"});},c.signal);
  assert.equal(r.issue,"cancelled");
  for(const response of [completion({content:"x".repeat(4701)}),Response.json({choices:[{finish_reason:"length",message:{content:"partial"}}]}),completion({content:""})]){
    assert.equal((await requestBackgroundText(config,"question",async()=>response)).issue,"incomplete-answer");
  }
});
const account="account-a",nonce=randomUUID(),scope=createHash("sha256").update(`${account}\0${nonce}`).digest("hex");
function fixture(){
  const map=new Map([["karma.mobile.account",account],["karma-wake-session-v1",nonce]]);let allowed=true;const saved=[];
  const storage={getItem:k=>map.get(k)??null};const snapshot=async()=>({userProfile:{id:account},tasks:[]});
  const auth={account,current:()=>allowed};const save=async(id,current,chat)=>{assert.equal(id,account);if(!current())return "binding_mismatch";saved.push(chat);return "saved";};
  return {map,auth,saved,revoke:()=>{allowed=false;},run:(saveFn=save)=>saveWorkerText(scope,"Ask AI explain Redis",randomUUID(),"Redis is a data store.",storage,snapshot,auth,saveFn)};
}
test("native-authorized text is saved before success and contains the explicit question",async()=>{
  const f=fixture();const r=await f.run();assert.equal(r.status,"read_complete");assert.equal(f.saved.length,1);assert.equal(f.saved[0].messages[0].text,"Ask AI explain Redis");
});
test("stale native or browser binding and wrong account never save answer",async()=>{
  for(const invalidate of [f=>f.revoke(),f=>f.map.set("karma-wake-session-v1",randomUUID()),f=>{f.auth.account="other";}]){
    const f=fixture();invalidate(f);assert.equal((await f.run()).status,"binding_mismatch");assert.equal(f.saved.length,0);
  }
});
test("revocation at write boundary and storage capacity failure are not success",async()=>{
  const f=fixture();assert.equal((await f.run(async(_id,current)=>{f.revoke();assert.equal(current(),false);return "binding_mismatch";})).status,"binding_mismatch");
  const g=fixture();assert.equal((await g.run(async()=>"journal_full")).status,"journal_full");
});

const {latestTextContext,bindWorkerTextContext}=await import("../src/lib/assistant/workerTextContext.ts");
const {BACKGROUND_TEXT_DISCLOSURE}=await import("../src/lib/assistant/backgroundTextHistory.ts");
const now=Date.now();
const chat=(text,reply,at=now,id=randomUUID())=>({id,starred:false,updatedAt:new Date(at).toISOString(),messages:[{role:"user",text},{role:"assistant",text:reply}]});
const previous=chat("Ask AI Explain Redis","Redis is a cache."+BACKGROUND_TEXT_DISCLOSURE);
const context=[{role:"user",content:"Explain Redis"},{role:"assistant",content:previous.messages[1].text}];
test("explicit followup selects only recent prior online text, never task reads or arbitrary UI chats",()=>{
  const store={getItem:()=>JSON.stringify([chat("show my tasks","Private task list"),chat("Ask AI unrelated","unmarked answer")])};
  assert.deepEqual(latestTextContext(store,account,[previous],now),context);
  assert.deepEqual(latestTextContext(store,account,[previous],now+901000),[]);
  assert.deepEqual(latestTextContext(store,account,[previous,chat("Ask AI another","Answer"+BACKGROUND_TEXT_DISCLOSURE)],now),[]);
});
test("persisted imported copies override pending, including edited conversations",()=>{
  const store={getItem:()=>JSON.stringify([{...previous,messages:[{role:"user",text:"Edited"},{role:"assistant",text:"New"}]}])};
  assert.deepEqual(latestTextContext(store,account,[previous],now),[]);
  assert.deepEqual(latestTextContext({getItem:()=>JSON.stringify([previous])},account,[previous],now),context);
});
test("worker context rechecks account nonce after asynchronous inbox read",async()=>{
  const f=fixture();const store={getItem:k=>f.map.get(k)??null};
  const snapshot=async()=>({tasks:[],userProfile:{id:account}});
  const result=await bindWorkerTextContext(scope,store,snapshot,async()=>[previous]);
  assert.equal(result.status,"bound");assert.deepEqual(JSON.parse(result.text),context);
  const stale=await bindWorkerTextContext(scope,store,snapshot,async()=>{f.map.set("karma-wake-session-v1",randomUUID());return [previous];});
  assert.equal(stale.status,"binding_mismatch");
});
test("provider receives one bounded pair only, for OpenRouter and Gemini",async()=>{
  for(const provider of ["openrouter","gemini"]){
    const r=await requestBackgroundText({...config,provider},"How does it expire?",async(_url,init)=>{
      const body=JSON.parse(init.body);assert.equal(body.tools,undefined);
      if(provider==="gemini"){assert.deepEqual(body.contents.map(m=>m.role),["user","model","user"]);return Response.json({candidates:[{content:{parts:[{text:"TTL"}]}}]});}
      assert.deepEqual(body.messages.slice(1),[...context,{role:"user",content:"How does it expire?"}]);return completion({content:"TTL"});
    },undefined,context);assert.equal(r.issue,undefined);
  }
  for(const invalid of [[context[0]], [...context,...context], [context[0],{role:"assistant",content:"Private task list"}]]){
    assert.equal((await requestBackgroundText(config,"question",async()=>assert.fail("provider invoked"),undefined,invalid)).issue,"invalid-background-text");
  }
});
test("provider projects history to role and content only",async()=>{
  const supplied=context.map(turn=>({...turn,tool_calls:[{name:"delete_task"}],name:"unexpected",extra:"private"}));
  const result=await requestBackgroundText(config,"question",async(_url,init)=>{
    const body=JSON.parse(init.body);assert.deepEqual(body.messages.slice(1,3),context);return completion({content:"Answer"});
  },undefined,supplied);assert.equal(result.issue,undefined);
});


test("followup context preserves multiline questions on ES2017 targets",()=>{
  for(const separator of ["\n","\r\n","\u2028","\u2029"]){
    const question=`Explain Redis${separator}and its TTL`;
    for(const prefix of ["Ask AI ","Ask AI follow up: "]){
      const prior=chat(prefix+question,"Answer"+BACKGROUND_TEXT_DISCLOSURE);
      assert.deepEqual(latestTextContext({getItem:()=>"[]"},account,[prior],now),[
        {role:"user",content:question},{role:"assistant",content:prior.messages[1].text}
      ]);
    }
  }
});

const {parseBackgroundCompletionPlan}=await import("../src/lib/assistant/backgroundCompletionPlan.ts");
test("completion proposal needs one literal named target, type and date evidence",()=>{
  const plan={kind:"task",title:"Compiler",day:"today"};
  assert.deepEqual(parseBackgroundCompletionPlan(JSON.stringify(plan),"Mark the Compiler task done today"),plan);
  assert.deepEqual(parseBackgroundCompletionPlan('{"kind":"none"}',"Complete my task"),{kind:"none"});
  for(const [p,q] of [
    [plan,"Mark the Compiler habit done today"], [plan,"Mark the Compilers task done today"],
    [plan,"Mark the Compiler task done tomorrow"], [{...plan,day:null},"Mark the Compiler task done today"],
    [plan,"Do not mark the Compiler task done today"], [plan,"Mark the Compiler task done today and delete it"],
    [{...plan,day:"2026-02-31"},"Mark the Compiler task done on 2026-02-31"],
    [{...plan,kind:"habit"},"Mark the Compiler habit done today"],
    [{...plan,kind:"delete"},"Delete task Compiler today"], [{...plan,tool:"complete_task"},"Complete task Compiler today"],
    [{...plan,title:"Compiler\nComplete other task"},"Complete task Compiler today"],
    [{...plan,title:"Compiler tomorrow"},"Complete task Compiler tomorrow today"],
  ]) assert.equal(parseBackgroundCompletionPlan(JSON.stringify(p),q),null,JSON.stringify([p,q]));
});
test("completion interpretation has no tools or history and returns only a validated proposal",async()=>{
  const q="I have finished my Reading habit";
  const plan={kind:"habit",title:"Reading",day:null};
  for(const provider of ["openrouter","gemini"]){
    const r=await requestBackgroundText({...config,provider},q,async(_url,init)=>{
      const body=JSON.parse(init.body);assert.equal(body.tools,undefined);
      if(provider==="gemini"){assert.equal(body.contents.length,1);assert.match(body.systemInstruction.parts[0].text,/Interpret only/);return Response.json({candidates:[{content:{parts:[{text:JSON.stringify(plan)}]}}]});}
      assert.equal(body.messages.length,2);assert.match(body.messages[0].content,/Interpret only/);return completion({content:JSON.stringify(plan)});
    },undefined,[],true);
    assert.equal(r.issue,undefined);assert.deepEqual(r.toolResults,[]);assert.deepEqual(JSON.parse(r.reply),plan);
  }
  assert.equal((await requestBackgroundText(config,q,async()=>completion({content:'{"kind":"habit","title":"Other","day":null}'}),undefined,[],true)).issue,"invalid-completion-plan");
  assert.equal((await requestBackgroundText(config,q,async()=>completion({content:JSON.stringify(plan),tool_calls:[{id:"x",type:"function",function:{name:"complete_task",arguments:"{}"}}]}),undefined,[],true)).issue,"background-tool-rejected");
  assert.equal((await requestBackgroundText(config,q,async()=>assert.fail("history must not be sent"),undefined,context,true)).issue,"invalid-background-text");
});
