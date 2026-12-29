import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/api";
import { requireRole, readFamAchievements } from "@/lib/fam";

export async function GET(request: Request, { params }: { params: Promise<{ famId: string }> }) {
  try {
    const { user, error } = await requireUser();
    if (error) return error;
    const { famId } = await params;

    const roleCheck = await requireRole(user.id, famId, ["OWNER", "ADMIN", "MEMBER"]);
    if (roleCheck.error) return roleCheck.error;

    const achievements = await readFamAchievements(famId, prisma);

    return NextResponse.json({ success: true, achievements });
  } catch (err) {
    console.error("List achievements error:", err);
    return NextResponse.json({ error: "Failed to load achievements" }, { status: 500 });
  }
}
