import assert from "node:assert/strict";
import test from "node:test";
import { getDatabasePoolConfig, getDatabaseErrorHint } from "../src/lib/database-config.mjs";

test("rejects a shared pooler username without the project reference", () => {
  assert.throws(
    () => getDatabasePoolConfig({ DATABASE_URL: "postgresql://postgres:secret@aws-1-us-east-2.pooler.supabase.com:6543/postgres" }),
    /DATABASE_URL.*role\.project-ref/,
  );
});

test("preserves the copied pooler host, custom role, and encoded password with verified TLS", () => {
  const config = getDatabasePoolConfig({
    DATABASE_URL: "postgresql://app_user.projectref:p%40ss%3Aword@aws-1-us-east-2.pooler.supabase.com:6543/postgres?sslmode=require&sslrootcert=unused&sslcert=unused&sslkey=unused&application_name=karma",
    DATABASE_CA_CERT: "test-ca",
  });
  const url = new URL(config.connectionString);
  assert.equal(url.hostname, "aws-1-us-east-2.pooler.supabase.com");
  assert.equal(url.username, "app_user.projectref");
  assert.equal(decodeURIComponent(url.password), "p@ss:word");
  assert.equal(url.port, "6543");
  assert.equal(url.search, "?application_name=karma");
  assert.deepEqual(config.ssl, { ca: "test-ca", rejectUnauthorized: true });
});

test("accepts direct connections without a shared-pooler username", () => {
  const config = getDatabasePoolConfig({ DATABASE_URL: "postgres://postgres:password@localhost:5432/karma" });
  assert.equal(new URL(config.connectionString).username, "postgres");
});

test("allows TLS opt-out only for loopback disposable databases", () => {
  const local = getDatabasePoolConfig({ DATABASE_URL: "postgres://postgres:password@127.0.0.1:5432/karma", DATABASE_SSL_DISABLED: "true" });
  assert.equal(local.ssl, false);
  const remote = getDatabasePoolConfig({ DATABASE_URL: "postgres://postgres:password@db.example.com:5432/karma", DATABASE_SSL_DISABLED: "true" });
  assert.deepEqual(remote.ssl, { rejectUnauthorized: true });
  const ipv6 = getDatabasePoolConfig({ DATABASE_URL: "postgres://postgres:password@[::1]:5432/karma", DATABASE_SSL_DISABLED: "true" });
  assert.equal(ipv6.ssl, false);
});

test("verifies remote TLS using the default trust store when no custom CA is provided", () => {
  const config = getDatabasePoolConfig({ DATABASE_URL: "postgres://postgres:password@db.example.com:5432/karma?sslmode=no-verify" });
  assert.deepEqual(config.ssl, { rejectUnauthorized: true });
  assert.equal(new URL(config.connectionString).searchParams.has("sslmode"), false);
});

test("bounds connection attempts so an unavailable database cannot hang login indefinitely", () => {
  const config = getDatabasePoolConfig({ DATABASE_URL: "postgres://postgres:password@localhost:5432/karma" });
  assert.equal(config.connectionTimeoutMillis, 10_000);
});

test("reports invalid configuration without including the URL or password", () => {
  for (const DATABASE_URL of [undefined, "", "https://user:secret@example.com/db", "postgresql://user:secret%ZZ@localhost/db"]) {
    assert.throws(() => getDatabasePoolConfig({ DATABASE_URL }), (error) => {
      assert.match(error.message, /DATABASE_URL/);
      assert.doesNotMatch(error.message, /secret|postgresql:\/\/|https:\/\//);
      assert.equal(error.input, undefined);
      return true;
    });
  }
});

test("identifies the reported Supavisor tenant error without reflecting connection details", () => {
  const hint = getDatabaseErrorHint(new Error("(ENOTFOUND) tenant/user postgres.projectref not found"));
  assert.match(hint, /pooler host.*username/i);
  assert.doesNotMatch(hint, /postgres\.projectref/);
  assert.doesNotMatch(getDatabaseErrorHint(new Error("private-password")), /private-password/);
});
