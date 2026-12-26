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
    for (let i=0; i<50 && !waiting; i++) {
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
  const sessions = "/api/assistant/sessions";
  const consent = await ok(sessions, "PATCH", { enabled: true, consentVersion: null });
  const session = { id: randomUUID(), starred: false, updatedAt: new Date().toISOString(), messages: [{ role: "user", text: "Test transcript" }] };
  const upload = { consentVersion: consent.consentVersion, sessions: [session], baseRevisions: {} };
  await ok(sessions, "PUT", upload);
  await race(sessions, "PATCH", { enabled: false, consentVersion: consent.consentVersion });
  const retained = await ok(sessions, "GET");
  assert.equal(retained.enabled, true);
  assert.equal(retained.sessions.length, 1);
  const second = { ...session, id: randomUUID() };
  await race(sessions, "PUT", { ...upload, sessions: [second] });
  assert.equal((await ok(sessions, "GET")).sessions.length, 1);
  const availability = "/api/assistant/availability";
  const profile = { version: 1, timeZone: "UTC", weeklyWindows: [], dateOverrides: [] };
  await ok(availability, "PUT", { profile });
  await race(availability, "PUT", { profile: { ...profile, weeklyWindows: [{ days: [1], start: "09:00", end: "10:00" }] } });
  assert.deepEqual((await ok(availability, "GET")).profile, profile);
  const connection = "/api/assistant/connection";
  // Synthetic credential never used for network calls. Test only local settings mutations.
  await pool.query('INSERT INTO "AssistantConnection" ("userId", model, "encryptedKey") VALUES ($1,$2,$3)', [uid,"test/initial","test-placeholder"]);
  await ok(connection, "PUT", { model: "test/initial" });
  await race(connection, "PUT", { model: "test/stale" });
  assert.equal((await ok(connection, "GET")).model, "test/initial");
  await ok(connection, "PATCH", { enabled: true });
  await race(connection, "PATCH", { enabled: false });
  assert.equal((await ok(connection, "GET")).enabled, true);
  await ok(connection, "DELETE");
  await pool.query('INSERT INTO "AssistantConnection" ("userId", model, "encryptedKey") VALUES ($1,$2,$3)', [uid,"test/initial","test-placeholder"]);
  await ok(connection, "PATCH", { enabled: true });
  await race(connection, "DELETE");
  const live = await ok(connection, "GET");
  assert.equal(live.connected, true); assert.equal(live.enabled, true);
  const credentials = "/api/auth/complete-profile";
  await ok(credentials, "POST", { username, currentPassword: password });
  await race(credentials, "POST", { username: name(), currentPassword: password });
  assert.equal((await ok(credentials, "GET")).username, username);
  console.log("PASS: seven stale settings writes fenced; chat consent and transcript retained, availability unchanged, AI connection retained, credentials unchanged");
} finally { await pool.end(); }
