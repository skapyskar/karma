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
const { prepareAssistantTurn, supersedeAssistantPreviews } = await import("../src/lib/assistant/turnRuntime.ts");
const { collectOpenFocusTasks, parseDeviceControl, executeDeviceControl } = await import("../src/lib/assistant/deviceRuntime.ts");
const { fetchActionReceipt, fetchAssistantWorkflow } = await import("../src/lib/assistant/receiptClient.ts");

const user = text => ({ role: "user", text });
const assistant = (text, extra = {}) => ({ role: "assistant", text, ...extra });
const pending = approvalId => ({ approvalId, applied: false, stale: false });

test("shared turn preparation bounds history, omits failures and deduplicates a retried prompt", () => {
  const messages = [...Array.from({length: 12}, (_, i) => user(`message ${i}`)), user("retry me"), assistant("error", {issue: "timeout"})];
  const result = prepareAssistantTurn(messages, "retry me");
  assert.equal(result.history.length, 9);
  assert.equal(result.history[0].content, "message 3");
  assert.equal(result.history.at(-1).content, "message 11");
  assert.equal(messages.length, 14);
  assert.equal(prepareAssistantTurn(messages, "different").history.at(-1).content, "retry me");
});

test("shared turn preparation preserves untrusted routine context and targets only latest single pending approval", () => {
  const old = assistant("old", {approvals: [pending("old")]});
  const latest = assistant("new", {approvals: [pending("new"), {...pending("done"), applied: true}], routineDraft: {name: "<draft>", steps: []}});
  const result = prepareAssistantTurn([old, latest], "approve");
  assert.equal(result.latestAssistant, latest);
  assert.equal(result.approvalFollowUp, "approve");
  assert.deepEqual(result.latestPendingApprovals.map(a => a.approvalId), ["new"]);
  assert.deepEqual(result.staleApprovals, ["old", "new"]);
  assert.match(result.history.at(-1).content, /\\u003cdraft\\u003e/);
  assert.equal(prepareAssistantTurn([old, latest, assistant("unrelated")], "approve").approvalFollowUp, null);
  assert.equal(prepareAssistantTurn([assistant("two", {approvals: [pending("a"), pending("b")]})], "approve").approvalFollowUp, null);
});

test("superseding previews preserves applied approvals, messages and metadata without mutating the input", () => {
  const message = assistant("proposal", {approvals: [pending("one"), {...pending("two"), applied: true}], choices: [1], deleteProposal: {}, offer: {}, requestId: "keep"});
  const [changed] = supersedeAssistantPreviews([message]);
  assert.equal(changed.approvals[0].stale, true);
  assert.equal(changed.approvals[1].applied, true);
  assert.equal(changed.approvals[1].stale, false);
  assert.equal(changed.choices, undefined);
  assert.equal(changed.deleteProposal, undefined);
  assert.equal(changed.offer, undefined);
  assert.equal(changed.requestId, "keep");
  assert.equal(message.approvals[0].stale, false);
  assert.deepEqual(message.choices, [1]);
});

test("shared device classification and recurrence deduplication retain exact supported commands", () => {
  assert.deepEqual(parseDeviceControl("start the focus timer for 25 minutes"), {kind: "focus", focus: {kind: "start", minutes: 25}});
  assert.deepEqual(parseDeviceControl("turn off rain"), {kind: "audio", audio: {kind: "ambience", key: "rain", enabled: false}});
  assert.equal(parseDeviceControl("start focus and pause music").kind, "focus-audio");
  assert.equal(parseDeviceControl("do not pause the music"), null);
  assert.equal(parseDeviceControl("tell me about binary search"), null);
  assert.deepEqual(collectOpenFocusTasks([
    {id: "i1", templateId: "t1", title: "DBMS", isCompleted: false},
    {id: "t1", title: "DBMS", isCompleted: false},
    {id: "done", title: "Complete", isCompleted: true},
    {id: "other", title: "Other", isCompleted: false},
  ]), [{id: "i1", title: "DBMS"}, {id: "other", title: "Other"}]);
});

