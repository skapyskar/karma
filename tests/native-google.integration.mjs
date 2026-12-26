import assert from "node:assert/strict";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { OAuth2Client } from "google-auth-library";
import { Pool } from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import { createJiti } from "./prisma-jiti.mjs";

const url = new URL(process.env.KARMA_TEST_DATABASE_URL ?? "");
assert.ok(url.hostname === "127.0.0.1" && url.pathname === "/karma_test");
const jiti = createJiti(import.meta.url, { alias: { "@": fileURLToPath(new URL("../src", import.meta.url)) } });
const { PrismaClient } = await jiti.import("../prisma/generated/client.ts");
const pool = new Pool({ connectionString: url.href });
const db = globalThis.prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
const audience = process.env.GOOGLE_CLIENT_ID = "123456-disposable.apps.googleusercontent.com";
const original = OAuth2Client.prototype.verifyIdToken;
const sub = randomUUID();
const email = sub + "@example.invalid";
const verifier = randomBytes(32).toString("base64url");
const challenge = createHash("sha256").update(verifier).digest("base64url");
const claims = { sub, email, email_verified: true, aud: audience, iss: "https://accounts.google.com",
  exp: Math.floor(Date.now()/1000)+300, name: "Sample" };
OAuth2Client.prototype.verifyIdToken = async options => {
  assert.equal(options.audience, audience);
  assert.equal(options.idToken, "synthetic");
  return { getPayload: () => claims };
};
const users = [];
try {
  const { POST } = await jiti.import("../src/app/api/auth/mobile-exchange/route.ts");
  const post = body => POST(new Request("http://localhost/api/auth/mobile-exchange", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  }));
  const begin = async () => {
    const response = await post({ mode: "native-google-challenge", challenge });
    assert.equal(response.status, 200);
    claims.nonce = (await response.json()).nonce;
  };
  const exchange = (proof = verifier) => post({ mode: "native-google-exchange", idToken: "synthetic", verifier: proof });
  const legacy = await db.user.create({ data: { email: email.toUpperCase(), name: "Legacy", xp: 123,
    accounts: { create: { provider: "google", providerAccountId: sub, type: "oauth" } } } });
  users.push(legacy.id);
  await begin();
  assert.equal((await exchange(randomBytes(32).toString("base64url"))).status, 401);
  const responses = await Promise.all([exchange(), exchange()]);
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 401]);
  const success = responses.find(r => r.ok);
  assert.equal((await success.json()).userId, legacy.id);
  assert.match(success.headers.get("set-cookie"), /HttpOnly/i);
  assert.equal((await exchange()).status, 401);
  if (process.env.KARMA_TEST_REALTIME_AUTH === "1") {
    const origin = new URL(process.env.KARMA_TEST_ORIGIN);
    assert.equal(origin.hostname, "127.0.0.1");
    const cookie = success.headers.get("set-cookie").split(";")[0];
    const request = (path, account, session = cookie) => fetch(new URL(path, origin), {
      headers: { cookie: session, "X-Karma-Account": account }, redirect: "error",
    });
    const endpoint = "/api/sync/realtime-token";
    assert.equal((await request(endpoint, legacy.id, "")).status, 401);
    assert.equal((await request(endpoint, randomUUID())).status, 403);
    const granted = await request(endpoint, legacy.id);
    assert.equal(granted.status, 200);
    assert.match(granted.headers.get("cache-control"), /no-store/);
    const config = await granted.json();
    assert.equal(config.enabled, true);
    const claims = JSON.parse(Buffer.from(config.token.split(".")[1], "base64url"));
    assert.equal(claims.app_user_id, legacy.id);
    assert.equal(claims.exp - claims.iat, 300);
    const state = await request("/api/sync/pull?after=0&sharedBootstrap=1", legacy.id);
    assert.equal(state.status, 200);
    assert.equal((await state.json()).user.xp, 123);
    console.log("Google session accepted by local sync pull and scoped Realtime token route, anonymous and mismatched accounts rejected.");
  }
  assert.equal(await db.session.count({ where: { userId: legacy.id } }), 1);
  assert.equal((await db.user.findUniqueOrThrow({ where: { id: legacy.id } })).xp, 123);
  claims.sub = randomUUID();
  await begin();
  assert.equal((await exchange()).status, 409);
  assert.equal(await db.account.count({ where: { userId: legacy.id } }), 1);
  claims.email = claims.sub + "@example.invalid";
  await begin();
  const created = await exchange();
  assert.equal(created.status, 200);
  const id = (await created.json()).userId;
  users.push(id);
  assert.notEqual(id, legacy.id);
  assert.equal(await db.account.count({ where: { userId: id, provider: "google", providerAccountId: claims.sub } }), 1);
  await begin();
  await db.verificationToken.updateMany({ where: { identifier: "android-native-google:" + challenge }, data: { expires: new Date(0) } });
  assert.equal((await exchange()).status, 401);
  console.log("Google route passed: synthetic identity, persisted legacy/new accounts, cookie, collision, binding, concurrent replay and expiry.");
} finally {
  OAuth2Client.prototype.verifyIdToken = original;
  await db.verificationToken.deleteMany({ where: { identifier: { in: ["android-native-google:" + challenge, ...users.map(id => "profile-oauth:" + id)] } } });
  await db.user.deleteMany({ where: { id: { in: users } } });
  await db.$disconnect();
  await pool.end();
}
