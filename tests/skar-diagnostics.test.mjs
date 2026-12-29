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

const { createSkarDiagnostics, nativeApiTiming, classifyNativeApiDiagnostic, SKAR_DIAGNOSTIC_MAX_EVENTS, SKAR_DIAGNOSTIC_RETENTION_MS } =
  await import("../src/lib/voice/diagnostics.ts");

function memoryStorage() {
  const values = new Map();
  return {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: key => values.delete(key),
  };
}

test("Skar diagnostics are opt-in, account-scoped, and contain only allowlisted fields", () => {
  const storage = memoryStorage();
  const first = createSkarDiagnostics(storage, "account-one", () => 1000);
  first.record({ kind: "chat", outcome: "succeeded", requestId: "request_12345678", transcript: "private text" });
  assert.deepEqual(first.read(), []);
  first.setEnabled(true);
  first.record({ kind: "chat", outcome: "succeeded", requestId: "request_12345678", transcript: "private text" });
  assert.deepEqual(first.read(), [{ at: 1000, kind: "chat", outcome: "succeeded", requestId: "request_12345678" }]);
  assert.deepEqual(createSkarDiagnostics(storage, "account-two", () => 1000).read(), []);
  first.setEnabled(false);
  first.record({ kind: "chat", outcome: "failed" });
  assert.equal(first.read().length, 1);
  first.clear();
  assert.deepEqual(first.read(), []);
});

test("Skar diagnostic retention prunes expired, malformed, future, and unsafe correlation data", () => {
  const storage = memoryStorage();
  const now = 10_000_000;
  const diagnostics = createSkarDiagnostics(storage, "account", () => now);
  diagnostics.setEnabled(true);
  const eventKey = "karma-skar-diagnostics-events:account";
  storage.setItem(eventKey, JSON.stringify([
    { at: now - SKAR_DIAGNOSTIC_RETENTION_MS - 1, kind: "chat", outcome: "succeeded" },
    { at: now + 1, kind: "chat", outcome: "succeeded" },
    { at: now, kind: "arbitrary", outcome: "succeeded" },
    { at: now, kind: "wake", outcome: "succeeded", correlationId: "private transcript" },
  ]));
  diagnostics.record({ kind: "wake", outcome: "succeeded", correlationId: "wake_12345678" });
  assert.deepEqual(diagnostics.read(), [
    { at: now, kind: "wake", outcome: "succeeded" },
    { at: now, kind: "wake", outcome: "succeeded", correlationId: "wake_12345678" },
  ]);
});

test("Skar diagnostic event storage is strictly bounded", () => {
  const storage = memoryStorage();
  let now = 1_000_000;
  const diagnostics = createSkarDiagnostics(storage, "account", () => now++);
  diagnostics.setEnabled(true);
  for (let i = 0; i < SKAR_DIAGNOSTIC_MAX_EVENTS + 25; i++) diagnostics.record({ kind: "chat", outcome: "started" });
  assert.equal(diagnostics.read().length, SKAR_DIAGNOSTIC_MAX_EVENTS);
});


test("API timing exports are opt-in, bounded and contain no URL or payload", () => {
  const storage = memoryStorage(); const d = createSkarDiagnostics(storage, "a", () => 1000);
  const event = {kind:"api",outcome:"succeeded",route:"fam-detail",durationMs:234,httpStatus:200,url:"/api/fam/private",body:"private"};
  d.record(event); assert.deepEqual(d.read(), []); d.setEnabled(true); d.record(event);
  assert.deepEqual(d.read(), [{at:1000,kind:"api",outcome:"succeeded",route:"fam-detail",durationMs:234,httpStatus:200}]);
  d.record({...event,route:"private",durationMs:-1}); assert.equal(d.read()[1].route, undefined); assert.equal(d.read()[1].durationMs, undefined);
  assert.deepEqual(createSkarDiagnostics(storage,"b",()=>1000).read(),[]);
});

