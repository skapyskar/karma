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
  const memory = "/api/assistant/memory";
  await ok(memory, "PATCH", { enabled: true });
  await race(memory, "PATCH", { enabled: false });
  assert.equal((await pool.query('SELECT "memoryEnabled" FROM "AssistantSettings" WHERE "userId"=$1',[uid])).rows[0].memoryEnabled,true);
  const saved = (await ok(memory,"POST",{ content:"I study after 10 AM",scope:"schedule" },201)).memory;
  await race(memory,"POST",{ content:"I prefer quiet mornings",scope:"general" });
  assert.equal(Number((await pool.query('SELECT count(*) AS n FROM "AssistantMemory" WHERE "userId"=$1',[uid])).rows[0].n),1);
  assert.equal((await pool.query('SELECT content FROM "AssistantMemory" WHERE id=$1',[saved.id])).rows[0].content,"I study after 10 AM");
  const rules = "/api/assistant/rules";
  const definition = {name:"Focus wrap-up",triggerType:"FOCUS_ENDED",notificationTitle:"Done",notificationBody:"Review tasks",timeZone:"UTC",maxPerDay:1};
  const rule = (await ok(rules,"POST",{confirmed:true,definition},201)).rule;
  await race(rules,"POST",{confirmed:true,definition:{...definition,name:"Stale rule"}});
  assert.equal(Number((await pool.query('SELECT count(*) AS n FROM "AssistantRule" WHERE "userId"=$1',[uid])).rows[0].n),1);
  await race(rules,"PATCH",{id:rule.id,expectedVersion:rule.version,enabled:false});
  assert.equal((await pool.query('SELECT enabled FROM "AssistantRule" WHERE id=$1',[rule.id])).rows[0].enabled,true);
  const routines = "/api/assistant/routines";
  const routine = (await ok(routines,"POST",{name:"Read then review",confirmed:true,steps:[{capabilityId:"tasks.create",input:{title:"Read notes"}}]},201)).routine;
  await race(routines,"DELETE",{id:routine.id,expectedVersion:routine.version,confirmed:true});
  assert.equal((await pool.query('SELECT "deletedAt" FROM "AssistantRoutine" WHERE id=$1',[routine.id])).rows[0].deletedAt,null);
  const reminders = "/api/assistant/reminders";
  const details = {clientRequestId:randomUUID(),title:"Review notes",scheduledAt:new Date(Date.now()+3600000).toISOString(),timeZone:"UTC"};
  const reminder = (await ok(reminders,"POST",details,201)).reminder;
  await race(reminders,"POST",{...details,clientRequestId:randomUUID(),title:"Stale reminder"});
  assert.equal(Number((await pool.query('SELECT count(*) AS n FROM "Reminder" WHERE "userId"=$1',[uid])).rows[0].n),1);
  const deviceId = randomUUID();
  const receipt = {deviceId,notificationId:123,status:"scheduled"};
  await ok(`${reminders}/${reminder.id}/delivery`,"POST",receipt);
  await race(`${reminders}/${reminder.id}/delivery`,"POST",{...receipt,status:"failed"});
  assert.equal((await pool.query('SELECT status FROM "ReminderDelivery" WHERE "reminderId"=$1 AND "deviceId"=$2',[reminder.id,deviceId])).rows[0].status,"scheduled");
  console.log("PASS: seven assistant CRUD handoff races fenced; memory, rules, routine and reminder state retained");
} finally { await pool.end(); }
