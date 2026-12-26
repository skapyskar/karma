import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/api";

export async function GET(request: Request) {
  try {
    const { user, error } = await requireUser();
    if (error) return error;
    const account = request.headers.get("X-Karma-Account");
    if (account && account !== user.id) return NextResponse.json({ error: "Session account changed" }, { status: 403 });

    const [memberships, pendingInvites] = await Promise.all([
      prisma.famMembership.findMany({
        where: { userId: user.id },
        include: { fam: { include: { _count: { select: { memberships: true } } } } },
        orderBy: { joinedAt: "asc" },
      }),
      prisma.famInvite.findMany({
        where: { invitedUserId: user.id, status: "PENDING", expiresAt: { gt: new Date() } },
        select: { id: true, status: true, expiresAt: true, fam: { select: { id: true, name: true, icon: true } } },
        orderBy: { createdAt: "desc" },
      }),
    ]);

    return NextResponse.json({ success: true, memberships, pendingInvites }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (err) {
    console.error("List my fams error:", err);
    return NextResponse.json({ error: "Failed to load your Fams" }, { status: 500 });
  }
}