test("native API failure diagnostics distinguish session guard, queue and transport without exporting error text", () => {
  const d = createSkarDiagnostics(memoryStorage(), "account", () => 1000);
  d.setEnabled(true);
  for (const [message, expected] of [
    ["Karma session is changing", "session-transition"],
    ["Karma session changed during background request", "session-transition"],
    ["Karma session cleanup pending; finish signing out before retrying", "session-transition"],
    ["Karma background network queue is busy", "queue"],
    ["Karma request cancelled or expired before dispatch", "queue"],
    ["Karma network request failed", "network"],
    ["private credential or URL", "other"],
  ]) {
    assert.equal(classifyNativeApiDiagnostic({message}), expected);
    d.record({kind:"api",route:"sync-pull",outcome:"failed",durationMs:2,code:classifyNativeApiDiagnostic({message})});
  }
  assert.deepEqual(d.read().map(e => e.code), ["session-transition","session-transition","session-transition","queue","queue","network","other"]);
  assert.equal(JSON.stringify(d.read()).includes("private credential"), false);
});


test("native timing separates bridge estimates from monotonic stages and rejects unsafe fields", () => {
  const result = nativeApiTiming({ nativeEntryWall: 1050, nativeEndWall: 1450, nativeMs: 400,
    queueMs: 5, transportMs: 390, cookieMs: 20, httpMs: 360, body: "private" }, 1000, 1500);
  assert.deepEqual(result, { wallDurationMs: 500, queueMs: 5, transportMs: 390, nativeMs: 400,
    cookieMs: 20, httpMs: 360, bridgeInMs: 50, bridgeOutMs: 50 });
  assert.deepEqual(nativeApiTiming({ nativeEntryWall: 1050, nativeEndWall: 1800, nativeMs: 400,
    cookieMs: -1, httpMs: 600001 }, 1000, 2000), { wallDurationMs: 1000, nativeMs: 400 });
  assert.deepEqual(nativeApiTiming(undefined, 1000, 900), {});
  const d = createSkarDiagnostics(memoryStorage(), "a", () => 1000); d.setEnabled(true);
  d.record({ kind: "api", route: "sync-pull", outcome: "failed", durationMs: 500,
    transportId: "opaque_12345678", ...result, nativeEntryWall: 1050, body: "private" });
  assert.deepEqual(d.read()[0], { at: 1000, kind: "api", outcome: "failed", route: "sync-pull",
    durationMs: 500, ...result, transportId: "opaque_12345678" });
  d.record({ kind: "api", route: "sync-pull", outcome: "failed", durationMs: 500,
    transportId: "private text", nativeMs: -2, bridgeInMs: 600001 });
  assert.deepEqual(d.read()[1], { at: 1000, kind: "api", outcome: "failed", route: "sync-pull", durationMs: 500 });
});

test("recitation records fixed failure reasons and never saves speech text", () => {
  const d = createSkarDiagnostics(memoryStorage(), "account", () => 1000);
  d.setEnabled(true);
  d.record({kind:"recitation",outcome:"started",correlationId:"wake_12345678",text:"private response"});
  d.record({kind:"recitation",outcome:"failed",correlationId:"wake_12345678",code:"tts-unavailable",error:"private engine error"});
  d.record({kind:"recitation",outcome:"failed",code:"private message"});
  assert.deepEqual(d.read().map(event => event.code), [undefined,"tts-unavailable",undefined]);
  assert.equal(JSON.stringify(d.read()).includes("private"), false);
  assert.equal(d.read()[1].correlationId, d.read()[0].correlationId);
});


