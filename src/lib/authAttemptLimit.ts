import { createHash } from "node:crypto";
import { prisma } from "./db";
import type { Prisma } from "../../prisma/generated/client";

type LimitDb = Pick<Prisma.TransactionClient, "$queryRaw" | "authAttemptLimit">;
export type AuthBucket = "login-global" | "login-name" | "signup-global" | "profile-user" | "exchange-global";
const policies: Record<AuthBucket, { max: number; seconds: number }> = {
  "login-global": { max: 120, seconds: 300 },
  "login-name": { max: 8, seconds: 300 },
  "signup-global": { max: 40, seconds: 3600 },
  "profile-user": { max: 8, seconds: 300 },
  "exchange-global": { max: 240, seconds: 300 },
};
export function authBucketKey(bucket: AuthBucket, subject = "") {
  // Avoid storing raw login names. A hash is pseudonymous, not anonymous.
  return `${bucket}:${createHash("sha256").update(subject).digest("hex")}`;
}
/** Atomic fixed-window quota, using database time and a shared PostgreSQL row. */
export async function consumeAuthAttempt(bucket: AuthBucket, subject = "", db: LimitDb = prisma): Promise<"allowed" | "limited" | "unavailable"> {
  const { max, seconds } = policies[bucket];
  try {
    const key = authBucketKey(bucket, subject);
    const rows = await db.$queryRaw<Array<{ count: number }>>`
      INSERT INTO "AuthAttemptLimit" ("key", "count", "expiresAt")
      VALUES (${key}, 1, (statement_timestamp() AT TIME ZONE 'UTC') + ${seconds} * interval '1 second')
      ON CONFLICT ("key") DO UPDATE SET
        "count" = CASE WHEN "AuthAttemptLimit"."expiresAt" <= (statement_timestamp() AT TIME ZONE 'UTC') THEN 1 ELSE "AuthAttemptLimit"."count" + 1 END,
        "expiresAt" = CASE WHEN "AuthAttemptLimit"."expiresAt" <= (statement_timestamp() AT TIME ZONE 'UTC') THEN EXCLUDED."expiresAt" ELSE "AuthAttemptLimit"."expiresAt" END
      WHERE "AuthAttemptLimit"."expiresAt" <= (statement_timestamp() AT TIME ZONE 'UTC') OR "AuthAttemptLimit"."count" < ${max}
      RETURNING "count"
    `;
    if (!rows.length) return "limited";
    // Global buckets bound creation of arbitrary per-name rows; remove expired rows opportunistically.
    if (bucket.endsWith("-global") && rows[0].count === 1) {
      await db.authAttemptLimit.deleteMany({ where: { expiresAt: { lte: new Date(Date.now() - 60_000) } } });
    }
    return "allowed";
  } catch { return "unavailable"; }
}
