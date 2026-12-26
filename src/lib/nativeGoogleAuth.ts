import { createHash, randomBytes } from "node:crypto";
import { OAuth2Client } from "google-auth-library";
import { NextResponse } from "next/server";
import { prisma } from "./db";
import { createSessionResponse } from "./auth-session";
import { OAUTH_PROFILE_WINDOW_MS } from "./oauthProfileProof";
import { consumeAuthAttempt } from "./authAttemptLimit";
import { generatedUsername } from "./username";
import { nativeGoogleSecretPattern, validGoogleServerClientId, verifiedNativeGoogleIdentity } from "./nativeGooglePolicy";

const google = new OAuth2Client();
const prefix = "android-native-google:";
const hash = (value: string) => createHash("sha256").update(value).digest("base64url");
const error = (message: string, status: number) => NextResponse.json({ error: message }, { status, headers: { "Cache-Control": "no-store" } });

export async function nativeGoogleExchange(body: Record<string, unknown>) {
  // Use the existing server-side Web OAuth client ID, never a caller-supplied audience.
  const audience = process.env.GOOGLE_CLIENT_ID;
  if (!validGoogleServerClientId(audience)) return error("Native Google sign-in is not configured.", 503);
  if (body.mode === "native-google-challenge") {
    if (typeof body.challenge !== "string" || !nativeGoogleSecretPattern.test(body.challenge)) return error("Invalid sign-in request.", 400);
    const nonce = randomBytes(32).toString("base64url");
    const now = new Date();
    await prisma.verificationToken.deleteMany({ where: { identifier: { startsWith: prefix }, expires: { lte: now } } });
    await prisma.verificationToken.create({ data: { identifier: prefix + body.challenge, token: hash(nonce), expires: new Date(now.getTime() + 5 * 60_000) } });
    return NextResponse.json({ serverClientId: audience, nonce }, { headers: { "Cache-Control": "no-store" } });
  }
  if (body.mode !== "native-google-exchange" || typeof body.idToken !== "string" || body.idToken.length > 6500 ||
    typeof body.verifier !== "string" || !nativeGoogleSecretPattern.test(body.verifier)) return error("Invalid sign-in request.", 400);
  let identity: ReturnType<typeof verifiedNativeGoogleIdentity>;
  try {
    const ticket = await google.verifyIdToken({ idToken: body.idToken, audience });
    identity = verifiedNativeGoogleIdentity(ticket.getPayload(), audience);
  } catch { return error("Google could not verify this sign-in. Please retry.", 401); }
  if (!identity) return error("Invalid Google identity.", 401);
  const verified = identity;
  const identifier = prefix + hash(body.verifier);
  const token = hash(verified.nonce);
  const key = { provider: "google", providerAccountId: identity.sub };
  const challenge = await prisma.verificationToken.findUnique({ where: { token } });
  if (!challenge || challenge.identifier !== identifier || challenge.expires <= new Date()) return error("This sign-in expired. Start again.", 401);
  // Never link accounts by email, even if Google marks the email as verified.
  const linked = await prisma.account.findUnique({ where: { provider_providerAccountId: key }, select: { userId: true } });
  if (!linked) {
    const quota = await consumeAuthAttempt("signup-global");
    if (quota !== "allowed") return error(quota === "limited" ? "Too many account creation attempts." : "Sign-in temporarily unavailable.", quota === "limited" ? 429 : 503);
  }
  try {
    return await prisma.$transaction(async tx => {
      const used = await tx.verificationToken.deleteMany({ where: { identifier, token, expires: { gt: new Date() } } });
      if (used.count !== 1) return error("This sign-in expired. Start again.", 401);
      const existing = await tx.account.findUnique({ where: { provider_providerAccountId: key }, select: { userId: true } });
      let userId: string;
      if (linked && linked.userId !== existing?.userId) return error("Account changed. Start sign-in again.", 409);
      if (existing) {
        userId = existing.userId;
        await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
        const live = await tx.account.findUnique({ where: { provider_providerAccountId: key }, select: { userId: true } });
        if (live?.userId !== userId) return error("Account changed. Start sign-in again.", 409);
        const user = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { username: true, name: true } });
        if (!user.username) await tx.user.update({ where: { id: userId }, data: { username: generatedUsername(user.name, randomBytes(5).toString("hex")) } });
      } else {
        if (!verified.email) return error("Google did not provide a verified email for account creation.", 403);
        if (await tx.user.findFirst({ where: { email: { equals: verified.email, mode: "insensitive" } }, select: { id: true } })) {
          return error("An account already uses this email. Sign in using your original method; accounts are not automatically linked.", 409);
        }
        const user = await tx.user.create({ data: { email: verified.email, name: verified.name, username: generatedUsername(verified.name, randomBytes(5).toString("hex")),
          accounts: { create: { ...key, type: "oauth" } } }, select: { id: true } });
        userId = user.id;
      }
      // Existing credential-change authorization uses the same short-lived OAuth proof.
      return createSessionResponse(userId, tx, new Date(Date.now() + OAUTH_PROFILE_WINDOW_MS));
    });
  } catch (e: unknown) {
    if (typeof e === "object" && e !== null && "code" in e && e.code === "P2002") return error("Account already exists or changed. Start sign-in again using your original method.", 409);
    return error("Google sign-in temporarily unavailable.", 503);
  }
}
