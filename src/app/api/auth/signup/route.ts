import { consumeAuthAttempt } from "@/lib/authAttemptLimit";
import { readBoundedJson } from "@/lib/boundedJson";
import { NextRequest, NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/db";
import { normalizeUsername, validateUsername } from "@/lib/username";
import { validatePassword } from "@/lib/password";
import { createSessionResponse } from "@/lib/auth-session";
import { checkRateLimit, clientKeyFor } from "@/lib/rate-limit";

const MAX_ATTEMPTS = 5;
const WINDOW_MS = 60 * 60_000;

// Direct username+password account creation — no OAuth, no email required.
// The placeholder email exists only because `User.email` is a required unique
// column shared with the OAuth path; it's never shown to the user or used to
// send mail. Username, not email, is this account's real identity.
function placeholderEmail(): string {
  return `${randomUUID()}@users.karma.local`;
}

export async function POST(req: NextRequest) {
  const quota = await consumeAuthAttempt("signup-global");
  if (quota !== "allowed") return NextResponse.json({ error: quota === "limited" ? "Too many attempts. Try again later." : "Sign-in temporarily unavailable." }, { status: quota === "limited" ? 429 : 503 });
  const rateLimit = checkRateLimit(`signup:${clientKeyFor(req)}`, MAX_ATTEMPTS, WINDOW_MS);
  if (!rateLimit.allowed) {
    return NextResponse.json(
      { error: `Too many attempts. Try again in ${Math.ceil(rateLimit.retryAfterSeconds / 60)}m.` },
      { status: 429 }
    );
  }

  const parsed = await readBoundedJson(req);
  if ("status" in parsed) return NextResponse.json({ error: "Invalid or oversized request." }, { status: parsed.status });
  const body = parsed.body;
  const rawUsername = typeof body?.username === "string" ? body.username : "";
  const password = typeof body?.password === "string" ? body.password : "";

  const username = normalizeUsername(rawUsername);
  const usernameError = validateUsername(username);
  if (usernameError) {
    return NextResponse.json({ error: usernameError }, { status: 400 });
  }

  const passwordError = validatePassword(password);
  if (passwordError) {
    return NextResponse.json({ error: passwordError }, { status: 400 });
  }

  const hashed = await bcrypt.hash(password, 10);

  let user;
  try {
    user = await prisma.user.create({
      data: { username, password: hashed, email: placeholderEmail(), name: username },
    });
  } catch (e: unknown) {
    if (typeof e === "object" && e !== null && "code" in e && e.code === "P2002") {
      return NextResponse.json({ error: "That username is already taken." }, { status: 409 });
    }
    throw e;
  }

  return createSessionResponse(user.id);
}
