import test from "node:test";
import assert from "node:assert/strict";
import { isRecitationCommand, latestRecitableReply } from "../src/lib/voice/recitation.ts";
import { cleanSpokenText } from "../src/lib/voice/spokenSummary.ts";
import { confirmedChatPrefix } from "../src/lib/assistant/sessionRevisions.ts";

test("recitation is an exact local control and never matches unrelated requests", () => {
  for (const value of ["Recite", "recite it", "Please recite the last response.", "read it aloud", "read the last answer aloud please!"]) assert.equal(isRecitationCommand(value), true, value);
  for (const value of ["recite a poem", "add task recite", "don't recite", "what does recite mean", "recite and delete my tasks"]) assert.equal(isRecitationCommand(value), false, value);
  assert.equal(latestRecitableReply([{role:"assistant",text:"old"},{role:"assistant",text:"latest"},{role:"user",text:"hello"}]), "latest");
  assert.equal(latestRecitableReply([{role:"user",text:"hello"}]), undefined);
});
test("explicit recitation can preserve prose beyond the normal summary budget", () => {
  const long = "Long answer. ".repeat(100).trim();
  assert.equal(cleanSpokenText(long, Infinity), long);
  assert.equal(cleanSpokenText(long).length, 600);
});
test("chat sync watermark never labels unsynced or edited messages", () => {
  const first = {role:"user",text:"hello"}, second={role:"assistant",text:"world"}, third={role:"user",text:"new"};
  assert.equal(confirmedChatPrefix([first,second,third],[first,second]),2);
  assert.equal(confirmedChatPrefix([first,{...second,text:"edited"},third],[first,second,third]),1);
  assert.equal(confirmedChatPrefix([first],[]),0);
  assert.equal(confirmedChatPrefix([{...second, approvals:[{approvalId:"a", changes:[{kind:"x",title:"y",input:{a:1,b:2}}]}]}], [{...second, approvals:[{approvalId:"a", changes:[{kind:"x",title:"y",input:{b:2,a:1}}]}]}]),1);
});
