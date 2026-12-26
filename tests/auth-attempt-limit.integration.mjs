import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createJiti } from "./prisma-jiti.mjs";
import { Pool } from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
const url = new URL(process.env.KARMA_TEST_DATABASE_URL ?? "");
assert.ok(["127.0.0.1", "localhost"].includes(url.hostname) && url.pathname === "/karma_test");
const jiti = createJiti(import.meta.url);
const { PrismaClient } = await jiti.import("../prisma/generated/client.ts");
const poolA = new Pool({ connectionString: url.href });
const poolB = new Pool({ connectionString: url.href });
const a = new PrismaClient({ adapter: new PrismaPg(poolA) });
const b = new PrismaClient({ adapter: new PrismaPg(poolB) });
globalThis.prisma = a;
const { consumeAuthAttempt, authBucketKey } = await jiti.import("../src/lib/authAttemptLimit.ts");
const subject = randomUUID();
const key = authBucketKey("login-name", subject);
const other = authBucketKey("login-name", subject+"other");
try {
  const policies = await a.$queryRaw`SELECT relname, relrowsecurity FROM pg_class WHERE oid IN (to_regclass('"AuthAttemptLimit"'), to_regclass('"AssistantQualityReport"'))`;
  assert.equal(policies.length, 2);
  assert.ok(policies.every(row => row.relrowsecurity));
  const results = await Promise.all(Array.from({ length: 20 }, (_, i) => consumeAuthAttempt("login-name", subject, i % 2 ? a : b)));
  assert.equal(results.filter(x => x === "allowed").length, 8);
  assert.equal(results.filter(x => x === "limited").length, 12);
  assert.equal(await consumeAuthAttempt("login-name", subject+"other", b), "allowed");
  await a.authAttemptLimit.update({ where: { key }, data: { expiresAt: new Date(Date.now()-60000) } });
  assert.equal(await consumeAuthAttempt("login-name", subject, b), "allowed");
  assert.equal((await a.authAttemptLimit.findUniqueOrThrow({ where: { key } })).count, 1);
  assert.equal(await consumeAuthAttempt("login-name", subject, { $queryRaw: async () => { throw new Error("offline"); } }), "unavailable");
  console.log("PASS: shared atomic authentication quota across independent clients, expiration, isolation and fail-closed behavior");
} finally {
  await a.authAttemptLimit.deleteMany({ where: { key: { in: [key, other] } } });
  await Promise.all([a.$disconnect(), b.$disconnect()]);
  await Promise.all([poolA.end(), poolB.end()]);
}
