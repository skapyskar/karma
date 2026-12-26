import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { revisionInput, browserSessionRevisions, canWriteSession, reconcileRevision, parseSessionRevisions } from "../src/lib/assistant/sessionRevisions.ts";
const message = text => ({ role: "user", text });
const session = (...texts) => ({ id: "session-0001", starred: false, updatedAt: "2026-12-19T00:00:00.000Z", messages: texts.map(message) });
const rev = s => createHash("sha256").update(revisionInput(s)).digest("hex");
test("content revision is independent of clock and JSONB key ordering and agrees with browser digest", async () => {
  const a = session("hello");
  const b = { ...a, updatedAt: "2026-12-20T00:00:00Z", messages: [{ text: "hello", role: "user" }] };
  assert.equal(rev(a), rev(b));
  assert.equal((await browserSessionRevisions([a]))[a.id], rev(a));
  assert.notEqual(rev(a), rev(session("hello", "hello")));
});
test("compare-and-swap permits acknowledged edits and rejects competing writes without partial acceptance", () => {
  const original = session("hello"), a = session("hello", "A"), b = session("hello", "B");
  assert.equal(canWriteSession(original, a, rev(original), { [a.id]: rev(original) }), true);
  assert.equal(canWriteSession(a, b, rev(a), { [a.id]: rev(original) }), false);
  assert.equal(canWriteSession(a, a, rev(a), { [a.id]: rev(original) }), true);
  assert.equal(canWriteSession(undefined, a, undefined, { [a.id]: rev(original) }), false);
  assert.equal(canWriteSession(a, session("hello"), rev(a), { [a.id]: rev(a) }), true);
});
test("legacy clients cannot overwrite divergent history or delete existing messages", () => {
  const a = session("hello", "A"), b = session("hello", "B");
  assert.equal(canWriteSession(a,b,rev(a),null),false);
  assert.equal(canWriteSession(a,session("hello"),rev(a),null),false);
  assert.equal(canWriteSession(a,session("hello","A","B"),rev(a),null),true);
});
test("reconciliation distinguishes local edits, remote edits, divergent edits and server removals", () => {
  assert.equal(reconcileRevision("a","b","b"),"local");
  assert.equal(reconcileRevision("a","b","a"),"remote");
  assert.equal(reconcileRevision("a","b","c"),"conflict");
  assert.equal(reconcileRevision("a","b",undefined),"conflict");
  assert.equal(reconcileRevision("a",undefined,"a"),"local");
  assert.equal(reconcileRevision("a",undefined,"b"),"local");
  assert.equal(reconcileRevision("a",undefined,undefined),"local");
  assert.equal(reconcileRevision(undefined,"a",undefined),"remote");
});
test("revision maps reject invalid input and inherited properties", () => {
  assert.equal(parseSessionRevisions({ "session-0001": "bad" }),null);
  assert.equal(parseSessionRevisions([]),null);
  assert.deepEqual(parseSessionRevisions({ "session-0001": "a".repeat(64) }),{ "session-0001": "a".repeat(64) });
});

test('chat reconciliation content key ignores timestamp and list order but detects edits', async () => {
  const {chatSyncContentKey,equalSessionRevisions}=await import('../src/lib/assistant/sessionRevisions.ts');
  const a=session('hello'), b={...session('other'),id:'session-0002'};
  assert.equal(chatSyncContentKey([a,b]),chatSyncContentKey([b,{...a,updatedAt:'2026-12-21T00:00:00Z'}]));
  assert.notEqual(chatSyncContentKey([a,b]),chatSyncContentKey([session('changed'),b]));
  const revs=await browserSessionRevisions([a,b]);
  assert.equal(equalSessionRevisions(revs,await browserSessionRevisions([b,a])),true);
  assert.equal(equalSessionRevisions(revs,await browserSessionRevisions([a])),false);
});
