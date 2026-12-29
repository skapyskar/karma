import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier.startsWith(".") && !specifier.endsWith(".ts") && context.parentURL &&
      existsSync(fileURLToPath(new URL(`${specifier}.ts`, context.parentURL)))) return nextResolve(`${specifier}.ts`, context);
  return nextResolve(specifier, context);
} });
const { buildOnlineScene, sendOnlineAssistantRequest } = await import("../src/lib/assistant/onlineRuntime.ts");
const { decodeOnlineAssistantReply } = await import("../src/lib/assistant/onlineReply.ts");
const now = new Date(2026, 11, 19, 14, 30);
const clean = { pendingCount: 0, conflicts: [] };
function setup(message = "what are my tasks?") {
  const abort = new AbortController();
  const input = {userId: "account-a", requestId: "request-001", message, v2PlannerEnabled: false, history: [], screen: "overview", availableFrom: "09:00", availableUntil: "18:00", signal: abort.signal};
  const calls = [];
  const adapters = {activeAccount: () => "account-a", readSync: async uid => { calls.push(["read", uid]); return clean; },
    synchronize: async uid => { calls.push(["sync", uid]); return clean; }, onDispatch: () => calls.push(["dispatch"]),
    request: async (url, options) => { calls.push(["fetch", url, options]); return Response.json({reply: "Ready"}); },
    now: () => now, timeZone: () => "Asia/Kolkata"};
  return {abort, input, adapters, calls};
}

test("online scene keeps a consistent date and valid overnight availability", () => {
  const scene = buildOnlineScene({screen: "focus", selectedTaskId: "task", availableFrom: "22:00", availableUntil: "06:00"}, 0, now, "Asia/Kolkata");
  assert.equal(scene.activeDate, now.toISOString());
  assert.equal(scene.availabilityWindows.length, 14);
  assert.deepEqual(scene.availability, scene.availabilityWindows[0]);
  assert.equal(new Date(scene.availability.start).getHours(), 22);
  assert.equal(new Date(scene.availability.end).getHours(), 6);
  assert.equal(new Date(scene.availability.end).getDate(), 20);
});

test("online task requests flush outstanding sync and recheck before one authenticated dispatch", async () => {
  const {input, adapters, calls} = setup();
  let reads = 0;
  adapters.readSync = async uid => { calls.push(["read", uid]); return ++reads === 1 ? {pendingCount: 1, conflicts: []} : clean; };
  input.history = [{role: "user", content: "previous"}];
  input.attachment = {name: "note.pdf", text: "notes", pages: 2};
  const result = await sendOnlineAssistantRequest(input, adapters);
  assert.equal(result.kind, "response");
  assert.deepEqual(result.data, {reply: "Ready"});
  assert.deepEqual(calls.map(c => c[0]), ["read", "sync", "read", "dispatch", "fetch"]);
  const [,url,options] = calls.at(-1);
  assert.equal(url, "/api/assistant/chat");
  assert.equal(options.headers["X-Karma-Account"], input.userId);
  assert.equal(options.signal, input.signal);
  const body = JSON.parse(options.body);
  assert.equal(body.requestId, input.requestId);
  assert.deepEqual(body.attachment, {name: "note.pdf", text: "notes"});
  assert.deepEqual(body.history, input.history);
  assert.equal(body.scene.pendingSyncCount, 0);
  const localized = setup("অসমীয়া মূল অনুৰোধ");
  localized.input.sourceLanguageCode = "as-IN";
  await sendOnlineAssistantRequest(localized.input, localized.adapters);
  assert.equal(JSON.parse(localized.calls.at(-1)[2].body).sourceLanguageCode, "as-IN");
});

test("a newly appearing sync conflict blocks online planning even after initial clean state", async () => {
  const {input, adapters, calls} = setup();
  let reads = 0;
  adapters.readSync = async () => ++reads === 1 ? clean : {pendingCount: 1, conflicts: [{}]};
  adapters.synchronize = async () => ({pendingCount: 1, conflicts: [{}]});
  const result = await sendOnlineAssistantRequest(input, adapters);
  assert.equal(result.kind, "blocked");
  assert.match(result.message, /1 sync conflict/);
  assert.equal(calls.length, 0);
});

test("non-task questions do not force task synchronization", async () => {
  const {input, adapters, calls} = setup("explain binary search");
  assert.equal((await sendOnlineAssistantRequest(input, adapters)).kind, "response");
  assert.deepEqual(calls.map(c => c[0]), ["dispatch", "fetch"]);
});