test("shared device runtime rejects ambiguous or missing linked tasks before executing anything", async () => {
  const control = parseDeviceControl("start 25-minute focus on DBMS");
  const unexpected = () => assert.fail("must not execute");
  const ports = {focus: unexpected, audio: unexpected, onFocusStarted: unexpected};
  assert.match(await executeDeviceControl(control, {...ports, openTasks: []}), /didn’t start a timer/);
  assert.match(await executeDeviceControl(control, {...ports, openTasks: [{id:"1",title:"DBMS"},{id:"2",title:"dbms"}]}), /More than one/);
});

test("compound device execution stops after unconfirmed focus and runs audio only after acknowledgement", async () => {
  const control = parseDeviceControl("start 25-minute focus on DBMS and pause music");
  const openTasks = [{id:"task",title:"DBMS"}];
  const events = [];
  const audio = async command => { events.push(command.action); return "Music paused."; };
  const onFocusStarted = () => events.push("navigation");
  const denied = await executeDeviceControl(control, {openTasks, focus: () => ({success:false,message:"Focus unavailable."}), audio, onFocusStarted});
  assert.equal(denied,"Focus unavailable."); assert.deepEqual(events,[]);
  const ok = await executeDeviceControl(control,{openTasks, focus: (command,task,clear) => {
    assert.equal(command.minutes,25); assert.equal(task.id,"task"); assert.equal(clear,false); events.push("focus");
    return {success:true,message:"Started focus."};
  },audio,onFocusStarted});
  assert.equal(ok,"Started focus. Music paused."); assert.deepEqual(events,["focus","navigation","pause"]);
});

test("standalone focus controls and missing default handlers never claim a successful start", async () => {
  const result = await executeDeviceControl(parseDeviceControl("start focus"), {openTasks: []});
  assert.equal(result, "Focus controls are unavailable here.");
  const calls = [];
  const paused = await executeDeviceControl(parseDeviceControl("pause focus"), {openTasks: [], focus: command => {calls.push(command.kind); return {success:true,message:"Paused"};}, onFocusStarted: () => assert.fail("not a start")});
  assert.equal(paused,"Paused"); assert.deepEqual(calls,["pause"]);
});

test("receipt lookup binds account, encodes request ID and sanitizes malformed rows", async () => {
  const reply = await fetchActionReceipt("account-a", "request/?", async (url, options) => {
    assert.equal(url,"/api/assistant/receipt?requestId=request%2F%3F");
    assert.equal(options.headers["X-Karma-Account"],"account-a"); assert.equal(options.cache,"no-store");
    return Response.json({actions:[null, {tool:"create_task",savedAt:"now",title:8,taskId:"task",changes:[{title:"T",kind:"create",fields:[{field:"tier",value:"A"},{field:"missing"}]}]}]});
  });
  assert.deepEqual(reply,[{tool:"create_task",savedAt:"now",title:null,taskId:"task",changes:[{title:"T",kind:"create",fields:[{field:"tier",value:"A"}]}]}]);
});

test("receipt and workflow lookups distinguish unavailable results from empty acknowledged results", async () => {
  assert.equal(await fetchActionReceipt("u","r", async () => {throw Error("offline");}),null);
  assert.equal(await fetchActionReceipt("u","r", async () => new Response(null,{status:403})),null);
  assert.deepEqual(await fetchActionReceipt("u","r", async () => Response.json({actions:[]})),[]);
  assert.equal(await fetchAssistantWorkflow("u","r",async () => Response.json([])),null);
  assert.deepEqual(await fetchAssistantWorkflow("u","r",async (url,opts) => {assert.equal(url,"/api/assistant/workflow?requestId=r");assert.equal(opts.headers["X-Karma-Account"],"u");return Response.json({status:"RUNNING"});}),{status:"RUNNING"});
});
