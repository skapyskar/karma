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

try {
  const { GET } = await jiti.import("../src/app/api/assistant/receipt/route.ts");
  const requestId = randomUUID();
  await db.assistantActionLog.create({ data: { userId: user.id, requestId, toolName: "pending_approval",
    argsJson: { changes: [{ kind: "update", title: "Skar test: reading", input: { tier: "S" } }] } } });
  await db.assistantActionLog.create({ data: { userId: user.id, requestId, toolName: "approved",
    argsJson: { changes: [{ kind: "update", taskId: "must-not-leak", title: "Skar test: reading",
      input: { taskId: "must-not-leak", tier: "S", userId: "private" } }] }, resultJson: { appliedCount: 1 } } });

  const req = { nextUrl: new URL(`http://localhost/api/assistant/receipt?requestId=${requestId}`),
    headers: new Headers({ "X-Karma-Account": user.id }) };
  const response = await GET(req);
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.confirmed, true);
  assert.equal(data.actions.length, 1, "Only the committed action appears; the pending proposal is not a receipt.");
  assert.deepEqual(data.actions[0].changes, [{ title: "Skar test: reading", kind: "update", fields: [{ field: "tier", value: "S" }] }]);
  assert.equal(JSON.stringify(data).includes("must-not-leak"), false);
  assert.equal(JSON.stringify(data).includes("private"), false);

  const timetableRequestId = randomUUID();
  await db.assistantActionLog.create({ data: { userId: user.id, requestId: timetableRequestId, toolName: "approved_timetable",
    argsJson: [{ title: "Algorithms", type: "WEEKLY", tier: "A", category: "ACADEMICS", venue: "Room 12",
      plannedStartTime: "2026-12-14T09:00:00+05:30", plannedEndTime: "2026-12-14T10:00:00+05:30",
      repeatDays: "1", id: "private-timetable-id", userId: "private-user" }], resultJson: { appliedCount: 1 } } });
  const timetableResponse = await GET({ ...req, nextUrl: new URL(`http://localhost/api/assistant/receipt?requestId=${timetableRequestId}`) });
  assert.equal(timetableResponse.status, 200);
  const timetableData = await timetableResponse.json();
  assert.equal(timetableData.confirmed, true);
  assert.deepEqual(timetableData.actions[0].changes, [{ title: "Algorithms", kind: "create", fields: [
    { field: "venue", value: "Room 12" }, { field: "type", value: "WEEKLY" }, { field: "tier", value: "A" },
    { field: "category", value: "ACADEMICS" }, { field: "plannedStartTime", value: "2026-12-14T09:00:00+05:30" },
    { field: "plannedEndTime", value: "2026-12-14T10:00:00+05:30" }, { field: "repeatDays", value: "1" },
  ] }]);
  assert.equal(JSON.stringify(timetableData).includes("private-timetable-id"), false);
  assert.equal(JSON.stringify(timetableData).includes("private-user"), false);
  console.log("Verified authenticated receipt reports committed change fields, excludes pending proposals, and omits task/account IDs");
} finally {
  await db.user.delete({ where: { id: user.id } });
  await db.$disconnect();
  await pool.end();
}
