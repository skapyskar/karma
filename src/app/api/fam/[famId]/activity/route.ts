import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/api";
import { requireRole, readFamActivity } from "@/lib/fam";

export async function GET(request: Request, { params }: { params: Promise<{ famId: string }> }) {
  try {
    const { user, error } = await requireUser();
    if (error) return error;
    const { famId } = await params;
    const url = new URL(request.url);
    const beforeCreatedAt = url.searchParams.get("beforeCreatedAt");
    const beforeId = url.searchParams.get("beforeId");
    if ((beforeCreatedAt === null) !== (beforeId === null) ||
        (beforeCreatedAt !== null && (!Number.isFinite(Date.parse(beforeCreatedAt)) || beforeId!.length < 1 || beforeId!.length > 100))) {
      return NextResponse.json({ error: "Invalid activity cursor." }, { status: 400, headers: { "Cache-Control": "no-store" } });
    }

    const roleCheck = await requireRole(user.id, famId, ["OWNER", "ADMIN", "MEMBER"]);
    if (roleCheck.error) return roleCheck.error;

    const page = await readFamActivity(famId, prisma, beforeCreatedAt && beforeId ? { createdAt: beforeCreatedAt, id: beforeId } : undefined);

    return NextResponse.json({ success: true, ...page }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("List activity error:", err);
    return NextResponse.json({ error: "Failed to load activity" }, { status: 500 });
  }
}
