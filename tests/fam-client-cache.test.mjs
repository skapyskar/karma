import test from "node:test";
import assert from "node:assert/strict";
import { createFamClientCache } from "../src/lib/famClientCache.ts";
import { parseFamInviteLink, formatFamInviteLink } from "../src/lib/famInviteLink.ts";

test("Fam cache deduplicates requests and retains the last successful result on failure", async () => {
  let calls = 0;
  const cache = createFamClientCache();
  const fetcher = async () => { calls++; return ["Fam A"]; };
  const a = cache.load("a", fetcher), b = cache.load("a", fetcher);
  assert.equal(a,b); assert.deepEqual(await a,["Fam A"]); assert.equal(calls,1);
  assert.equal(await cache.load("a", async () => null), null);
  assert.deepEqual(cache.peek("a"),["Fam A"]); assert.equal(cache.peek("b"),null);
});
test("superseded requests cannot overwrite a newer refresh or different account", async () => {
  const cache = createFamClientCache();
  let resolve;
  const old = cache.load("a", () => new Promise(r => { resolve = r; }));
  await Promise.resolve();
  await cache.load("a", async () => ["new"], true); resolve(["old"]);
  assert.equal(await old,null); assert.deepEqual(cache.peek("a"),["new"]);
  const pending = cache.load("a", () => new Promise(r => { resolve = r; }));
  await Promise.resolve(); await cache.load("b", async () => ["B"]); resolve(["A"]);
  assert.equal(await pending,null); assert.equal(cache.peek("a"),null); assert.deepEqual(cache.peek("b"),["B"]);
});
test("cache expiration and invalidation avoid reusing outdated membership snapshots", async () => {
  let now = 0; const cache = createFamClientCache(10, () => now);
  await cache.load("a", async () => []); assert.deepEqual(cache.peek("a"),[]);
  now = 11; assert.equal(cache.peek("a"),null);
  await cache.load("a", async () => ["new"]); cache.invalidate("a"); assert.equal(cache.peek("a"),null);
});
test("invite links use fragments and configured HTTPS origin, with no redirect or query parameters", () => {
  const token = "a".repeat(48);
  const link = formatFamInviteLink("https://karma.example", token);
  assert.equal(link, `https://karma.example/fam/join#${token}`);
  assert.equal(parseFamInviteLink(link), token);
  assert.equal(parseFamInviteLink(token), token);
  assert.equal(parseFamInviteLink(`#${token}`), token);
  assert.equal(formatFamInviteLink(undefined, token),null);
  assert.equal(formatFamInviteLink("http://evil.example",token),null);
  assert.equal(parseFamInviteLink(`https://karma.example/fam/join?token=${token}`),null);
  assert.equal(parseFamInviteLink(`https://user@host/fam/join#${token}`),null);
});

test("short freshness window and session clearing preserve account isolation", async () => {
  let now = 0; const cache = createFamClientCache(300_000, () => now);
  await cache.load("a", async () => ["A"]);
  now = 30_001;
  assert.deepEqual(cache.peek("a"), ["A"]); assert.equal(cache.peek("a", 30_000), null);
  let resolve; const pending = cache.load("a", () => new Promise(r => { resolve = r; }));
  await Promise.resolve(); cache.clear(); resolve(["old"]);
  assert.equal(await pending, null); assert.equal(cache.peek("a"), null);
});
