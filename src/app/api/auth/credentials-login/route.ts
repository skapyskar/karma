import { consumeAuthAttempt } from "@/lib/authAttemptLimit";
import { readBoundedJson } from "@/lib/boundedJson";
import { NextRequest, NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { prisma } from "@/lib/db";
import { createSessionResponse } from "@/lib/auth-session";
import { checkRateLimit, clientKeyFor } from "@/lib/rate-limit";

const MAX_ATTEMPTS = 8;
const WINDOW_MS = 5 * 60_000;

// Compared against when the username doesn't exist, so both branches cost one
// bcrypt verify and response timing can't be used to enumerate usernames.
// (Hash of a random UUID; matches the cost factor used at signup.)
const DUMMY_HASH = "$2b$10$2hQ3c7/Fk7p0npSM1HPRNexwlLDv18fi8FuKQUVmEEsdOFKY9hC8i";

export async function POST(req: NextRequest) {
  const quota = await consumeAuthAttempt("login-global");
  if (quota !== "allowed") return NextResponse.json({ error: quota === "limited" ? "Too many attempts. Try again later." : "Sign-in temporarily unavailable." }, { status: quota === "limited" ? 429 : 503 });
  const rateLimit = checkRateLimit(`login:${clientKeyFor(req)}`, MAX_ATTEMPTS, WINDOW_MS);
  if (!rateLimit.allowed) {
    return NextResponse.json(
      { error: `Too many attempts. Try again in ${rateLimit.retryAfterSeconds}s.` },
      { status: 429 }
    );
  }

  const parsed = await readBoundedJson(req);
  if ("status" in parsed) return NextResponse.json({ error: "Invalid or oversized request." }, { status: parsed.status });
  const body = parsed.body;
  const username = typeof body?.username === "string" ? body.username.trim().toLowerCase() : "";
  const password = typeof body?.password === "string" ? body.password : "";

  if (!username || username.length > 128 || !password || password.length > 1024) {
    return NextResponse.json({ error: "Username and password are required" }, { status: 400 });
  }

  const nameQuota = await consumeAuthAttempt("login-name", username);
  if (nameQuota !== "allowed") return NextResponse.json({ error: nameQuota === "limited" ? "Too many attempts. Try again later." : "Sign-in temporarily unavailable." }, { status: nameQuota === "limited" ? 429 : 503 });
  const user = await prisma.user.findUnique({ where: { username } });

  const valid = await bcrypt.compare(password, user?.password ?? DUMMY_HASH);
  if (!user?.password || !valid) {
    return NextResponse.json({ error: "Invalid username or password" }, { status: 401 });
  }

  // Serialize against credential changes; a previously verified stale hash cannot create a new session.
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${user.id} FOR UPDATE`;
    const live = await tx.user.findUnique({ where: { id: user.id }, select: { password: true, username: true } });
    if (!live || live.password !== user.password || live.username !== username) return NextResponse.json({ error: "Invalid username or password" }, { status: 401 });
    return createSessionResponse(user.id, tx);
  });
}
