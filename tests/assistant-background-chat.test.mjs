import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
registerHooks({resolve(specifier, context, nextResolve) {
  if (specifier.startsWith(".") && !specifier.endsWith(".ts") && context.parentURL &&
    existsSync(fileURLToPath(new URL(`${specifier}.ts`, context.parentURL)))) return nextResolve(`${specifier}.ts`, context);
  return nextResolve(specifier, context);
}});
const {makeBackgroundChat,decodeBackgroundInbox,appendBackgroundChat,acknowledgeBackgroundChats,planBackgroundImport,saveBackgroundChat} = await import("../src/lib/assistant/backgroundChatJournal.ts");
const chat=()=>makeBackgroundChat(randomUUID(),"show my tasks","Synthetic task",1000);
test("empty inbox and exact turn replay",()=>{
  const c=chat();let box=decodeBackgroundInbox(null);const first=appendBackgroundChat(box,c);assert.equal(first.status,"saved");
  box=first.inbox;assert.equal(appendBackgroundChat(box,c).status,"duplicate");assert.equal(box.pending.length,1);
  assert.equal(appendBackgroundChat(box,{...c,messages:[c.messages[0],{role:"assistant",text:"changed"}]}).status,"journal_invalid");
});
test("journal refuses a full inbox without dropping any turn",()=>{
  let box=decodeBackgroundInbox(null);for(let i=0;i<32;i++)box=appendBackgroundChat(box,chat()).inbox;
  const result=appendBackgroundChat(box,chat());assert.equal(result.status,"journal_full");assert.equal(result.inbox,box);assert.equal(box.pending.length,32);
});
test("acknowledgement preserves turns arriving during import and suppresses replay",()=>{
  const a=chat(),b=chat();let box=appendBackgroundChat(decodeBackgroundInbox(null),a).inbox;box=appendBackgroundChat(box,b).inbox;
  box=acknowledgeBackgroundChats(box,[a.id]);assert.deepEqual(box.pending,[b]);assert.deepEqual(box.seen,[a.id]);assert.equal(appendBackgroundChat(box,a).status,"duplicate");
});
test("invalid or duplicate persisted data fails closed",()=>{
  const a=chat();assert.equal(decodeBackgroundInbox({pending:[a,a],seen:[]}),null);assert.equal(decodeBackgroundInbox({pending:[a],seen:[a.id]}),null);
  assert.equal(decodeBackgroundInbox({pending:[{...a,messages:[{role:"assistant",text:"private"}]}],seen:[]}),null);
});
test("import never modifies active chats and uses stable IDs on retry",()=>{
  const old=chat(),a=chat(),b=chat();const first=planBackgroundImport([old],[a,b]);assert.deepEqual(first.additions,[a,b]);
  const extended={...a,messages:[...a.messages,{role:"user",text:"follow-up"}]};
  const retry=planBackgroundImport([old,extended,b],[a,b]);assert.deepEqual(retry.additions,[]);assert.deepEqual(retry.acknowledged,[a.id,b.id]);assert.equal(retry.blocked,0);
});
test("same-ID conflicts and capacity leave records pending",()=>{
  const a=chat(),b=chat();const existing={...a,messages:[{role:"user",text:"changed"}]};
  const plan=planBackgroundImport([existing],[a,b],1);assert.deepEqual(plan.acknowledged,[]);assert.equal(plan.blocked,2);
});
test("message limits and malformed IDs reject rather than truncate",()=>{
  assert.equal(makeBackgroundChat("bad","test","answer"),null);assert.equal(makeBackgroundChat(randomUUID(),"x","a".repeat(5001)),null);
  assert.equal(makeBackgroundChat(randomUUID(),"x"," "),null);
});
test("stale account never opens the database",async()=>{
  assert.equal(await saveBackgroundChat("a",()=>false,chat()),"binding_mismatch");
});


test("new chat preserves all previous unstarred background and ordinary chats, including at capacity",async()=>{
  const {startLocalChatSession}=await import("../src/lib/assistant/localChatState.ts");
  const a=chat(),b=chat(),next={...chat(),messages:[]};
  assert.deepEqual(startLocalChatSession([a,b],next),[next,a,b]);
  assert.equal(startLocalChatSession([a,b],next,2),null);
  assert.equal(startLocalChatSession([a,b],a),null);
});
test("background turns share only their explicit wake session and legacy turns remain separate", async()=>{
  const {groupBackgroundTurn}=await import("../src/lib/assistant/backgroundChatJournal.ts");
  const {backgroundChatGroups,isVoiceStopCommand}=await import("../src/lib/assistant/localChatState.ts");
  const group=randomUUID(); const first=groupBackgroundTurn(chat(),group);
  const second=groupBackgroundTurn(makeBackgroundChat(randomUUID(),"next question","second answer",2000),group);
  const legacy=makeBackgroundChat(randomUUID(),"old question","old reply",3000);
  const ordinary=chat();
  assert.deepEqual(backgroundChatGroups([legacy,second,ordinary,first],[legacy.id]),[[first,second],[legacy]]);
  assert.equal(decodeBackgroundInbox({pending:[first,second],seen:[]}).pending.length,2);
  assert.equal(decodeBackgroundInbox({pending:[{...first,backgroundSessionId:"bad"}],seen:[]}),null);
  assert.equal(appendBackgroundChat(appendBackgroundChat(decodeBackgroundInbox(null),first).inbox,first).status,"duplicate");
  assert.equal(isVoiceStopCommand(" Stop! "),true);assert.equal(isVoiceStopCommand("stop my focus timer"),false);assert.equal(isVoiceStopCommand("sorry"),false);
});
