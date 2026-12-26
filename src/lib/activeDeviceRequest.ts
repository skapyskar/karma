import { createHash } from "node:crypto";
import { headers } from "next/headers";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import type { Prisma } from "../../prisma/generated/client";

export type ActiveDeviceProof = { holderKey: string; leaseId: string };
export function activeDeviceEnforced() {
  return process.env.KARMA_ENFORCE_ACTIVE_DEVICE === "1";
}

export async function readActiveDeviceProof(): Promise<ActiveDeviceProof | null> {
  const requestHeaders = await headers();
  const holderKey = requestHeaders.get("X-Karma-Device-Key");
  const leaseId = requestHeaders.get("X-Karma-Lease");
  if (!holderKey || !/^[a-f0-9]{64}$/.test(holderKey) || !leaseId ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(leaseId)) return null;
  return { holderKey, leaseId };
}

function hash(proof: ActiveDeviceProof) {
  return createHash("sha256").update(proof.holderKey).digest("hex");
}

export async function hasActiveDeviceProof(userId: string, proof: ActiveDeviceProof | null): Promise<boolean> {
  if (!proof) return false;
  const rows = await prisma.$queryRaw<{ valid: boolean }[]>`
    SELECT EXISTS (SELECT 1 FROM "ActiveDeviceLease" WHERE "userId" = ${userId}
      AND "holderHash" = ${hash(proof)} AND "leaseId" = ${proof.leaseId}
      AND "expiresAt" > clock_timestamp()) AS valid
  `;
  return rows[0]?.valid === true;
}

/** Hold the lease row until commit. Check expiry AFTER acquiring the row lock. */
export async function lockActiveDeviceProof(tx: Prisma.TransactionClient, userId: string, proof: ActiveDeviceProof | null): Promise<boolean> {
  if (!proof) return false;
  const rows = await tx.$queryRaw<{ leaseId: string }[]>`
    SELECT "leaseId" FROM "ActiveDeviceLease" WHERE "userId" = ${userId}
      AND "holderHash" = ${hash(proof)} AND "leaseId" = ${proof.leaseId} FOR UPDATE
  `;
  if (!rows.length) return false;
  const valid = await tx.$queryRaw<{ valid: boolean }[]>`
    SELECT "expiresAt" > clock_timestamp() AS valid FROM "ActiveDeviceLease" WHERE "userId" = ${userId}
  `;
  return valid[0]?.valid === true;
}

/** An admission check alone cannot fence a write delayed by a database lock. */
export class ActiveDeviceLostError extends Error {
  constructor() { super("Karma ownership expired or transferred to another device."); this.name = "ActiveDeviceLostError"; }
}

export function activeDeviceLostResponse(error: unknown) {
  return error instanceof ActiveDeviceLostError ? NextResponse.json({ code: "LEASE_LOST", error: error.message },
    { status: 409, headers: { "Cache-Control": "private, no-store" } }) : null;
}

/** Call only after acquiring the account User lock, using the same lock order as task writes. */
export async function assertActiveDeviceTransaction(tx: Prisma.TransactionClient, userId: string) {
  if (activeDeviceEnforced() && !await lockActiveDeviceProof(tx, userId, await readActiveDeviceProof())) {
    throw new ActiveDeviceLostError();
  }
}

/** For short DB-only writes. Never await providers or device IO inside this transaction. */
export async function withActiveDeviceWrite<T>(userId: string, run: (tx: Prisma.TransactionClient) => Promise<T>,
  options?: { isolationLevel: "ReadCommitted" | "Serializable" }): Promise<T> {
  const enforced = activeDeviceEnforced();
  let operationStarted = false;
  try {
    return await prisma.$transaction(async tx => {
      if (enforced) {
        const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
        if (!rows.length) throw new ActiveDeviceLostError();
        await assertActiveDeviceTransaction(tx, userId);
      }
      operationStarted = true;
      return run(tx);
    }, options);
  } catch (error) {
    // A Serializable snapshot may fail during the account/lease lock before
    // run() starts. Adapter error shapes vary. No business write has executed
    // at that point, so confirm ownership using a fresh, independent query.
    // After run() starts, translate only known rolled-back conflicts; never
    // reinterpret an ambiguous commit failure as a safe retry.
    if (error instanceof ActiveDeviceLostError) throw error;
    const knownRollback = typeof error === "object" && error !== null &&
        "code" in error && (error.code === "P2034" ||
          (error.code === "P2010" && "meta" in error && typeof error.meta === "object" &&
            error.meta !== null && "code" in error.meta && error.meta.code === "40001"));
    if (enforced && (!operationStarted || knownRollback)) {
      const stillOwner = await readActiveDeviceProof()
        .then(proof => hasActiveDeviceProof(userId, proof)).catch(() => null);
      if (stillOwner === false) throw new ActiveDeviceLostError();
    }
    // Preserve the original error if the owner is valid or the fresh check
    // could not establish ownership status.
    throw error;
  }
}
