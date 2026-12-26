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
const pool = new Pool({ connectionString: db.href });
const key = () => randomBytes(32).toString("hex");
const name = () => "cfg_" + randomBytes(5).toString("hex");
const password = "Gt!9" + randomBytes(12).toString("hex");
const username = name();
const signup = await fetch(new URL("/api/auth/signup", origin), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username, password }) });
assert.ok(signup.ok);
const uid = (await signup.json()).userId;
const cookie = signup.headers.getSetCookie().map(s => s.split(";", 1)[0]).join("; ");
async function request(path, method, body, proof) {
  const headers = { Cookie: cookie, "X-Karma-Account": uid, "Content-Type": "application/json" };
  if (proof) { headers["X-Karma-Device-Key"] = proof.holderKey; headers["X-Karma-Lease"] = proof.leaseId; }
  const response = await fetch(new URL(path, origin), { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: response.status, data: await response.json() };
}
const control = body => request("/api/session/active-device", "POST", body);
let kind = "web", proof;
async function acquire() {
  const holderKey = key();
  const r = await control({ action: "acquire", kind, holderKey });
  assert.equal(r.status, 200, "acquire ownership");
  proof = { holderKey, leaseId: r.data.leaseId };
}
async function ok(path, method, body) {
  const r = await request(path, method, body, proof);
  assert.equal(r.status, 200, `${method} ${path}`);
  return r.data;
}
async function race(path, method, body) {
  const blocker = await pool.connect();
  const observer = await pool.connect();
  let pending;
  try {
    const pid = (await blocker.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
    await blocker.query("BEGIN");
    await blocker.query('SELECT id FROM "User" WHERE id=$1 FOR NO KEY UPDATE', [uid]);
    pending = request(path, method, body, proof);
    // Autocommit observer: never reuse the blocker's statistics snapshot.
    let waiting = false;
    for (let i=0; i<100 && !waiting; i++) {
      const r = await observer.query(`SELECT EXISTS (SELECT 1 FROM pg_stat_activity
        WHERE $1 = ANY(pg_blocking_pids(pid)) AND query LIKE '%FROM "User"%FOR UPDATE%') AS waiting`, [pid]);
      waiting = r.rows[0].waiting;
      if (!waiting) await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.ok(waiting, `${method} ${path}: request must wait inside the account transaction`);
    assert.equal((await control({ action: "release", ...proof })).status, 200);
    kind = kind === "web" ? "android" : "web";
    await acquire();
  } finally { await blocker.query("ROLLBACK"); blocker.release(); observer.release(); }
  const reply = await pending;
  assert.equal(reply.status, 409, `${method} ${path}: stale request`);
  assert.equal(reply.data.code, "LEASE_LOST");
}
try {
  await acquire();
  const { fam } = await ok("/api/fam/create", "POST", { name: "Lease test Fam" });
  const famId = fam.id;
  const famPath = `/api/fam/${famId}`;
  const count = async (sql, args) => Number((await pool.query(sql,args)).rows[0].n);
  await race("/api/fam/create", "POST", { name: "Stale Fam" });
  assert.equal(await count('SELECT count(*) AS n FROM "Fam" WHERE "ownerId"=$1',[uid]),1);
  const { invite } = await ok("/api/fam/invite", "POST", { famId });
  await race("/api/fam/invite", "POST", { famId });
  assert.equal(await count('SELECT count(*) AS n FROM "FamInvite" WHERE "famId"=$1',[famId]),1);
  // Warm the DELETE handler without changing any records.
  assert.equal((await request("/api/fam/invite", "DELETE", { inviteId: "invalid" }, proof)).status,400);
  await race("/api/fam/invite", "DELETE", { inviteId: invite.id });
  assert.equal(await count('SELECT count(*) AS n FROM "FamInvite" WHERE id=$1',[invite.id]),1);
  const { goal } = await ok(`${famPath}/goals`, "POST", { description: "Goal", targetValue: 100 });
  await race(`${famPath}/goals`, "POST", { description: "Stale goal", targetValue: 100 });
  assert.equal(await count('SELECT count(*) AS n FROM "FamGoal" WHERE "famId"=$1',[famId]),1);
  const votePath = `/api/fam/goals/${goal.id}/vote`;
  // Warm the route with a nonexistent goal, then exercise the real row.
  assert.equal((await request("/api/fam/goals/nonexistent/vote", "POST", { approve: true }, proof)).status,404);
  await race(votePath, "POST", { approve: true });
  assert.equal(await count('SELECT count(*) AS n FROM "FamGoalVote" WHERE "goalId"=$1',[goal.id]),0);
  await ok(votePath,"POST",{ approve:true });
  const contributePath = `/api/fam/goals/${goal.id}/contribute`;
  await ok(contributePath,"POST",{ amount:1, operationId:randomUUID() });
  const operationId = randomUUID();
  await race(contributePath,"POST",{ amount:2, operationId });
  assert.equal((await pool.query('SELECT "currentValue" FROM "FamGoal" WHERE id=$1',[goal.id])).rows[0].currentValue,1);
  assert.equal(await count('SELECT count(*) AS n FROM "AssistantActionLog" WHERE "userId"=$1 AND "operationId"=$2',[uid,operationId]),0);
  const contribution = await ok(contributePath,"POST",{ amount:2, operationId });
  assert.equal(contribution.currentValue,3);
  assert.equal((await ok(contributePath,"POST",{ amount:2, operationId })).replayed,true);
  assert.equal((await pool.query('SELECT "currentValue" FROM "FamGoal" WHERE id=$1',[goal.id])).rows[0].currentValue,3);
  // A missing Fam warms the delete route without altering the test Fam.
  assert.equal((await request("/api/fam/nonexistent/delete","DELETE",undefined,proof)).status,404);
  await race(`${famPath}/delete`,"DELETE",undefined);
  assert.equal(await count('SELECT count(*) AS n FROM "Fam" WHERE id=$1',[famId]),1);
  console.log("PASS: seven Fam handoff races fenced; creation, invitations, goal votes and contribution receipts retained; stale deletion rejected");
} finally { await pool.end(); }
