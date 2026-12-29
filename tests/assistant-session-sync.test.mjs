import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(".") && !specifier.endsWith(".ts") && context.parentURL) {
      const candidate = fileURLToPath(new URL(`${specifier}.ts`, context.parentURL));
      if (existsSync(candidate)) return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
});

const { normalizeAssistantSessions, mergeAssistantSessions } = await import("../src/lib/assistant/sessionSync.ts");

const at = minute => new Date(Date.UTC(2026, 11, 5, 12, minute)).toISOString();
const session = (id, minute, starred = false, text = id) => ({
  id, starred, updatedAt: at(minute), messages: [{ role: "user", text }],
});

test("assistant session sync validates and minimizes the stored transcript shape", () => {
  const result = normalizeAssistantSessions([{
    ...session("session-0001", 1),
    messages: [{ role: "user", text: "hello", secret: "discarded", requestId: "request-1" }],
  }]);
  assert.equal(result.error, undefined);
  assert.deepEqual(result.sessions[0].messages[0], { role: "user", text: "hello", requestId: "request-1" });
  assert.equal(normalizeAssistantSessions([{ ...session("session-0001", 1), messages: [{ role: "tool", text: "bad" }] }]).error,
    "A chat message exceeds its limits.");
});

test("assistant session sync preserves pending routine drafts, approval cards and resumable run identity", () => {
  const message = { role: "assistant", text: "Review this routine", workflowId: "workflow-123", workflowStatus: "AWAITING_APPROVAL",
    approvals: [{ approvalId: "approval-123", changes: [{ kind: "update", title: "Study", input: { tier: "S" } }] }],
    routineDraft: { name: "Focus block", steps: [{ capabilityId: "focus.start", input: { minutes: 25, taskSelection: "none" } }],
      preview: [{ order: 1, description: "Start Focus", risk: "low", policy: "direct", input: { minutes: 25 } }] },
    routineRun: { id: "routine-123", name: "Focus block", version: 3, requestId: "request-123", runId: "run-123",
      status: "PARTIALLY_COMMITTED", preview: [{ order: 1, description: "Start Focus", risk: "low", policy: "direct", input: {} }] } };
  const result = normalizeAssistantSessions([{ ...session("session-0001", 1), messages: [message] }]);
  assert.equal(result.error, undefined);
  assert.deepEqual(result.sessions[0].messages[0].approvals, message.approvals);
  assert.deepEqual(result.sessions[0].messages[0].routineDraft, message.routineDraft);
  assert.deepEqual(result.sessions[0].messages[0].routineRun, message.routineRun);
});

test("assistant session sync rejects duplicate IDs, oversized turns and oversized payloads", () => {
  assert.match(normalizeAssistantSessions([session("session-0001", 1), session("session-0001", 2)]).error, /malformed/);
  assert.match(normalizeAssistantSessions([{ ...session("session-0001", 1), messages: Array(201).fill({ role: "user", text: "x" }) }]).error, /limits/);
  assert.match(normalizeAssistantSessions([{ ...session("session-0001", 1), messages: [{ role: "user", text: "x".repeat(5001) }] }]).error, /limits/);
  assert.match(normalizeAssistantSessions([{ ...session("session-0001", 1), messages: [{ role: "user", text: "My API key: sk-or-v1-abcdefghijklmnop" }] }]).error, /credential/);
});

test("session merge keeps newest edits and every working and starred session", () => {
  const result = mergeAssistantSessions(
    [session("starred-01", 1, true), session("work-00001", 3), session("work-00002", 5)],
    [session("starred-02", 2, true), session("work-00001", 7, false, "newer"), session("work-00003", 6), session("work-00004", 4)],
  );
  assert.deepEqual(result.map(item => item.id), ["work-00001", "work-00003", "work-00002", "work-00004", "starred-02", "starred-01"]);
  assert.equal(result[0].messages[0].text, "newer");
});

test("local chat updates preserve independent sessions and do not stamp a no-op as newer", async () => {
  const { updateLocalChatMessages } = await import("../src/lib/assistant/localChatState.ts");
  const before = [session("session-0001", 1), session("session-0002", 2)];
  assert.equal(updateLocalChatMessages(before, "session-0001", messages => messages), before);
  assert.equal(updateLocalChatMessages(before, "missing", []), before);
  const next = updateLocalChatMessages(before, "session-0001", messages => [...messages, { role: "assistant", text: "Wake response" }], Date.parse(at(3)));
  assert.equal(next[0].messages.length, 2);
  assert.equal(next[0].updatedAt, at(3));
  assert.equal(next[1], before[1]);
  assert.equal(before[0].messages.length, 1);
  assert.equal(mergeAssistantSessions(next, before).find(item => item.id === "session-0001").messages.length, 2);
});