test("an account mismatch or switch during sync blocks transport", async () => {
  const {input, adapters, calls} = setup();
  adapters.activeAccount = () => "account-b";
  assert.equal((await sendOnlineAssistantRequest(input, adapters)).kind, "blocked");
  assert.equal(calls.length, 0);
  let account = "account-a";
  adapters.activeAccount = () => account;
  adapters.readSync = async () => { account = "account-b"; return {pendingCount: 1, conflicts: []}; };
  assert.equal((await sendOnlineAssistantRequest(input, adapters)).kind, "blocked");
  assert.equal(calls.length, 0);
});

test("cancel before dispatch never starts an online request or pending sync", async () => {
  const {abort, input, adapters, calls} = setup();
  adapters.readSync = async () => { abort.abort(); return {pendingCount: 1, conflicts: []}; };
  await assert.rejects(sendOnlineAssistantRequest(input, adapters), {name: "AbortError"});
  assert.equal(calls.length, 0);
  await assert.rejects(sendOnlineAssistantRequest(input, adapters), {name: "AbortError"});
});

test("failed transport is never replayed automatically and dispatch marker is retained", async () => {
  const {input, adapters, calls} = setup("hello");
  adapters.request = async () => { calls.push(["fetch"]); throw new Error("network lost"); };
  await assert.rejects(sendOnlineAssistantRequest(input, adapters), /network lost/);
  assert.deepEqual(calls.map(c => c[0]), ["dispatch", "fetch"]);
});

test("reply decoder preserves successful receipts, approvals, routine drafts and device action proposals", () => {
  const response = {reply: "Review this", workflowId: "wf", workflowStatus: "WAITING_APPROVAL", toolResults: [
    {tool: "create_task", ok: true, result: {title: "Study"}},
    {tool: "update_task", ok: false, result: {error: "Conflict"}},
    {tool: "preview", ok: true, result: {approvalId: "approval", changes: [{kind: "update", title: "Study"}]}},
    {tool: "routine", ok: true, result: {routineDraft: {name: "Study prep", steps: [{capabilityId: "focus", input: {minutes: 25}}], preview: [{order: 1, description: "Focus", risk: "low", policy: "allow", input: {minutes: 25}}]}}},
    {tool: "device", ok: true, result: {pendingDeviceAction: {kind: "focus"}}},
    {tool: "fam", ok: true, result: {famGoalVoteProposal: {goalId: "g", famName: "Fam", description: "Read", targetValue: 2, approve: true}}},
  ]};
  const decoded = decodeOnlineAssistantReply(true, 200, response, () => "test-operation");
  assert.deepEqual(decoded.receipts, ["Created “Study”.", "Conflict"]);
  assert.equal(decoded.approvals[0].approvalId, "approval");
  assert.equal(decoded.routineDraft.name, "Study prep");
  assert.equal(decoded.famGoalVote.operationId, "test-operation");
  assert.deepEqual(decoded.pendingDeviceAction, {kind: "focus"});
  assert.equal(decoded.workflowStatus, "WAITING_APPROVAL");
  assert.equal(decoded.issue, undefined);
});

test("failed HTTP and malformed responses do not expose device actions or approval cards", () => {
  const decoded = decodeOnlineAssistantReply(false, 503, {error: "Unavailable", toolResults: [{tool: "device", ok: true, result: {pendingDeviceAction: {}, approvalId: "bad", changes: []}}]});
  assert.equal(decoded.reply, "Unavailable");
  assert.equal(decoded.issue, "http-503");
  assert.deepEqual(decoded.approvals, []);
  assert.equal(decoded.pendingDeviceAction, undefined);
  assert.deepEqual(decodeOnlineAssistantReply(true, 200, null).results, []);
  assert.deepEqual(decodeOnlineAssistantReply(true, 200, {toolResults: [{tool: "device", ok: true, result: {pendingDeviceAction: {}}}]}).results, []);
  assert.equal(decodeOnlineAssistantReply(true, 200, {reply: "x", toolResults: [null, {tool: "device", ok: false, result: {pendingDeviceAction: {}}}]}).pendingDeviceAction, undefined);
});

test("a response arriving after cancellation or account switch cannot produce a device handoff", async () => {
  const {abort, input, adapters, calls} = setup("hello");
  adapters.request = async () => { abort.abort(); return Response.json({reply: "late"}); };
  await assert.rejects(sendOnlineAssistantRequest(input, adapters), {name: "AbortError"});
  assert.deepEqual(calls, [["dispatch"]]);
  const second = setup("hello");
  let account = second.input.userId;
  second.adapters.activeAccount = () => account;
  second.adapters.request = async () => { account = "other"; return Response.json({reply: "late"}); };
  await assert.rejects(sendOnlineAssistantRequest(second.input, second.adapters), /Account changed after online dispatch/);
  assert.deepEqual(second.calls, [["dispatch"]]);
});

