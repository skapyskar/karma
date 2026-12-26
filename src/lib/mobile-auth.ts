import { createHash, randomBytes } from "node:crypto";
import { prisma } from "./db";
import { createSessionResponse } from "./auth-session";
import { consumeOAuthProfileProof } from "./oauthProfileProof";
import { ensureOAuthUsername } from "./accountUsername";

export const mobileSecretPattern = /^[A-Za-z0-9_-]{43}$/;

function hash(value: string) {
  return createHash("sha256").update(value).digest("base64url");
}

export async function issueMobileCode(userId: string, challenge: string, browserSessionToken = "") {
  const code = randomBytes(32).toString("base64url");
  const now = new Date();
  const linked = await prisma.account.findFirst({ where: { userId, provider: { in: ["google", "github"] } }, select: { id: true } });
  if (linked) await ensureOAuthUsername(userId);
  await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
    await tx.verificationToken.deleteMany({ where: { identifier: { startsWith: "android:" }, expires: { lte: now } } });
    const freshUntil = linked ? await consumeOAuthProfileProof(tx, userId, browserSessionToken) : null;
    await tx.verificationToken.create({ data: {
      identifier: `android:${challenge}:${userId}${freshUntil ? `:oauth:${freshUntil.getTime()}` : ""}`, token: hash(code), expires: new Date(now.getTime() + 120_000),
    } });
  });
  return code;
}

export async function exchangeMobileCode(code: string, verifier: string) {
  const token = hash(code);
  const prefix = `android:${hash(verifier)}:`;
  return prisma.$transaction(async tx => {
    const entry = await tx.verificationToken.findUnique({ where: { token } });
    if (!entry?.identifier.startsWith(prefix)) return null;
    const payload = entry.identifier.slice(prefix.length);
    const match = /^([^:]+)(?::oauth:(\d+))?$/.exec(payload);
    if (!match) return null;
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${match[1]} FOR UPDATE`;
    const removed = await tx.verificationToken.deleteMany({
      where: { token, identifier: entry.identifier, expires: { gt: new Date() } },
    });
    if (removed.count !== 1) return null;
    const freshUntil = match[2] ? new Date(Number(match[2])) : undefined;
    return createSessionResponse(match[1], tx, freshUntil);
  });
}
