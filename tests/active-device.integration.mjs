// Only run against the isolated local fixture started by check-rc4-active-device.sh.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
const origin = new URL(process.env.KARMA_TEST_ORIGIN ?? "");
const db = new URL(process.env.KARMA_TEST_DATABASE_URL ?? "");
const cid = process.env.KARMA_LEASE_TEST_CONTAINER ?? "";
assert.equal(origin.hostname, "127.0.0.1");
assert.equal(origin.protocol, "http:");
assert.equal(db.hostname, "127.0.0.1");
assert.equal(db.pathname, "/karma_test");
assert.match(cid, /^[a-f0-9]{64}$/);
assert.match(execFileSync("docker", ["inspect", "--format", "{{.Config.Image}}", cid], { encoding: "utf8" }).trim(), /^postgres:16$/);
const key = () => randomBytes(32).toString("hex");
async function signup() {
  const username = "lease_" + randomBytes(6).toString("hex");
  const res = await fetch(new URL("/api/auth/signup", origin), { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password: "Gt!9" + randomBytes(12).toString("hex") }) });
  assert.ok(res.ok, `isolated signup failed (HTTP ${res.status})`);
  const json = await res.json();
  assert.equal(typeof json.userId, "string");
  const cookie = res.headers.getSetCookie().map(s => s.split(";", 1)[0]).join("; ");
  assert.ok(cookie, "signup must issue a session cookie");
  return { userId: json.userId, cookie };
}
async function call(account, body, userId = account?.userId) {
  const headers = { "Content-Type": "application/json" };
  if (account) headers.Cookie = account.cookie;
  if (userId) headers["X-Karma-Account"] = userId;
  const res = await fetch(new URL("/api/session/active-device", origin), { method: "POST", headers, body: JSON.stringify(body) });
  const data = await res.json();
  return { status: res.status, data };
}
const a = await signup();
const b = await signup();
function journalRevision() {
  return execFileSync("docker", ["exec", "-i", cid, "psql", "-U", "postgres", "-d", "karma_test", "-At", "-v", "ON_ERROR_STOP=1", "-v", `user_id=${a.userId}`], {
    input: `SELECT COALESCE((SELECT "revision" FROM "SyncChangeClock" WHERE "userId" = :'user_id'), 0);\n`, encoding: "utf8"
  }).trim();
}
const beforeRevision = journalRevision();
const android = { action: "acquire", kind: "android", holderKey: key() };
const web = { action: "acquire", kind: "web", holderKey: key() };
assert.equal((await call(null, android)).status, 401);
assert.equal((await call(a, android, b.userId)).status, 403);
assert.equal((await call(a, { ...android, holderKey: "invalid" })).status, 400);
const attempts = await Promise.all([call(a, android), call(a, web)]);
assert.deepEqual(attempts.map(r => r.status).sort(), [200, 409]);
const winnerIndex = attempts.findIndex(r => r.status === 200);
const winner = [android, web][winnerIndex];
const loser = [android, web][1 - winnerIndex];
const lease = attempts[winnerIndex].data;
const denied = attempts[1 - winnerIndex].data;
assert.equal(denied.activeDevice, winner.kind);
assert.equal(denied.leaseId, undefined);
assert.equal(denied.holderKey, undefined);
assert.equal((await call(a, winner)).data.leaseId, lease.leaseId, "same owner refresh preserves fence");
assert.equal((await call(a, loser)).status, 409);
const renew = { action: "renew", holderKey: winner.holderKey, leaseId: lease.leaseId };
assert.equal((await call(b, renew)).status, 409);
assert.equal((await call(a, { ...renew, holderKey: loser.holderKey })).status, 409);
assert.equal((await call(a, renew)).status, 200);
assert.equal((await call(b, { ...winner, holderKey: key() })).status, 200, "different account independent");
assert.equal((await call(a, { ...renew, action: "release" })).status, 200);
const next = await call(a, loser);
assert.equal(next.status, 200);
assert.notEqual(next.data.leaseId, lease.leaseId);
assert.equal((await call(a, renew)).status, 409);
assert.equal((await call(a, { ...renew, action: "release" })).status, 409);
// Force expiry only in the disposable container, avoiding a 90s sleep.
execFileSync("docker", ["exec", "-i", cid, "psql", "-U", "postgres", "-d", "karma_test", "-v", "ON_ERROR_STOP=1", "-v", `user_id=${a.userId}`], {
  input: `UPDATE "ActiveDeviceLease" SET "expiresAt" = clock_timestamp() - interval '1 second' WHERE "userId" = :'user_id';
`, stdio: ["pipe", "pipe", "pipe"]
});
const expired = { action: "renew", holderKey: loser.holderKey, leaseId: next.data.leaseId };
assert.equal((await call(a, expired)).status, 409);
const again = await call(a, loser);
assert.equal(again.status, 200);
assert.notEqual(again.data.leaseId, expired.leaseId, "reacquisition must rotate fence even for same holder");
assert.equal((await call(a, expired)).status, 409);
assert.equal((await call(a, { ...expired, action: "release" })).status, 409);
assert.equal((await call(a, winner)).status, 409);
assert.equal(journalRevision(), beforeRevision, "lease operations must not advance the account sync journal");
console.log("PASS: active-device endpoint auth, concurrent acquisition, renewal, account isolation, release, expiry, stale-fence rejection and unchanged sync journal");
