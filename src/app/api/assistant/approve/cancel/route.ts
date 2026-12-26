import { NextResponse } from "next/server";
import { requireUser } from "@/lib/api";
import { invalidatePendingApproval } from "@/lib/assistant/approval";

export async function POST(request: Request) {
  const auth = await requireUser().catch(() => null);
  if (!auth) return NextResponse.json({ error: "Karma could not check your session." }, { status: 503 });
  if (auth.error) return auth.error;
  if (request.headers.get("X-Karma-Account") !== auth.user.id) {
    return NextResponse.json({ error: "Session account changed. Sign in again to continue." }, { status: 403 });
  }
  const body = await request.json().catch(() => null);
  if (typeof body?.approvalId !== "string" || !body.approvalId || body.approvalId.length > 100) {
    return NextResponse.json({ error: "Missing or invalid approval ID." }, { status: 400 });
  }
  return NextResponse.json(await invalidatePendingApproval(auth.user.id, body.approvalId));
}
