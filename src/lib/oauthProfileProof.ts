import { createHash } from "node:crypto";
import type { Prisma } from "../../prisma/generated/client";

export const OAUTH_PROFILE_WINDOW_MS = 10 * 60_000;
const identifierFor = (userId: string) => `profile-oauth:${userId}`;
const tokenFor = (sessionToken: string) => createHash("sha256").update(`profile-oauth:${sessionToken}`).digest("hex");
type ProofDb = Pick<Prisma.TransactionClient, "session" | "verificationToken">;

export async function writeOAuthProfileProof(db: ProofDb, userId: string, sessionToken: string, expires: Date) {
  await db.verificationToken.deleteMany({ where: { identifier: identifierFor(userId), expires: { lte: new Date() } } });
  await db.verificationToken.create({ data: { identifier: identifierFor(userId), token: tokenFor(sessionToken), expires } });
}

export async function readOAuthProfileProof(db: ProofDb, userId: string, sessionToken: string, now = new Date()) {
  if (!sessionToken) return null;
  const session = await db.session.findUnique({ where: { sessionToken }, select: { userId: true, expires: true } });
  if (!session || session.userId !== userId || session.expires <= now) return null;
  const proof = await db.verificationToken.findUnique({ where: { token: tokenFor(sessionToken) } });
  if (!proof || proof.identifier !== identifierFor(userId) || proof.expires <= now) return null;
  return proof;
}

// Consume only inside the transaction that performs the protected operation.
export async function consumeOAuthProfileProof(db: ProofDb, userId: string, sessionToken: string) {
  const proof = await readOAuthProfileProof(db, userId, sessionToken);
  if (!proof) return null;
  const consumed = await db.verificationToken.deleteMany({ where: { token: proof.token, identifier: proof.identifier, expires: { gt: new Date() } } });
  return consumed.count === 1 ? proof.expires : null;
}
