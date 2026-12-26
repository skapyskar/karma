import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createJiti } from "./prisma-jiti.mjs";
import { Pool } from "pg";
import { PrismaPg } from "@prisma/adapter-pg";

const url = new URL(process.env.KARMA_TEST_DATABASE_URL ?? "");
assert.ok(["127.0.0.1", "localhost"].includes(url.hostname) && url.pathname === "/karma_test",
  "Integration test requires the disposable local karma_test database.");
const jiti = createJiti(import.meta.url, { alias: {
  "@": fileURLToPath(new URL("../src", import.meta.url)),
  "@/lib/api": fileURLToPath(new URL("./fixtures/routine-auth.ts", import.meta.url)),
} });
const { PrismaClient } = await jiti.import("../prisma/generated/client.ts");
const pool = new Pool({ connectionString: url.href });
const db = new PrismaClient({ adapter: new PrismaPg(pool) });
globalThis.prisma = db;
const user = await db.user.create({ data: { email: `${randomUUID()}@example.invalid` } });
globalThis.routineTestUser = user;
let otherUser, batchUser;
try {
  const { GET, PATCH, POST, PUT, DELETE } = await jiti.import("../src/app/api/assistant/memory/route.ts");
  const { parsePreferenceCommand } = await jiti.import("../src/lib/assistant/memoryPolicy.ts");
  const request = (method, body, account = user.id) => new Request("http://localhost/api/assistant/memory", {
    method, headers: { "Content-Type": "application/json", "X-Karma-Account": account },
    ...(body && { body: JSON.stringify(body) }),
  });
  const get = async () => GET(request("GET"));
  const call = async (handler, method, body, account) => handler(request(method, body, account));

  let response = await get();
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { enabled: false, mode: "off", memories: [] });
  response = await call(POST, "POST", { content: "I study after 10 AM", scope: "schedule" });
  assert.equal(response.status, 409, "Preference persistence is blocked while memory consent is disabled.");
  assert.equal(await db.assistantMemory.count({ where: { userId: user.id } }), 0);

  response = await call(PATCH, "PATCH", { enabled: true });
  assert.equal((await response.json()).enabled, true);
  response = await call(POST, "POST", { content: "I study after 10 AM", scope: "schedule" });
  assert.equal(response.status, 201);
  const saved = (await response.json()).memory;
  assert.equal(await db.assistantMemory.count({ where: { userId: user.id, content: "I study after 10 AM", scope: "schedule" } }), 1);

  assert.deepEqual(parsePreferenceCommand("What do you remember about my preferences?"), { kind: "read" });
  response = await get();
  assert.deepEqual((await response.json()).memories.map(item => item.content), ["I study after 10 AM"]);
  const command = parsePreferenceCommand('Change preference "I study after 10 AM" to "I study after 9 AM"');
  assert.equal(command.kind, "update");
  response = await call(PUT, "PUT", { id: saved.id, content: command.content, scope: "schedule" });
  assert.equal((await response.json()).memory.content, "I study after 9 AM");
  assert.equal(await db.assistantMemory.count({ where: { id: saved.id, userId: user.id, content: "I study after 9 AM" } }), 1);

  otherUser = await db.user.create({ data: { email: `${randomUUID()}@example.invalid` } });
  await db.assistantSettings.create({ data: { userId: otherUser.id, memoryEnabled: true, onlineEnabled: false } });
  const otherMemory = await db.assistantMemory.create({ data: { userId: otherUser.id, content: "Other account preference", kind: "preference" } });
  response = await call(PUT, "PUT", { id: otherMemory.id, content: "Changed by wrong account" });
  assert.equal(response.status, 404);
  assert.equal((await db.assistantMemory.findUniqueOrThrow({ where: { id: otherMemory.id } })).content, "Other account preference");

  const removal = parsePreferenceCommand("Forget that preference");
  assert.equal(removal.kind, "remove");
  response = await call(DELETE, "DELETE", { id: saved.id });
  assert.deepEqual(await response.json(), { deleted: true });
  assert.equal(await db.assistantMemory.count({ where: { id: saved.id, userId: user.id } }), 0);
  response = await call(DELETE, "DELETE", { id: saved.id });
  assert.equal(response.status, 404, "Deletion only claims success when a preference row was actually removed.");
  assert.equal((await response.json()).deleted, undefined);

  response = await call(POST, "POST", { content: "I like quiet mornings", scope: "focus" });
  assert.equal(response.status, 201);
  const retainedMemoryId = (await response.json()).memory.id;
  await call(PATCH, "PATCH", { enabled: false });
  response = await get();
  assert.deepEqual((await response.json()).memories, [], "Disabled consent must not expose durable preferences to conversation retrieval.");
  assert.equal(await db.assistantMemory.count({ where: { id: retainedMemoryId, userId: user.id } }), 1,
    "Disabling memory suppresses use without silently deleting the user's saved preference.");
  response = await call(POST, "POST", { content: "I prefer a quiet workspace" });
  assert.equal(response.status, 409);
  assert.equal(await db.assistantMemory.count({ where: { userId: user.id } }), 1,
    "Turning consent off prevents new durable preferences while preserving already-saved rows.");
  const modeRequest = () => GET(new Request("http://localhost/api/assistant/memory?modeOnly=1", { headers: { "X-Karma-Account": user.id } }));
  await call(PATCH, "PATCH", { mode: "automatic" });
  const mode = await (await modeRequest()).json();
  assert.equal(mode.mode, "automatic");
  const auto = (content, version = mode.autoVersion) => call(POST, "POST", { automatic: true, content, autoVersion: version });
  const first = await auto("I prefer 25-minute focus sessions");
  assert.equal(first.status, 201);
  const learned = (await first.json()).memory;
  assert.equal(learned.sourceType, "automatic");
  assert.equal((await (await auto("I prefer 25-minute focus sessions")).json()).learned, false);
  assert.equal((await (await auto("I prefer 40-minute focus sessions")).json()).memory.id, learned.id);
  assert.equal((await auto("my private password is xyz")).status, 400);
  await call(PATCH, "PATCH", { mode: "off" });
  await call(PATCH, "PATCH", { mode: "automatic" });
  assert.equal((await auto("I prefer concise answers")).status, 409);
  const newMode = await (await modeRequest()).json();
  assert.notEqual(newMode.autoVersion, mode.autoVersion);
  await call(DELETE, "DELETE", { id: learned.id });
  assert.equal((await auto("I prefer 25-minute focus sessions", newMode.autoVersion)).status, 409);
  assert.equal(await db.assistantMemory.count({ where: { id: learned.id } }), 0);
  const current = await (await modeRequest()).json();
  const racing = await Promise.all([auto("I prefer concise answers", current.autoVersion), auto("I prefer concise answers", current.autoVersion)]);
  assert.ok(racing.every(res => res.ok));
  assert.equal(await db.assistantMemory.count({ where: { userId: user.id, content: "I prefer concise answers" } }), 1);
  const manual = await call(POST, "POST", { content: "I prefer detailed answers", scope: "communication" });
  assert.equal(manual.status, 201);
  const manualMemory = (await manual.json()).memory;
  assert.equal(manualMemory.sourceType, "explicit");
  const afterManual = await (await modeRequest()).json();
  assert.equal((await (await auto("I prefer concise answers", afterManual.autoVersion)).json()).learned, false);
  assert.equal((await db.assistantMemory.findUniqueOrThrow({ where: { id: manualMemory.id } })).content, "I prefer detailed answers");
  await call(PATCH, "PATCH", { mode: "manual" });
  assert.equal((await (await modeRequest()).json()).autoVersion, null);
  console.log("PASS: automatic memory consent, canonical learning, deduplication, correction and stale-consent rejection");
  console.log("Verified conversational preference lookup/update/removal, consent gating, persisted state and account isolation");
  // Separate account keeps this test below the production per-account mutation rate limit.
  batchUser = await db.user.create({ data: { email: `${randomUUID()}@example.invalid` } });
  globalThis.routineTestUser = batchUser;
  const batchCall = (handler, method, body, account = batchUser.id) => call(handler, method, body, account);
  const batchMode = async () => (await GET(new Request("http://localhost/api/assistant/memory?modeOnly=1", { headers: { "X-Karma-Account": batchUser.id } }))).json();
  await batchCall(PATCH, "PATCH", { mode: "automatic" });
  assert.equal((await batchCall(POST, "POST", { content: "I prefer detailed answers", scope: "communication" })).status, 201);
  const batchConsent = await batchMode();
  const batch = (contents, version = batchConsent.autoVersion, account = batchUser.id) => batchCall(POST, "POST", { automatic: true, contents, autoVersion: version }, account);
  const invalidBatch = await batch(["I prefer answers in Hindi", "unvalidated raw text"]);
  assert.equal(invalidBatch.status, 400);
  assert.equal(await db.assistantMemory.count({ where: { userId: batchUser.id, content: "I prefer answers in Hindi" } }), 0);
  assert.equal((await batch(["I prefer concise answers", "I prefer detailed answers"])).status, 400);
  assert.equal((await batch(["I prefer answers in Hindi"], batchConsent.autoVersion, otherUser.id)).status, 403);
  const batchResponse = await batch(["I prefer concise answers", "I prefer answers in Hindi", "I prefer planning with daily checklists"]);
  assert.equal(batchResponse.status, 201);
  assert.equal((await batchResponse.json()).memories.length, 2, "The manual answer-style preference must be preserved.");
  assert.equal((await (await batch(["I prefer answers in Hindi", "I prefer planning with daily checklists"])).json()).learned, false);
  const corrected = await batch(["I prefer answers in English", "I prefer bullet points in answers"]);
  assert.equal(corrected.status, 201);
  assert.equal(await db.assistantMemory.count({ where: { userId: batchUser.id, content: "I prefer answers in Hindi" } }), 0);
  assert.equal(await db.assistantMemory.count({ where: { userId: batchUser.id, content: "I prefer answers in English" } }), 1);
  await batchCall(PATCH, "PATCH", { mode: "off" });
  await batchCall(PATCH, "PATCH", { mode: "automatic" });
  assert.equal((await batch(["I prefer focusing with white noise"])).status, 409);
  const freshBatchMode = await batchMode();
  // Fill to 29 items; a two-new-item batch must not partially save.
  const existingCount = await db.assistantMemory.count({ where: { userId: batchUser.id, kind: "preference" } });
  await db.assistantMemory.createMany({ data: Array.from({ length: 29 - existingCount }, (_, index) => ({ userId: batchUser.id, kind: "preference", content: `Synthetic capacity preference ${index}` })) });
  assert.equal((await batch(["I prefer focusing with white noise", "I prefer studying at night"], freshBatchMode.autoVersion)).status, 409);
  assert.equal(await db.assistantMemory.count({ where: { userId: batchUser.id, kind: "preference" } }), 29);
  assert.equal(await db.assistantMemory.count({ where: { userId: batchUser.id, content: "I prefer focusing with white noise" } }), 0);
  console.log("PASS: canonical batch learning, manual preference precedence, account binding, corrections, consent and atomic capacity limit");
} finally {
  if (batchUser) await db.user.delete({ where: { id: batchUser.id } });
  if (otherUser) await db.user.delete({ where: { id: otherUser.id } });
  await db.user.delete({ where: { id: user.id } });
  await db.$disconnect();
  await pool.end();
}
