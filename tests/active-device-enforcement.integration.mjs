// Run only from the disposable test runner, with ownership enforcement enabled.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { Pool } from "pg";
const origin = new URL(process.env.KARMA_TEST_ORIGIN ?? "");
const db = new URL(process.env.KARMA_TEST_DATABASE_URL ?? "");
assert.equal(origin.protocol, "http:");
assert.equal(origin.hostname, "127.0.0.1");
assert.equal(db.hostname, "127.0.0.1");
assert.equal(db.pathname, "/karma_test");
assert.equal(process.env.KARMA_ENFORCE_ACTIVE_DEVICE, "1");
const key = () => randomBytes(32).toString("hex");
async function signup() {
  const res = await fetch(new URL("/api/auth/signup", origin), { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "fence_" + randomBytes(5).toString("hex"), password: "Gt!9" + randomBytes(12).toString("hex") }) });
  assert.ok(res.ok, `signup: HTTP ${res.status}`);
  const data = await res.json();
  return { id: data.userId, cookie: res.headers.getSetCookie().map(s => s.split(";", 1)[0]).join("; ") };
}
async function request(a, path, body, proof) {
  const headers = { Cookie: a.cookie, "X-Karma-Account": a.id, "Content-Type": "application/json" };
  if (proof) { headers["X-Karma-Device-Key"] = proof.holderKey; headers["X-Karma-Lease"] = proof.leaseId; }
  const res = await fetch(new URL(path, origin), { method: body === undefined ? "GET" : "POST", headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: res.status, data: await res.json() };
}
const a = await signup(), b = await signup();
const control = (account, body) => request(account, "/api/session/active-device", body);
const webKey = key(), androidKey = key();
const pull = "/api/sync/pull?after=0&initialize=1";
const push = "/api/sync/push";
const taskId = "local_" + randomUUID();
const batch = { mutations: [{ clientMutationId: randomUUID(), operation: "CREATE_TASK", entityType: "TASK", entityId: taskId,
  payload: { id: taskId, title: "Ownership fence integration", type: "BACKLOG" } }] };
assert.equal((await request(a, pull)).status, 409);
assert.equal((await request(a, push, batch)).status, 409);
const first = await control(a, { action: "acquire", kind: "web", holderKey: webKey });
assert.equal(first.status, 200);
const web = { holderKey: webKey, leaseId: first.data.leaseId };
assert.equal((await control(a, { action: "acquire", kind: "android", holderKey: androidKey })).status, 409);
assert.equal((await request(a, pull, undefined, web)).status, 200);
assert.equal((await request(b, pull, undefined, web)).status, 409);
assert.equal((await request(a, "/api/assistant/rules", undefined, { ...web, holderKey: androidKey })).status, 409);
const applied = await request(a, push, batch, web);
assert.equal(applied.status, 200);
assert.equal(applied.data.results[0].status, "APPLIED");
// Force a request to pass admission while the old owner is valid, then
// block it on the existing account transaction lock until ownership changes.
// NO KEY UPDATE permits the new lease's FK key-share lock during handoff.
const pool = new Pool({ connectionString: db.href });
const blocker = await pool.connect();
let second, late;
const lateId = "local_" + randomUUID();
try {
  await blocker.query("BEGIN");
  await blocker.query('SELECT id FROM "User" WHERE id = $1 FOR NO KEY UPDATE', [a.id]);
  late = request(a, push, { mutations: [{ clientMutationId: randomUUID(), operation: "CREATE_TASK", entityType: "TASK", entityId: lateId,
    payload: { id: lateId, title: "Stale request must not commit", type: "BACKLOG" } }] }, web);
  void late.catch(() => {}); // Await the original promise after releasing the blocker.
  // Poll from a separate autocommit connection. pg_stat_activity snapshots
  // can be retained for the lifetime of the blocker's open transaction.
  // Require this specific blocker, not an unrelated lock anywhere in the DB.
  const blockerPid = (await blocker.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
  let waiting = false;
  const deadline = Date.now() + 3000;
  while (!waiting && Date.now() < deadline) {
    const r = await pool.query(`SELECT EXISTS (SELECT 1 FROM pg_stat_activity
      WHERE $1 = ANY(pg_blocking_pids(pid)) AND wait_event_type = 'Lock'
      AND query ILIKE '%"User"%FOR UPDATE%') AS waiting`, [blockerPid]);
    waiting = r.rows[0].waiting;
    if (!waiting) await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.ok(waiting, "old request must be waiting inside task transaction");
  assert.equal((await control(a, { action: "release", ...web })).status, 200);
  second = await control(a, { action: "acquire", kind: "android", holderKey: androidKey });
  assert.equal(second.status, 200);
} finally {
  await blocker.query("ROLLBACK");
  blocker.release();
  await pool.end();
}
const lateReply = await late;
assert.equal(lateReply.status, 409);
assert.equal(lateReply.data.code, "LEASE_LOST");
const android = { holderKey: androidKey, leaseId: second.data.leaseId };
assert.equal((await request(a, push, batch, web)).status, 409);
assert.equal((await request(a, "/api/tasks/create", { title: "Denied", type: "BACKLOG" }, web)).status, 409);
assert.equal((await request(a, "/api/assistant/rules", undefined, web)).status, 409);
const replay = await request(a, push, batch, android);
assert.equal(replay.status, 200);
assert.equal(replay.data.results[0].status, "APPLIED");
const final = await request(a, pull, undefined, android);
assert.equal(final.status, 200);
assert.equal(final.data.tasks.filter(t => t.id === taskId).length, 1);
assert.equal(final.data.tasks.some(t => t.id === lateId), false);
assert.equal((await request(a, "/api/auth/mobile-logout", {})).status, 200);
console.log("PASS: enforced API admission, owner-only push, account isolation, stale task and assistant rejection, in-flight task fencing, idempotent replay, logout escape");
