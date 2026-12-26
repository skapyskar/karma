import { consumeAuthAttempt } from "@/lib/authAttemptLimit";
import { readBoundedJson } from "@/lib/boundedJson";
import { NextRequest, NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { requireUser } from "@/lib/api";
import { prisma } from "@/lib/db";
import { assertActiveDeviceTransaction, activeDeviceLostResponse } from "@/lib/activeDeviceRequest";
import { normalizeUsername, validateUsername } from "@/lib/username";
import { validatePassword } from "@/lib/password";
import { SESSION_COOKIE_NAME } from "@/lib/auth-session";
import { consumeOAuthProfileProof, readOAuthProfileProof } from "@/lib/oauthProfileProof";
import { checkRateLimit } from "@/lib/rate-limit";

const errorReply = (error: string, status: number) => NextResponse.json({ error }, { status });

export async function GET(req: NextRequest) {
  const auth = await requireUser();
  if (auth.error) return auth.error;
  const user = auth.user;
  if (req.headers.get("X-Karma-Account") !== user.id) return errorReply("Account mismatch", 403);
  const proof = !user.password && await readOAuthProfileProof(prisma, user.id, req.cookies.get(SESSION_COOKIE_NAME)?.value ?? "");
  return NextResponse.json({ username: user.username, hasPassword: !!user.password, recentOAuth: !!proof }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: NextRequest) {
  const auth = await requireUser();
  if (auth.error) return auth.error;
  const user = auth.user;
  if (req.headers.get("X-Karma-Account") !== user.id) return errorReply("Account mismatch. Reload your account settings.", 403);
  if (!checkRateLimit(`profile:${user.id}`, 8, 5 * 60_000).allowed) return errorReply("Too many attempts. Try again later.", 429);
  const sessionToken = req.cookies.get(SESSION_COOKIE_NAME)?.value ?? "";
  if (!sessionToken) return errorReply("Sign in again to change credentials.", 403);
  const quota = await consumeAuthAttempt("profile-user", user.id);
  if (quota !== "allowed") return NextResponse.json({ error: quota === "limited" ? "Too many attempts. Try again later." : "Sign-in temporarily unavailable." }, { status: quota === "limited" ? 429 : 503 });
  const parsed = await readBoundedJson(req);
  if ("status" in parsed) return NextResponse.json({ error: "Invalid or oversized request." }, { status: parsed.status });
  const body = parsed.body;
  if (!body || typeof body.username !== "string" || (body.password !== undefined && typeof body.password !== "string")) return errorReply("Invalid credential request", 400);
  const username = normalizeUsername(body.username);
  const password = typeof body.password === "string" ? body.password : "";
  const usernameError = validateUsername(username);
  if (usernameError) return errorReply(usernameError, 400);
  if (password) {
    const passwordError = validatePassword(password);
    if (passwordError) return errorReply(passwordError, 400);
  }
  if (user.password) {
    // Existing credentials cannot be replaced by an OAuth session alone.
    if (typeof body.currentPassword !== "string" || body.currentPassword.length > 1024 || !await bcrypt.compare(body.currentPassword, user.password)) {
      return errorReply("Current password is incorrect.", 403);
    }
  } else if (!await readOAuthProfileProof(prisma, user.id, sessionToken)) {
    return errorReply("Sign out and sign in with Google or GitHub again to set up credentials.", 403);
  }
  const hashed = password ? await bcrypt.hash(password, 10) : user.password;
  try {
    const outcome = await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${user.id} FOR UPDATE`;
      await assertActiveDeviceTransaction(tx, user.id);
      const live = await tx.user.findUnique({ where: { id: user.id }, select: { password: true, username: true } });
      const session = await tx.session.findUnique({ where: { sessionToken }, select: { userId: true, expires: true } });
      if (!live || !session || session.userId !== user.id || session.expires <= new Date()) return "reauth";
      if (live.password !== user.password || live.username !== user.username) return "conflict";
      if (!live.password && !await consumeOAuthProfileProof(tx, user.id, sessionToken)) return "reauth";
      await tx.user.update({ where: { id: user.id }, data: { username, password: hashed } });
      if (password) {
        await tx.session.deleteMany({ where: { userId: user.id, sessionToken: { not: sessionToken } } });
        await tx.verificationToken.deleteMany({ where: { OR: [
          { identifier: `profile-oauth:${user.id}` },
          { identifier: { startsWith: "android:", endsWith: `:${user.id}` } },
          { identifier: { startsWith: "android:", contains: `:${user.id}:oauth:` } },
        ] } });
      }
      return "ok";
    });
    if (outcome === "reauth") return errorReply("Sign in again to change credentials.", 403);
    if (outcome === "conflict") return errorReply("Credentials changed in another session. Reload settings.", 409);
  } catch (e: unknown) {
    const lost = activeDeviceLostResponse(e);
    if (lost) return lost;
    if (typeof e === "object" && e !== null && "code" in e && e.code === "P2002") return errorReply("That username is already taken.", 409);
    throw e;
  }
  return NextResponse.json({ success: true, username, hasPassword: !!hashed });
}
