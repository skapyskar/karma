import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "@/lib/api";
import { SESSION_COOKIE_NAME, SESSION_COOKIE_OPTIONS } from "@/lib/auth-session";
import { prisma } from "@/lib/db";

export async function POST(request: NextRequest) {
  const auth = await requireUser({ allowWithoutLease: true });
  if (auth.error) return auth.error;
  if (request.headers.get("X-Karma-Account") !== auth.user.id) {
    return NextResponse.json({ error: "Account mismatch" }, { status: 403 });
  }
  const sessionToken = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  if (sessionToken) await prisma.session.deleteMany({ where: { userId: auth.user.id, sessionToken } });
  const res = NextResponse.json({ success: true });
  res.cookies.set(SESSION_COOKIE_NAME, "", { ...SESSION_COOKIE_OPTIONS, maxAge: 0 });
  return res;
}
