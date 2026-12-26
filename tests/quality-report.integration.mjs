import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createJiti } from "./prisma-jiti.mjs";
import { Pool } from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
const url = new URL(process.env.KARMA_TEST_DATABASE_URL ?? "");
assert.ok(url.hostname === "127.0.0.1" && url.pathname === "/karma_test");
const jiti = createJiti(import.meta.url, { alias: { "@": fileURLToPath(new URL("../src", import.meta.url)), "@/lib/api": fileURLToPath(new URL("./fixtures/routine-auth.ts", import.meta.url)) } });
const { PrismaClient } = await jiti.import("../prisma/generated/client.ts");
const pool = new Pool({ connectionString: url.href });
const db = new PrismaClient({ adapter: new PrismaPg(pool) }); globalThis.prisma = db;
const users = [];
try {
  for(let i=0;i<3;i++) users.push(await db.user.create({data:{email:`${randomUUID()}@example.invalid`}}));
  const [a,b,c] = users;
  process.env.KARMA_QUALITY_ADMIN_USER_IDS = a.id;
  const { GET, POST, DELETE } = await jiti.import("../src/app/api/assistant/quality/route.ts");
  const row = {kind:"wake",outcome:"succeeded",code:"none",count:2};
  const call = (user,handler,method,body,aggregate=false,account=user.id) => {
    globalThis.routineTestUser=user;
    return handler(new Request(`http://localhost/api/assistant/quality${aggregate?"?aggregate=1":""}`,{method,headers:{"X-Karma-Account":account,"Content-Type":"application/json"},...(body&&{body:JSON.stringify(body)})}));
  };
  assert.equal((await call(a,POST,"POST",{consent:false,counts:[row]})).status,400);
  assert.equal((await call(a,POST,"POST",{consent:true,counts:[{...row,text:"private"}]})).status,400);
  assert.equal((await call(a,POST,"POST",{consent:true,counts:[row]},false,b.id)).status,403);
  for(const user of users) assert.equal((await call(user,POST,"POST",{consent:true,counts:[row]})).status,201);
  assert.equal((await call(b,GET,"GET",null,true)).status,403);
  assert.equal((await call(a,POST,"POST",{consent:true,counts:[{...row,count:3}]})).status,201);
  assert.equal(await db.assistantQualityReport.count({where:{userId:a.id}}),1);
  const aggregate = await (await call(a,GET,"GET",null,true)).json();
  assert.ok(aggregate.counts.some(item=>item.kind==="wake"&&item.outcome==="succeeded"&&item.count>=7));
  assert.ok(!JSON.stringify(aggregate).includes(b.id));
  assert.equal((await call(b,DELETE,"DELETE",null,false,a.id)).status,403);
  assert.equal((await call(b,DELETE,"DELETE")).status,200);
  assert.equal(await db.assistantQualityReport.count({where:{userId:b.id}}),0);
  assert.equal(await db.assistantQualityReport.count({where:{userId:a.id}}),1);
  await db.assistantQualityReport.update({where:{userId:c.id},data:{expiresAt:new Date(Date.now()-1000)}});
  await call(a,GET,"GET"); assert.equal(await db.assistantQualityReport.count({where:{userId:c.id}}),0);
  console.log("PASS: explicit report consent, strict counts, account binding, replacement, admin authorization, deletion and expiration");
} finally {
  delete process.env.KARMA_QUALITY_ADMIN_USER_IDS;
  for(const user of users) await db.user.delete({where:{id:user.id}});
  await db.$disconnect(); await pool.end();
}
