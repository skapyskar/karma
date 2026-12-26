// Run only against the disposable karma_test DB; synthetic OAuth proof, not a live provider login.
import assert from "node:assert/strict";
import { randomUUID, randomBytes, createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createJiti } from "./prisma-jiti.mjs";
import { Pool } from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import bcrypt from "bcryptjs";

const url = new URL(process.env.KARMA_TEST_DATABASE_URL ?? "");
assert.ok(["127.0.0.1", "localhost"].includes(url.hostname) && url.pathname === "/karma_test",
  "Integration test requires the disposable local karma_test database.");
assert.ok(["postgres:", "postgresql:"].includes(url.protocol));
const jiti = createJiti(import.meta.url, { alias: {
  "@/lib/api": fileURLToPath(new URL("./fixtures/routine-auth.ts", import.meta.url)),
  "@": fileURLToPath(new URL("../src", import.meta.url)),
} });
const { PrismaClient } = await jiti.import("../prisma/generated/client.ts");
const pool = new Pool({ connectionString: url.href });
const db = new PrismaClient({ adapter: new PrismaPg(pool) });
globalThis.prisma = db;
const id = randomUUID().replaceAll("-", "").slice(0, 12);
const user = await db.user.create({ data: { email: `${id}@example.invalid`, coins: 0 } });
globalThis.routineTestUser = user;
const req = (body) => new Request("http://localhost/test", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const token = randomBytes(32).toString("hex");
const otherToken = randomBytes(32).toString("hex");
const expires = new Date(Date.now() + 600_000);
try {
  const { POST: enroll, GET: profile } = await jiti.import("../src/app/api/auth/complete-profile/route.ts");
  const { NextRequest } = await jiti.import("next/server");
  const { SESSION_COOKIE_NAME } = await jiti.import("../src/lib/auth-session.ts");
  const { writeOAuthProfileProof, readOAuthProfileProof } = await jiti.import("../src/lib/oauthProfileProof.ts");
  const { ensureOAuthUsername } = await jiti.import("../src/lib/accountUsername.ts");
  const { issueMobileCode, exchangeMobileCode } = await jiti.import("../src/lib/mobile-auth.ts");
  const profileReq = (body, sessionToken = token, account = user.id) => new NextRequest("http://localhost/test", { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json", "X-Karma-Account": account, cookie: `${SESSION_COOKIE_NAME}=${sessionToken}` }, ...(body ? { body: JSON.stringify(body) } : {}) });
  await db.session.createMany({ data: [{ userId: user.id, sessionToken: token, expires }, { userId: user.id, sessionToken: otherToken, expires }] });
  await db.account.create({ data: { userId: user.id, type: "oauth", provider: "google", providerAccountId: id } });
  const names = await Promise.all([ensureOAuthUsername(user.id), ensureOAuthUsername(user.id)]);
  assert.equal(names[0], names[1]);
  globalThis.routineTestUser = await db.user.findUniqueOrThrow({ where: { id: user.id } });
  const initial = { username: `r${id}a`, password: "Valid!passA1" };
  assert.equal((await enroll(profileReq(initial))).status, 403);
  await writeOAuthProfileProof(db, user.id, token, new Date(Date.now()-1000));
  assert.equal(await readOAuthProfileProof(db, user.id, token), null);
  await writeOAuthProfileProof(db, user.id, token, expires);
  assert.equal((await profile(profileReq(null, token, "wrong-account"))).status, 403);
  assert.equal((await (await profile(profileReq(null))).json()).recentOAuth, true);
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const code = await issueMobileCode(user.id, challenge, token);
  assert.equal(await readOAuthProfileProof(db, user.id, token), null);
  assert.equal(await exchangeMobileCode(code, randomBytes(32).toString("base64url")), null);
  const mobile = await exchangeMobileCode(code, verifier);
  assert.ok(mobile);
  const mobileToken = mobile.cookies.get(SESSION_COOKIE_NAME).value;
  assert.equal((await readOAuthProfileProof(db, user.id, mobileToken)).expires.getTime(), expires.getTime());
  assert.equal(await exchangeMobileCode(code, verifier), null);
  const credentials = [initial, { username: `r${id}b`, password: "Valid!passB2" }];
  const results = await Promise.all(credentials.map(body => enroll(profileReq(body, mobileToken))));
  assert.equal(results.filter(r => r.status === 200).length, 1);
  assert.ok(results.every(r => [200,403,409].includes(r.status)));
  const winner = credentials[results.findIndex(r => r.status === 200)];
  const stored = await db.user.findUniqueOrThrow({ where: { id: user.id } });
  assert.equal(stored.username, winner.username);
  assert.ok(await bcrypt.compare(winner.password, stored.password));
  assert.equal(await db.session.count({ where: { userId: user.id } }), 1);
  assert.equal(await readOAuthProfileProof(db, user.id, mobileToken), null);
  globalThis.routineTestUser = stored;
  const changed = { username: `r${id}c`, password: "Other!pass3" };
  assert.equal((await enroll(profileReq(changed, mobileToken))).status, 403);
  assert.equal((await enroll(profileReq({ ...changed, currentPassword: "wrong" }, mobileToken))).status, 403);
  assert.equal((await enroll(profileReq({ ...changed, currentPassword: winner.password }, mobileToken))).status, 200);
  const updated = await db.user.findUniqueOrThrow({ where: { id: user.id } });
  assert.equal(updated.username, changed.username);
  assert.ok(await bcrypt.compare(changed.password, updated.password));
  assert.ok(!await bcrypt.compare(winner.password, updated.password));
  globalThis.routineTestUser = updated;
  console.log("PASS: OAuth username allocation, fresh-session proof transfer, atomic enrollment, current-password verification and session revocation");

  const { POST: createFam } = await jiti.import("../src/app/api/fam/create/route.ts");
  for (let i = 0; i < 2; i++) assert.equal((await createFam(req({ name: `Release QA ${i}` }))).status, 200);
  const freeRace = await Promise.all([createFam(req({ name: "Release QA A" })), createFam(req({ name: "Release QA B" }))]);
  assert.deepEqual(freeRace.map(r => r.status).sort(), [200, 402]);
  assert.equal(await db.fam.count({ where: { ownerId: user.id } }), 3);
  await db.user.update({ where: { id: user.id }, data: { coins: 250 } });
  const paidRace = await Promise.all([createFam(req({ name: "Release QA C" })), createFam(req({ name: "Release QA D" }))]);
  assert.deepEqual(paidRace.map(r => r.status).sort(), [200, 402]);
  assert.equal(await db.fam.count({ where: { ownerId: user.id } }), 4);
  assert.equal((await db.user.findUniqueOrThrow({ where: { id: user.id } })).coins, 0);
  assert.equal(await db.famMembership.count({ where: { userId: user.id, role: "OWNER" } }), 4);
  console.log("PASS: concurrent Fam creation preserves free quota, coin balance and owner membership");
} finally {
  await db.verificationToken.deleteMany({ where: { OR: [{ identifier: `profile-oauth:${user.id}` }, { identifier: { startsWith: "android:", endsWith: `:${user.id}` } }, { identifier: { startsWith: "android:", contains: `:${user.id}:oauth:` } }] } });
  await db.fam.deleteMany({ where: { ownerId: user.id } });
  await db.user.delete({ where: { id: user.id } });
  await db.$disconnect();
  await pool.end();
}