test("speech confidence is bounded and recorded only for recognition or recitation", () => {
  const d = createSkarDiagnostics(memoryStorage(), "account", () => 1000);
  d.setEnabled(true);
  d.record({kind:"recognition",outcome:"succeeded",speechConfidence:0.2345});
  d.record({kind:"recitation",outcome:"started",speechConfidence:0.2345});
  d.record({kind:"recitation",outcome:"failed",speechConfidence:-1});
  d.record({kind:"recognition",outcome:"failed",speechConfidence:Infinity});
  d.record({kind:"chat",outcome:"started",speechConfidence:0.9});
  assert.deepEqual(d.read().map(event => event.speechConfidence), [0.23,0.23,undefined,undefined,undefined]);
});

const { readCopyCheckpoints, saveCopyCheckpoints, resetCopyCheckpoints, selectDiagnosticCopy } = await import("../src/lib/voice/diagnosticCopy.ts");

test("incremental copy preserves identical timestamps and records arriving during clipboard write", () => {
  const storage = memoryStorage();
  const d = createSkarDiagnostics(storage, "a", () => 1000);
  d.setEnabled(true);
  d.record({kind:"wake",outcome:"started"});
  d.record({kind:"wake",outcome:"started"});
  const first = selectDiagnosticCopy(d.snapshot(), undefined, true);
  assert.deepEqual(first.events.map(e => e.sequence), [1,2]);
  // A record arrives while the clipboard write is in flight; only the copied cursor is saved.
  d.record({kind:"wake",outcome:"started"});
  saveCopyCheckpoints(storage, "a", { application: first.cursor });
  const restarted = createSkarDiagnostics(storage, "a", () => 1000);
  const next = selectDiagnosticCopy(restarted.snapshot(), readCopyCheckpoints(storage,"a").application, true);
  assert.deepEqual(next.events.map(e=>e.sequence), [3]);
  assert.equal(next.missing,0);
  assert.deepEqual(readCopyCheckpoints(storage,"b"),{});
});

test("incremental copy detects rotation gaps even at identical timestamps", () => {
  const storage = memoryStorage(), d = createSkarDiagnostics(storage,"a",()=>1000);
  d.setEnabled(true); d.record({kind:"wake",outcome:"started"});
  const first = selectDiagnosticCopy(d.snapshot(),undefined,true);
  for(let i=0;i<205;i++) d.record({kind:"wake",outcome:"started"});
  const next = selectDiagnosticCopy(d.snapshot(),first.cursor,true);
  assert.equal(next.events.length,200); assert.equal(next.missing,5); assert.equal(next.cursor.through,206);
  const empty = selectDiagnosticCopy(d.snapshot(),next.cursor,true);
  assert.equal(empty.events.length,0); assert.equal(empty.missing,0);
});

test("copy checkpoints track native and app streams independently, reset on clear, detect generations", () => {
  const storage=memoryStorage(), d=createSkarDiagnostics(storage,"a",()=>1000);
  d.setEnabled(true); d.record({kind:"wake",outcome:"started"});
  const first=selectDiagnosticCopy(d.snapshot(),undefined,false);
  const native={epoch:"native-epoch-1",through:9};
  saveCopyCheckpoints(storage,"a",{application:first.cursor,native});
  const saved=readCopyCheckpoints(storage,"a"); assert.deepEqual(saved.native,native);
  d.clear(); d.record({kind:"chat",outcome:"started"});
  const next=selectDiagnosticCopy(d.snapshot(),saved.application,true);
  assert.equal(next.reset,true); assert.equal(next.events.length,1);
  resetCopyCheckpoints(storage,"a"); assert.deepEqual(readCopyCheckpoints(storage,"a"),{});
});

test("legacy retained records acquire stable sequences without copying private fields",()=>{
  const storage=memoryStorage(), d=createSkarDiagnostics(storage,"a",()=>1000);
  d.setEnabled(true);
  storage.setItem("karma-skar-diagnostics-events:a",JSON.stringify([{at:1000,kind:"wake",outcome:"started",transcript:"private"}]));
  const first=d.snapshot(), second=d.snapshot(); assert.deepEqual(first,second);
  assert.equal(first.events[0].sequence,1); assert.equal(JSON.stringify(first).includes("private"),false);
  assert.equal(selectDiagnosticCopy(second,first,true).events.length,0);
});

