import { createHash, randomUUID } from "node:crypto";
import { prisma } from "@/lib/db";

export const ACTIVE_DEVICE_TTL_SECONDS = 90;
export type DeviceKind = "android" | "web";
type LeaseRow = { leaseId: string; kind: DeviceKind; expiresAt: Date };
type LeaseResult = { acquired: true; leaseId: string; kind: DeviceKind; expiresAt: string } |
  { acquired: false; activeDevice: DeviceKind | null; expiresAt: string | null };

function holderHash(holderKey: string) {
  return createHash("sha256").update(holderKey).digest("hex");
}
function granted(row: LeaseRow): LeaseResult {
  return { acquired: true, leaseId: row.leaseId, kind: row.kind, expiresAt: row.expiresAt.toISOString() };
}

/** PostgreSQL serializes competing acquisitions through the account's unique row.
 * A renewal cannot acquire an expired lease. A new acquisition rotates its fence.
 * This protocol is a foundation, not yet a guard around application writes.
 */
export async function acquireActiveDevice(userId: string, holderKey: string, kind: DeviceKind): Promise<LeaseResult> {
  const hash = holderHash(holderKey);
  const leaseId = randomUUID();
  const rows = await prisma.$queryRaw<LeaseRow[]>`
    INSERT INTO "ActiveDeviceLease" ("userId", "holderHash", "leaseId", "kind", "expiresAt")
    VALUES (${userId}, ${hash}, ${leaseId}, ${kind}, clock_timestamp() + make_interval(secs => ${ACTIVE_DEVICE_TTL_SECONDS}::double precision))
    ON CONFLICT ("userId") DO UPDATE SET
      "holderHash" = EXCLUDED."holderHash", "kind" = EXCLUDED."kind",
      "leaseId" = CASE WHEN "ActiveDeviceLease"."expiresAt" > clock_timestamp()
        AND "ActiveDeviceLease"."holderHash" = EXCLUDED."holderHash"
        AND "ActiveDeviceLease"."kind" = EXCLUDED."kind"
        THEN "ActiveDeviceLease"."leaseId" ELSE EXCLUDED."leaseId" END,
      "expiresAt" = clock_timestamp() + make_interval(secs => ${ACTIVE_DEVICE_TTL_SECONDS}::double precision)
    WHERE "ActiveDeviceLease"."expiresAt" <= clock_timestamp()
      OR ("ActiveDeviceLease"."holderHash" = EXCLUDED."holderHash" AND "ActiveDeviceLease"."kind" = EXCLUDED."kind")
    RETURNING "leaseId", "kind", "expiresAt"
  `;
  if (rows[0]) return granted(rows[0]);
  const owners = await prisma.$queryRaw<Pick<LeaseRow, "kind" | "expiresAt">[]>`
    SELECT "kind", "expiresAt" FROM "ActiveDeviceLease"
    WHERE "userId" = ${userId} AND "expiresAt" > clock_timestamp()
  `;
  return { acquired: false, activeDevice: owners[0]?.kind ?? null, expiresAt: owners[0]?.expiresAt.toISOString() ?? null };
}

export async function renewActiveDevice(userId: string, holderKey: string, leaseId: string): Promise<LeaseResult | null> {
  const rows = await prisma.$queryRaw<LeaseRow[]>`
    UPDATE "ActiveDeviceLease" SET "expiresAt" = clock_timestamp() + make_interval(secs => ${ACTIVE_DEVICE_TTL_SECONDS}::double precision)
    WHERE "userId" = ${userId} AND "holderHash" = ${holderHash(holderKey)} AND "leaseId" = ${leaseId}
      AND "expiresAt" > clock_timestamp()
    RETURNING "leaseId", "kind", "expiresAt"
  `;
  return rows[0] ? granted(rows[0]) : null;
}

export async function releaseActiveDevice(userId: string, holderKey: string, leaseId: string): Promise<boolean> {
  const count = await prisma.$executeRaw`
    DELETE FROM "ActiveDeviceLease" WHERE "userId" = ${userId}
      AND "holderHash" = ${holderHash(holderKey)} AND "leaseId" = ${leaseId}
  `;
  return count === 1;
}