test('Fam leave proposals retain uncertain outcomes across sync without restoring executable user messages',()=>{
 const proposal={famId:'fam-1',famName:'Study',status:'unknown',unexpected:'discard'};
 const input={...session('leave-review',1),messages:[{role:'assistant',text:'Review',famLeave:proposal},{role:'user',text:'untrusted',famLeave:proposal}]};
 const out=normalizeAssistantSessions([input]);assert.equal(out.error,undefined);
 assert.deepEqual(out.sessions[0].messages[0].famLeave,{famId:'fam-1',famName:'Study',status:'unknown'});
 assert.equal(out.sessions[0].messages[1].famLeave,undefined);
 for(const invalid of [{...proposal,famId:''},{...proposal,status:'approved'},{...proposal,famName:'x'.repeat(201)}]){
  const result=normalizeAssistantSessions([{...input,messages:[{role:'assistant',text:'Review',famLeave:invalid}]}]);
  assert.equal(result.sessions[0].messages[0].famLeave,undefined);
 }
});

test('routine edit sync preserves unknown outcomes and version fencing',()=>{
 const proposal={id:'r',currentName:'Old routine',currentVersion:3,name:'New routine',steps:[{capabilityId:'productivity.history.read',input:{days:7}}],preview:[{order:1,description:'Review',risk:'read',policy:'read',input:{days:7}}],outcome:'unknown',error:'Check status'};
 const input={...session('edit-review',1),messages:[{role:'assistant',text:'Review',routineUpdate:proposal}]};
 const out=normalizeAssistantSessions([input]);assert.equal(out.error,undefined);assert.deepEqual(out.sessions[0].messages[0].routineUpdate,proposal);
 for(const invalid of [{...proposal,currentVersion:0},{...proposal,outcome:'approved'},{...proposal,id:''}]){
  const result=normalizeAssistantSessions([{...input,messages:[{role:'assistant',text:'Review',routineUpdate:invalid}]}]);
  assert.equal(result.sessions[0].messages[0].routineUpdate,undefined);
 }
});

test('member removal sync preserves uncertain outcomes and strips unrelated fields',()=>{
 const proposal={famId:'f',famName:'Study',memberId:'m',memberName:'@member',status:'unknown',error:'Check membership'};
 const input={...session('remove-review',1),messages:[{role:'assistant',text:'Review',famMemberRemoval:{...proposal,approved:true}}]};
 assert.deepEqual(normalizeAssistantSessions([input]).sessions[0].messages[0].famMemberRemoval,proposal);
 for(const invalid of [{...proposal,memberId:''},{...proposal,status:'approved'}])assert.equal(normalizeAssistantSessions([{...input,messages:[{role:'assistant',text:'Review',famMemberRemoval:invalid}]}]).sessions[0].messages[0].famMemberRemoval,undefined);
});

test('invitation response sync retains explicit choice and unknown outcome',()=>{
 const proposal={inviteId:'i',famId:'f',famName:'Study',expiresAt:'2099-01-01T00:00:00Z',action:'decline',status:'unknown'};
 const input={...session('invite-review',1),messages:[{role:'assistant',text:'Review',famInvitationResponse:proposal}]};
 assert.deepEqual(normalizeAssistantSessions([input]).sessions[0].messages[0].famInvitationResponse,proposal);
 for(const invalid of [{...proposal,action:'join'},{...proposal,status:'approved'},{...proposal,expiresAt:'invalid'}])assert.equal(normalizeAssistantSessions([{...input,messages:[{role:'assistant',text:'Review',famInvitationResponse:invalid}]}]).sessions[0].messages[0].famInvitationResponse,undefined);
});

test('Fam deletion sync retains unknown outcomes without inferring completion',()=>{
 const proposal={famId:'f',famName:'Study',status:'unknown'};
 const input={...session('delete-review',1),messages:[{role:'assistant',text:'Review',famDelete:proposal}]};
 assert.deepEqual(normalizeAssistantSessions([input]).sessions[0].messages[0].famDelete,proposal);
 assert.equal(normalizeAssistantSessions([{...input,messages:[{role:'assistant',text:'Review',famDelete:{...proposal,status:'approved'}}]}]).sessions[0].messages[0].famDelete,undefined);
});

test('Fam creation sync preserves reviewed cost and uncertain charge outcome',()=>{
 const p={name:'Study',description:'Group',expectedCost:250,status:'unknown'};
 const input={...session('create-review',1),messages:[{role:'assistant',text:'Review',famCreate:p}]};
 assert.deepEqual(normalizeAssistantSessions([input]).sessions[0].messages[0].famCreate,p);
 for(const invalid of [{...p,expectedCost:-1},{...p,status:'approved'},{...p,name:''}])assert.equal(normalizeAssistantSessions([{...input,messages:[{role:'assistant',text:'Review',famCreate:invalid}]}]).sessions[0].messages[0].famCreate,undefined);
});

test('availability sync retains unknown outcome and rejects hidden profile edits',()=>{
 const previousProfile={version:1,timeZone:'UTC',weeklyWindows:[{days:[1],start:'09:00',end:'10:00'}],dateOverrides:[]};
 const proposal={previousProfile,profile:{...previousProfile,weeklyWindows:[]},days:[1],windows:[],status:'unknown'};
 const input={...session('availability-review',1),messages:[{role:'assistant',text:'Review',availabilityDays:proposal}]};
 assert.deepEqual(normalizeAssistantSessions([input]).sessions[0].messages[0].availabilityDays,proposal);
 const invalid={...proposal,profile:{...proposal.profile,timeZone:'Asia/Kolkata'}};
 assert.equal(normalizeAssistantSessions([{...input,messages:[{role:'assistant',text:'Review',availabilityDays:invalid}]}]).sessions[0].messages[0].availabilityDays,undefined);
});