test("expiry and clock reversal do not silently reuse copied sequence IDs",()=>{
  const storage=memoryStorage(); let now=1000;
  const d=createSkarDiagnostics(storage,"a",()=>now); d.setEnabled(true);
  d.record({kind:"wake",outcome:"started"});
  const first=selectDiagnosticCopy(d.snapshot(),undefined,true);
  d.record({kind:"wake",outcome:"started"});
  now+=SKAR_DIAGNOSTIC_RETENTION_MS+1;
  const next=selectDiagnosticCopy(d.snapshot(),first.cursor,true); assert.equal(next.missing,1); assert.equal(next.events.length,0);
  d.record({kind:"wake",outcome:"started"}); assert.equal(d.snapshot().events[0].sequence,3);
});

test("corrupt local journal recovers with a new generation",()=>{
  const storage=memoryStorage(),d=createSkarDiagnostics(storage,"a",()=>1000);d.setEnabled(true);
  d.record({kind:"wake",outcome:"started"});const first=d.snapshot();
  storage.setItem("karma-skar-diagnostics-events:a","invalid json");
  d.record({kind:"chat",outcome:"started"});
  const next=selectDiagnosticCopy(d.snapshot(),first,true);assert.equal(next.reset,true);assert.equal(next.events.length,1);
});


test("assistant failure diagnostics preserve exact safe issue classes, not payloads", () => {
  const storage = memoryStorage();
  const d = createSkarDiagnostics(storage, "account", () => 1000);
  d.record({kind:"chat",outcome:"failed",assistantIssue:"invalid-tool-json"});
  assert.deepEqual(d.read(), []);
  d.setEnabled(true);
  d.record({kind:"chat",outcome:"failed",code:"provider",assistantIssue:"invalid-tool-json",reply:"private text"});
  d.record({kind:"chat",outcome:"failed",code:"provider",assistantIssue:"invalid-action-plan"});
  d.record({kind:"chat",outcome:"failed",assistantIssue:"private provider output"});
  d.record({kind:"chat",outcome:"succeeded",assistantIssue:"invalid-tool-json"});
  d.record({kind:"api",outcome:"failed",assistantIssue:"invalid-tool-json"});
  assert.deepEqual(d.read().map(event => event.assistantIssue), ["invalid-tool-json","invalid-action-plan",undefined,undefined,undefined]);
  assert.deepEqual(d.snapshot().events.map(event => event.assistantIssue), ["invalid-tool-json","invalid-action-plan",undefined,undefined,undefined]);
  assert.equal(JSON.stringify(d.snapshot()).includes("private"), false);
  assert.deepEqual(createSkarDiagnostics(storage,"other",()=>1000).read(), []);
});


test("assistant diagnostic profile metadata is enum-only and cannot store provider payloads", () => {
  const d = createSkarDiagnostics(memoryStorage(), "account", () => 1000);
  d.setEnabled(true);
  d.record({kind:"chat",outcome:"failed",assistantIssue:"invalid-action-plan",assistantProvider:"sarvam",assistantPlanner:"legacy",model:"private"});
  d.record({kind:"chat",outcome:"succeeded",assistantProvider:"openrouter",assistantPlanner:"legacy"});
  d.record({kind:"chat",outcome:"failed",assistantProvider:"private credential",assistantPlanner:"private model"});
  d.record({kind:"api",outcome:"failed",assistantProvider:"sarvam",assistantPlanner:"legacy"});
  assert.deepEqual(d.read().map(e=>[e.assistantProvider,e.assistantPlanner]), [["sarvam","legacy"],["openrouter","legacy"],[undefined,undefined],[undefined,undefined]]);
  assert.equal(JSON.stringify(d.snapshot()).includes("private"), false);
});
