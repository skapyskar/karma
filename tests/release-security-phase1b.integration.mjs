// Route integration: disposable loopback database only. Authentication is stubbed.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createJiti } from "./prisma-jiti.mjs";
import { Pool } from "pg";
import { PrismaPg } from "@prisma/adapter-pg";

const url = new URL(process.env.KARMA_TEST_DATABASE_URL ?? "");
assert.ok(["127.0.0.1", "localhost"].includes(url.hostname) && url.pathname === "/karma_test");
assert.ok(["postgres:", "postgresql:"].includes(url.protocol));
const jiti = createJiti(import.meta.url, { alias: {
  "@/lib/api": fileURLToPath(new URL("./fixtures/routine-auth.ts", import.meta.url)),
  "@": fileURLToPath(new URL("../src", import.meta.url)),
} });
const { PrismaClient } = await jiti.import("../prisma/generated/client.ts");
const pool = new Pool({ connectionString: url.href });
const db = new PrismaClient({ adapter: new PrismaPg(pool) });
globalThis.prisma = db;
const tag = randomUUID().replaceAll("-", "").slice(0, 12);
const users = [], famIds = [];
// The existing fixture captures routineTestUser synchronously at requireUser() entry.
function call(route, user, body = {}, method = "POST", params) {
  globalThis.routineTestUser = user;
  const req = new Request("http://localhost/test", { method, headers: { "Content-Type": "application/json", "X-Karma-Account": user.id },
    ...(method === "GET" ? {} : { body: JSON.stringify(body) }) });
  return route(req, params ? { params: Promise.resolve(params) } : undefined);
}
try {
  for (let i = 0; i < 4; i++) users.push(await db.user.create({ data: { email: `${tag}-${i}@example.invalid`, username: `q${tag}${i}` } }));
  const [owner, a, b, outsider] = users;
  const fam = await db.fam.create({ data: { name: `Release QA ${tag}`, ownerId: owner.id,
    memberships: { create: { userId: owner.id, role: "OWNER" } } } });
  famIds.push(fam.id);
  const { POST: invite } = await jiti.import("../src/app/api/fam/invite/route.ts");
  const { POST: respond } = await jiti.import("../src/app/api/fam/invite/respond/route.ts");
  const { POST: transfer } = await jiti.import("../src/app/api/fam/[famId]/transfer-ownership/route.ts");
  const { POST: kick } = await jiti.import("../src/app/api/fam/[famId]/kick/route.ts");
  const { POST: leave } = await jiti.import("../src/app/api/fam/[famId]/leave/route.ts");
  const params = { famId: fam.id };
  const inviteResponse = await call(invite, owner, params);
  assert.equal(inviteResponse.status, 200);
  const link = (await inviteResponse.json()).invite;
  assert.match(link.id, /^[a-f0-9]{48}$/);
  const { POST: preview } = await jiti.import("../src/app/api/fam/invite/preview/route.ts");
  const { DELETE: revoke } = await jiti.import("../src/app/api/fam/invite/route.ts");
  const { GET: mine } = await jiti.import("../src/app/api/fam/mine/route.ts");
  const visible = await call(preview, outsider, { inviteId: link.id });
  assert.equal(visible.status,200);
  assert.equal((await visible.json()).fam.name,fam.name);
  const revocable = (await (await call(invite,owner,params)).json()).invite;
  assert.equal((await call(revoke,outsider,{inviteId:revocable.id},"DELETE")).status,403);
  assert.equal((await call(revoke,owner,{inviteId:revocable.id},"DELETE")).status,200);
  assert.equal((await call(preview,outsider,{inviteId:revocable.id})).status,404);
  assert.equal((await call(respond,outsider,{inviteId:revocable.id,action:"accept"})).status,404);
  const expired = (await (await call(invite,owner,params)).json()).invite;
  await db.famInvite.update({where:{id:expired.id},data:{expiresAt:new Date(Date.now()-1000)}});
  assert.equal((await call(preview,outsider,{inviteId:expired.id})).status,404);
  assert.equal((await call(respond,outsider,{inviteId:expired.id,action:"accept"})).status,410);
  globalThis.routineTestUser = owner;
  assert.equal((await mine(new Request("http://localhost/test",{headers:{"X-Karma-Account":outsider.id}}))).status,403);
  console.log("PASS: link preview, authorized revocation, expiration and membership account binding");
  const attempts = await Promise.all([a,b].map(u => call(respond,u,{ inviteId: link.id, action: "accept" })));
  assert.deepEqual(attempts.map(r => r.status).sort(), [200,404]);
  assert.equal(await db.famMembership.count({ where: { famId: fam.id } }), 2);
  assert.equal(await db.famActivity.count({ where: { famId: fam.id, type: "MEMBER_JOINED" } }), 1);
  const winner = attempts[0].status === 200 ? a : b;
  const loser = winner.id === a.id ? b : a;
  const targetResponse = await call(invite, owner, { ...params, username: loser.username });
  assert.equal(targetResponse.status,200);
  const target = (await targetResponse.json()).invite;
  assert.equal((await call(respond, outsider, { inviteId: target.id, action: "accept" })).status,403);
  assert.equal((await call(respond, loser, { inviteId: target.id, action: "accept" })).status,200);
  assert.equal((await call(invite, outsider, params)).status,403);
  console.log("PASS: single-use link race, targeted invite isolation, unauthorized invitation");
  const transfers = await Promise.all([a,b].map(u => call(transfer,owner,{newOwnerId:u.id},"POST",params)));
  assert.deepEqual(transfers.map(r=>r.status).sort(),[200,403]);
  const newOwner = transfers[0].status === 200 ? a : b;
  assert.equal((await db.fam.findUniqueOrThrow({where:{id:fam.id}})).ownerId,newOwner.id);
  assert.deepEqual((await db.famMembership.findMany({where:{famId:fam.id,role:"OWNER"}})).map(m=>m.userId),[newOwner.id]);
  assert.equal((await call(kick,owner,{userId:newOwner.id},"POST",params)).status,403);
  assert.equal((await call(leave,newOwner,{},"POST",params)).status,400);
  assert.equal((await call(leave,outsider,{},"POST",params)).status,404);
  const pending = await call(invite,owner,params);
  assert.equal(pending.status,200);
  const pendingId=(await pending.json()).invite.id;
  assert.equal((await call(kick,newOwner,{userId:owner.id},"POST",params)).status,200);
  assert.equal((await call(respond,outsider,{inviteId:pendingId,action:"accept"})).status,403);
  console.log("PASS: single owner under concurrent transfers, owner protection, removed issuer rejection");

  const { GET, PATCH, PUT } = await jiti.import("../src/app/api/assistant/sessions/route.ts");
  const session = {id:`chat-${tag}`,starred:true,updatedAt:new Date().toISOString(),messages:[{role:"user",text:"Synthetic QA"}]};
  let version = null;
  async function consent(enabled) {
    const res = await call(PATCH,outsider,{enabled,consentVersion:version},"PATCH");
    assert.equal(res.status,200);
    version = (await res.json()).consentVersion;
    assert.match(version,/^[0-9a-f-]{36}$/);
  }
  const upload = (sessions, baseRevisions = {}, consentVersion = version) => call(PUT,outsider,{sessions,baseRevisions,consentVersion},"PUT");
  await consent(true);
  assert.equal((await upload([session])).status,200);
  const saved = await call(GET,outsider,{},"GET");
  assert.equal(saved.status,200);
  assert.deepEqual((await saved.json()).sessions,[session]);
  for(let i=0;i<4;i++) {
    await consent(true);
    const result = await Promise.all([upload([session]),call(PATCH,outsider,{enabled:false,consentVersion:version},"PATCH")]);
    assert.ok([200,409].includes(result[0].status));
    assert.equal(result[1].status,200);
    version = (await result[1].json()).consentVersion;
    assert.equal(await db.assistantSession.count({where:{userId:outsider.id}}),0);
    assert.equal((await db.assistantSettings.findUniqueOrThrow({where:{userId:outsider.id}})).sessionSyncEnabled,false);
  }
  assert.equal((await upload([session])).status,409);
  const read = await call(GET,outsider,{},"GET");
  assert.equal(read.status,200);
  assert.deepEqual(await read.json(),{enabled:false,sessions:[],consentVersion:version});
  console.log("PASS: chat upload versus opt-out race and rejection while disabled");
  await consent(true);
  assert.equal((await upload([session])).status,200);
  const initial = await (await call(GET,outsider,{},"GET")).json();
  const edits = ["A", "B"].map(text => ({ ...session, messages: [...session.messages, { role: "assistant", text }] }));
  const competing = await Promise.all(edits.map(edit => upload([edit], initial.revisions)));
  assert.deepEqual(competing.map(r => r.status).sort(), [200,409]);
  const stored = await (await call(GET, outsider, {}, "GET")).json();
  const winnerEdit = edits[competing[0].status === 200 ? 0 : 1];
  assert.deepEqual(stored.sessions[0].messages, winnerEdit.messages);
  const edited = { ...stored.sessions[0], messages: [session.messages[0]] };
  assert.equal((await upload([edited], stored.revisions)).status, 200);
  assert.equal((await upload([winnerEdit], stored.revisions)).status, 409);
  assert.deepEqual((await (await call(GET, outsider, {}, "GET")).json()).sessions[0].messages, edited.messages);
  console.log("PASS: concurrent versioned chat writes, explicit deletion and stale-write rejection");
  // Separate account avoids exhausting the route's 30/minute test quota.
  const enable = await call(PATCH,a,{enabled:true,consentVersion:null},"PATCH");
  assert.equal(enable.status,200);
  const first = (await enable.json()).consentVersion;
  const off = await call(PATCH,a,{enabled:false,consentVersion:first},"PATCH");
  assert.equal(off.status,200);
  const disabled = (await off.json()).consentVersion;
  assert.notEqual(disabled,first);
  const again = await call(PATCH,a,{enabled:true,consentVersion:disabled},"PATCH");
  assert.equal(again.status,200);
  const second = (await again.json()).consentVersion;
  assert.notEqual(second,first);
  assert.equal((await call(PUT,a,{sessions:[session],baseRevisions:{},consentVersion:first},"PUT")).status,409);
  assert.equal((await call(PATCH,a,{enabled:false,consentVersion:first},"PATCH")).status,409);
  assert.equal((await call(PUT,a,{sessions:[session]},"PUT")).status,400);
  assert.equal((await call(PATCH,a,{enabled:false},"PATCH")).status,400);
  assert.equal(await db.assistantSession.count({where:{userId:a.id}}),0);
  assert.equal((await call(PUT,a,{sessions:[session],baseRevisions:{},consentVersion:second},"PUT")).status,200);
  assert.equal(await db.assistantSession.count({where:{userId:a.id}}),1);
  console.log("PASS: previous consent epoch and legacy writes rejected after disable/re-enable");
} finally {
  await db.fam.deleteMany({where:{id:{in:famIds}}});
  await db.user.deleteMany({where:{id:{in:users.map(u=>u.id)}}});
  await db.$disconnect();
  await pool.end();
}
