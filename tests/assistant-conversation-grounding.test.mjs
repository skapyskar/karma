import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier.startsWith(".") && !specifier.endsWith(".ts") && context.parentURL) {
    const candidate = fileURLToPath(new URL(`${specifier}.ts`, context.parentURL));
    if (existsSync(candidate)) return nextResolve(`${specifier}.ts`, context);
  }
  return nextResolve(specifier, context);
} });
const { trustedConversationGrounding, legacyClarificationGrounding } = await import("../src/lib/assistant/conversationGrounding.ts");
const context=(now,zone)=>JSON.parse(trustedConversationGrounding(new Date(now),zone).split("\n")[1]);
test("trusted anchors provide independent local date and clock across midnight and year boundaries",()=>{
  const kolkata=context("2030-12-31T20:30:00.000Z","Asia/Kolkata");
  assert.equal(kolkata.localDate,"2031-01-01");
  assert.equal(kolkata.localTime,"02:00:00");
  assert.equal(kolkata.currentOffset,"GMT+05:30");
  assert.deepEqual(kolkata.anchors.tomorrow,{date:"2031-01-02",weekday:"Thursday"});
  const losAngeles=context("2030-01-01T02:00:00.000Z","America/Los_Angeles");
  assert.equal(losAngeles.localDate,"2029-12-31");
  assert.equal(losAngeles.localTime,"18:00:00");
});
test("offset context uses instant-specific daylight savings and warns against reusing today's offset",()=>{
  assert.equal(context("2030-01-01T10:00:00Z","America/New_York").currentOffset,"GMT-05:00");
  assert.equal(context("2030-07-01T10:00:00Z","America/New_York").currentOffset,"GMT-04:00");
  assert.match(trustedConversationGrounding(new Date(),"America/Mexico_City"),/requested date and clock time/);
});
test("recurrence correction has explicit bounded conversational evidence guidance",()=>{
  const instruction=trustedConversationGrounding(new Date("2030-04-01T10:00Z"),"Europe/Paris");
  assert.match(instruction,/Sunday=0 through Saturday=6/);
  assert.match(instruction,/unchanged title, recurrence, dates, time range, priority/);
  assert.match(instruction,/Do not revive a completed, cancelled, rejected or unrelated request/);
  assert.match(instruction,/quote the actual latest clarification text exactly/);
  assert.match(instruction,/Do not ask what today's date or weekday is/);
});

test("legacy clarification explicitly requests a full restatement without effect or replay",()=>{
  assert.match(legacyClarificationGrounding,/cannot authorize this turn's mutation/);
  assert.match(legacyClarificationGrounding,/complete corrected request in one message/);
  assert.match(legacyClarificationGrounding,/do not execute or claim success/);
  assert.match(legacyClarificationGrounding,/as a draft only/);
});