test("whitespace reply cannot authorize a pending device effect", () => {
  const decoded = decodeOnlineAssistantReply(true, 200, { reply: "   ", toolResults: [
    { tool: "device", ok: true, result: { pendingDeviceAction: { id: "invalid" } } }
  ] });
  assert.equal(decoded.pendingDeviceAction, undefined);
  assert.ok(decoded.issue);
  assert.ok(decoded.reply.trim());
});

test("V2 checks outbox metadata independent of language and does not sync a clean account", async () => {
  for (const text of ["ए टास्क जिम को टियर ए बना दो", "এই কাজটা বদলে দাও", "explain a tree"]) {
    const {input, adapters, calls} = setup(text);
    input.v2PlannerEnabled = true;
    assert.equal((await sendOnlineAssistantRequest(input, adapters)).kind, "response");
    assert.deepEqual(calls.map(c => c[0]), ["read", "read", "dispatch", "fetch"]);
    const body = JSON.parse(calls.at(-1)[2].body);
    assert.equal(body.scene.pendingSyncCount, 0);
    assert.equal(body.scene.taskStateChecked, true);
    assert.equal(Object.hasOwn(body, "v2PlannerEnabled"), false);
    assert.equal(body.requireV2, true);
  }
});
test("V2 reports only truthful metadata and allows unrelated or sync-resolution turns to dispatch", async () => {
  for (const invalid of [{pendingCount: NaN, conflicts: []}, {pendingCount: -1, conflicts: []}, {pendingCount: 0, conflicts: -1}]) {
    const {input, adapters, calls} = setup("मेरे जिम का टियर बदलो");
    input.v2PlannerEnabled = true;
    adapters.readSync = async () => invalid;
    assert.equal((await sendOnlineAssistantRequest(input, adapters)).kind, "response");
    const {scene} = JSON.parse(calls.at(-1)[2].body);
    assert.equal(Object.hasOwn(scene, "taskStateChecked"), false);
    assert.equal(Object.hasOwn(scene, "pendingSyncCount"), false);
  }
  const {input, adapters, calls} = setup("मेरे जिम का टियर बदलो");
  input.v2PlannerEnabled = true;
  let count = 0;
  adapters.readSync = async () => ++count === 1 ? clean : {pendingCount: 1, conflicts: [{}]};
  adapters.synchronize = async () => ({pendingCount: 1, conflicts: [{}]});
  assert.equal((await sendOnlineAssistantRequest(input, adapters)).kind, "response");
  const dirty = JSON.parse(calls.at(-1)[2].body).scene;
  assert.equal(dirty.taskStateChecked, true);
  assert.equal(dirty.pendingSyncCount, 1);
  const unbound = setup("मेरे जिम का टियर बदलो");
  unbound.input.v2PlannerEnabled = true;
  unbound.adapters.activeAccount = () => null;
  assert.equal((await sendOnlineAssistantRequest(unbound.input, unbound.adapters)).kind, "response");
  const {scene} = JSON.parse(unbound.calls.at(-1)[2].body);
  assert.equal(Object.hasOwn(scene, "taskStateChecked"), false);
  assert.equal(Object.hasOwn(scene, "pendingSyncCount"), false);
});
test("unknown planner mode cannot bypass legacy sync protection, but authenticated V2 refresh can permit dirty inspection", async () => {
  for (const [mode, expected] of [[undefined,"blocked"], [false,"blocked"], [true,"response"]]) {
    const {input, adapters, calls} = setup("resolve my sync conflict");
    delete input.v2PlannerEnabled;
    adapters.readSync = async () => {calls.push(["read"]); return {pendingCount:1, conflicts:[{}]};};
    adapters.readPlannerMode = async () => {calls.push(["mode"]); return mode;};
    assert.equal((await sendOnlineAssistantRequest(input, adapters)).kind, expected);
    assert.deepEqual(calls.map(c => c[0]), expected==="response" ? ["read","read","mode","dispatch","fetch"] : ["read","read","mode"]);
    if(expected==="response"){
      const {scene} = JSON.parse(calls.at(-1)[2].body);
      assert.equal(scene.taskStateChecked, true);
      assert.equal(scene.pendingSyncCount, 1);
      assert.equal(JSON.parse(calls.at(-1)[2].body).requireV2,true);
    }
  }
  const dirty = setup("ए टास्क जिम को टियर ए बना दो");
  delete dirty.input.v2PlannerEnabled;
  dirty.adapters.readSync = async () => ({pendingCount:1, conflicts:[]});
  dirty.adapters.synchronize = async () => ({pendingCount:1, conflicts:[]});
  assert.equal((await sendOnlineAssistantRequest(dirty.input, dirty.adapters)).kind, "blocked");
  const unavailable = setup("explain a tree");
  delete unavailable.input.v2PlannerEnabled;
  unavailable.adapters.readSync = async () => {throw Error("metadata unavailable");};
  assert.equal((await sendOnlineAssistantRequest(unavailable.input, unavailable.adapters)).kind, "blocked");
  const cleanUnknown = setup("অসমীয়া মূল অনুৰোধ");
  delete cleanUnknown.input.v2PlannerEnabled;
  assert.equal((await sendOnlineAssistantRequest(cleanUnknown.input, cleanUnknown.adapters)).kind, "response");
  assert.deepEqual(cleanUnknown.calls.map(c=>c[0]),["read","read","dispatch","fetch"]);
  assert.equal(Object.hasOwn(JSON.parse(cleanUnknown.calls.at(-1)[2].body),"requireV2"),false);
});

