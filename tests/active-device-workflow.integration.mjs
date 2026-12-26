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
assert.ok(signup.ok, `Workflow fixture signup: HTTP ${signup.status}`);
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
async function ok(path, method, body, status = 200) {
  const r = await request(path, method, body, proof);
  assert.equal(r.status, status, `${method} ${path}`);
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
  const count = async (sql, args) => Number((await pool.query(sql,args)).rows[0].n);
  const fixture = async (ageSeconds=0) => {
    const id = randomUUID(), requestId = randomUUID();
    await pool.query(`INSERT INTO "AssistantWorkflow" (id,"userId","requestId","inputFingerprint",status,"updatedAt")
      VALUES ($1,$2,$3,$4,'EXECUTING',now()-($5::integer * interval '1 second'))`,[id,uid,requestId,"a".repeat(64),ageSeconds]);
    return { id, requestId };
  };
  const cancel = "/api/assistant/workflow/cancel";
  const first = await fixture();
  assert.equal((await request(cancel,"POST",{requestId:"not-found"},proof)).status,404);
  await race(cancel,"POST",{requestId:first.requestId});
  assert.equal((await pool.query('SELECT status FROM "AssistantWorkflow" WHERE id=$1',[first.id])).rows[0].status,"EXECUTING");
  assert.equal(await count('SELECT count(*) AS n FROM "AssistantWorkflowEvent" WHERE "workflowId"=$1',[first.id]),0);
  assert.equal((await ok(cancel,"POST",{requestId:first.requestId})).status,"CANCELLED");
  const stalled = await fixture(120), step = randomUUID();
  await pool.query(`INSERT INTO "AssistantWorkflowStep" (id,"workflowId",ordinal,"capabilityId","inputFingerprint",state,"updatedAt")
    VALUES ($1,$2,0,'tasks.create',$3,'RUNNING',now())`,[step,stalled.id,"b".repeat(64)]);
  await ok(`/api/assistant/workflow?requestId=${first.requestId}`,"GET");
  await race(`/api/assistant/workflow?requestId=${stalled.requestId}`,"GET");
  assert.equal((await pool.query('SELECT state FROM "AssistantWorkflowStep" WHERE id=$1',[step])).rows[0].state,"RUNNING");
  assert.equal(await count('SELECT count(*) AS n FROM "AssistantWorkflowEvent" WHERE "workflowId"=$1',[stalled.id]),0);
  await ok(`/api/assistant/workflow?requestId=${stalled.requestId}`,"GET");
  assert.equal((await pool.query('SELECT state FROM "AssistantWorkflowStep" WHERE id=$1',[step])).rows[0].state,"OUTCOME_UNKNOWN");
  const quality = "/api/assistant/quality";
  const counts = [{kind:"wake",outcome:"succeeded",code:"none",count:1}];
  await ok(quality,"DELETE");
  await ok(quality,"POST",{consent:true,counts},201);
  await race(quality,"POST",{consent:true,counts:[{...counts[0],count:2}]});
  assert.deepEqual((await pool.query('SELECT counts FROM "AssistantQualityReport" WHERE "userId"=$1',[uid])).rows[0].counts,counts);
  await race(quality,"DELETE");
  assert.equal(await count('SELECT count(*) AS n FROM "AssistantQualityReport" WHERE "userId"=$1',[uid]),1);
  const routine = (await ok("/api/assistant/routines","POST",{name:"Lease test routine",confirmed:true,steps:[{capabilityId:"tasks.create",input:{title:"Workflow fence task"}}]},201)).routine;
  const runPath = `/api/assistant/routines/${routine.id}/run`;
  const body = {requestId:randomUUID(),expectedVersion:routine.version,confirmed:true};
  assert.equal((await request(runPath,"POST",{...body,expectedVersion:routine.version+1},proof)).status,409);
  await race(runPath,"POST",body);
  assert.equal(await count('SELECT count(*) AS n FROM "AssistantRoutineRun" WHERE "userId"=$1',[uid]),0);
  assert.equal(await count('SELECT count(*) AS n FROM "Task" WHERE "userId"=$1 AND title=$2',[uid,"Workflow fence task"]),0);
  assert.equal(await count('SELECT count(*) AS n FROM "AssistantWorkflow" WHERE "userId"=$1 AND "requestId"=$2',[uid,`routine-${routine.id.slice(0,16)}-${body.requestId}`]),0);
  await ok(runPath,"POST",body);
  assert.equal(await count('SELECT count(*) AS n FROM "Task" WHERE "userId"=$1 AND title=$2',[uid,"Workflow fence task"]),1);
  await ok(runPath,"POST",body);
  assert.equal(await count('SELECT count(*) AS n FROM "Task" WHERE "userId"=$1 AND title=$2',[uid,"Workflow fence task"]),1);
  console.log("PASS: five workflow handoff races fenced; cancellation, reconciliation, quality reports and routine start protected; new owner recovery and routine replay verified");
} finally { await pool.end(); }