test('availability sync retains a bounded save error and rejects oversized errors',()=>{
 const previousProfile={version:1,timeZone:'UTC',weeklyWindows:[{days:[1],start:'09:00',end:'10:00'}],dateOverrides:[]};
 const proposal={previousProfile,profile:{...previousProfile,weeklyWindows:[]},days:[1],windows:[],status:'unknown',error:'Check current availability before retrying.'};
 const input={...session('availability-error',1),messages:[{role:'assistant',text:'Review',availabilityDays:proposal}]};
 assert.deepEqual(normalizeAssistantSessions([input]).sessions[0].messages[0].availabilityDays,proposal);
 const invalid={...proposal,error:'x'.repeat(501)};
 assert.equal(normalizeAssistantSessions([{...input,messages:[{role:'assistant',text:'Review',availabilityDays:invalid}]}]).sessions[0].messages[0].availabilityDays,undefined);
});

test('pending chat outcome is durably stored before dispatch and fails closed',async()=>{
 const {persistPendingChatMessage}=await import('../src/lib/assistant/localChatState.ts');
 const original={role:'assistant',text:'Review'};const pending={...original,availabilityDays:{status:'unknown'}};
 const sessions=[{...session('target',1),messages:[original]}];let encoded='';
 const storage={setItem:(key,value)=>{assert.equal(key,'account-key');encoded=value;},getItem:()=>encoded};
 const next=persistPendingChatMessage(storage,'account-key',sessions,'target',original,pending);
 assert.equal(JSON.parse(encoded)[0].messages[0].availabilityDays.status,'unknown');assert.equal(next[0].messages[0],pending);
 assert.throws(()=>persistPendingChatMessage(storage,'account-key',sessions,'other',original,pending),/no longer available/);
 assert.throws(()=>persistPendingChatMessage(storage,'account-key',sessions,'target',{...original},pending),/no longer available/);
 assert.throws(()=>persistPendingChatMessage({setItem(){throw new Error('full');},getItem(){return null;}},'account-key',sessions,'target',original,pending),/full/);
 assert.throws(()=>persistPendingChatMessage({setItem(){},getItem(){return null;}},'account-key',sessions,'target',original,pending),/save failed/);
});

test('routine creation unknown outcome survives restoration and rejects invalid flags',()=>{
 const draft={name:'Study prep',steps:[{capabilityId:'productivity.history.read',input:{days:7}}],preview:[{order:1,description:'Review productivity',risk:'read',policy:'read',input:{days:7}}],outcomeUnknown:true};
 const input={...session('draft-review',1),messages:[{role:'assistant',text:'Review',routineDraft:draft}]};
 assert.deepEqual(normalizeAssistantSessions([input]).sessions[0].messages[0].routineDraft,draft);
 const invalid={...draft,outcomeUnknown:'false'};
 assert.equal(normalizeAssistantSessions([{...input,messages:[{role:'assistant',text:'Review',routineDraft:invalid}]}]).sessions[0].messages[0].routineDraft,undefined);
});

test('routine deletion uncertain state remains review-only across sync',()=>{
 const proposal={id:'r',name:'Study prep',version:3,status:'unknown',error:'Check status before retrying.'};
 const input={...session('delete-routine',1),messages:[{role:'assistant',text:'Review',routineDelete:proposal}]};
 assert.deepEqual(normalizeAssistantSessions([input]).sessions[0].messages[0].routineDelete,proposal);
 assert.equal(normalizeAssistantSessions([{...input,messages:[{role:'assistant',text:'Review',routineDelete:{...proposal,status:'deleting'}}]}]).sessions[0].messages[0].routineDelete,undefined);
});

test('routine already absent is distinct from a confirmed deletion across sync',()=>{
 const proposal={id:'r',name:'Study prep',version:3,status:'absent'};
 const input={...session('delete-routine-absent',1),messages:[{role:'assistant',text:'The routine is already inactive.',routineDelete:proposal}]};
 assert.deepEqual(normalizeAssistantSessions([input]).sessions[0].messages[0].routineDelete,proposal);
});

test('routine run request identity survives interruption and sync restoration',()=>{
 const run={id:'routine-1',name:'Study prep',version:3,requestId:'request-123',error:'Check this run before starting another.',preview:[{order:1,description:'Review productivity',risk:'read',policy:'read',input:{days:7}}]};
 const input={...session('run-review',1),messages:[{role:'assistant',text:'Review',routineRun:run}]};
 const restored=normalizeAssistantSessions(JSON.parse(JSON.stringify([input])));
 assert.deepEqual(restored.sessions[0].messages[0].routineRun,run);
 assert.equal(restored.sessions[0].messages[0].routineRun.requestId,'request-123');
});