test("V2 account epoch transition blocks even when the original account returns", async () => {
  const {input, adapters, calls} = setup("अपना काम बताओ");
  input.v2PlannerEnabled = true;
  let epoch = 1;
  adapters.activeEpoch = () => epoch;
  adapters.readSync = async () => { epoch++; return clean; };
  assert.equal((await sendOnlineAssistantRequest(input, adapters)).kind, "blocked");
  assert.equal(calls.length, 0);
});
test("interactive conversation and continuation fields travel exactly once without altering the utterance", async () => {
  const {input, adapters, calls} = setup("केवल बुधवार");
  input.v2PlannerEnabled = true;
  input.conversationId = "conversation-abc";
  input.clarificationId = "a".repeat(64);
  await sendOnlineAssistantRequest(input, adapters);
  const body = JSON.parse(calls.at(-1)[2].body);
  assert.equal(body.message, input.message);
  assert.equal(body.conversationId, input.conversationId);
  assert.equal(body.clarificationId, input.clarificationId);
  const noConversation = setup("केवल बुधवार");
  noConversation.input.clarificationId = input.clarificationId;
  await sendOnlineAssistantRequest(noConversation.input, noConversation.adapters);
  assert.equal(Object.hasOwn(JSON.parse(noConversation.calls.at(-1)[2].body), "clarificationId"), false);
});

test("clarification handles require exact live account, epoch, chat and prior assistant response", async () => {
  const {readClientClarification, consumeClientClarification} = await import("../src/lib/assistant/clarificationClient.ts");
  const scope = {accountId:"acct",conversationId:"conversation-abc",epoch:1,requestId:"question-id"};
  const now = Date.parse("2030-01-01T12:00:00Z"), id = "c".repeat(64);
  const pending = readClientClarification({clarificationId:id,clarificationExpiresAt:new Date(now+30000).toISOString()},scope,now);
  assert.equal(consumeClientClarification(pending,scope,now),id);
  for (const mismatch of [{accountId:"other"},{conversationId:"conversation-def"},{epoch:2},{requestId:"new-answer"}]){
    assert.equal(consumeClientClarification(pending,{...scope,...mismatch},now),undefined);
  }
  assert.equal(consumeClientClarification(pending,scope,now+30000),undefined);
  assert.equal(consumeClientClarification(null,scope,now),undefined);
  assert.equal(readClientClarification({clarificationId:"invalid",clarificationExpiresAt:new Date(now+30000).toISOString()},scope,now),null);
  assert.equal(readClientClarification({clarificationId:id,clarificationExpiresAt:new Date(now+86400000).toISOString()},scope,now),null);
});

test("scope confirmation control requires a live server marker and the exact ephemeral chat binding", async () => {
  const {readClientClarification, hasClientScopeConfirmation} = await import("../src/lib/assistant/clarificationClient.ts");
  const scope = {accountId:"acct",conversationId:"conversation-abc",epoch:1,requestId:"scope-question-id"};
  const now = Date.parse("2030-01-01T12:00:00Z"), id = "c".repeat(64);
  const common={clarificationId:id,clarificationExpiresAt:new Date(now+30000).toISOString()};
  assert.equal(hasClientScopeConfirmation(readClientClarification(common,scope,now),scope,now),false);
  assert.equal(hasClientScopeConfirmation(readClientClarification({...common, clarificationKind:"unknown"},scope,now),scope,now),false);
  const pending=readClientClarification({...common, clarificationKind:"scope-confirmation"},scope,now);
  assert.equal(hasClientScopeConfirmation(pending,scope,now),true);
  for (const mismatch of [{accountId:"other"},{conversationId:"conversation-def"},{epoch:2},{requestId:"new-answer"}]) {
    assert.equal(hasClientScopeConfirmation(pending,{...scope,...mismatch},now),false);
  }
  assert.equal(hasClientScopeConfirmation(pending,scope,now+30000),false);
  assert.equal(hasClientScopeConfirmation(null,scope,now),false);
});
