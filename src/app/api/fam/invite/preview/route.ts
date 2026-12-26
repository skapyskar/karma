import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/api";
import { parseFamInviteLink } from "@/lib/famInviteLink";

export async function POST(request: Request) {
  try {
    const { user, error } = await requireUser();
    if (error) return error;
    const account = request.headers.get("X-Karma-Account");
    if (account && account !== user.id) return NextResponse.json({ error: "Session account changed" }, { status: 403 });
    const body = await request.json();
    const id = typeof body?.inviteId === "string" ? parseFamInviteLink(body.inviteId) : null;
    if (!id) return NextResponse.json({ error: "Invalid invitation" }, { status: 400 });
    const invite = await prisma.famInvite.findFirst({ where: { id, status: "PENDING", invitedUserId: null, expiresAt: { gt: new Date() } }, select: { famId: true, invitedById: true, expiresAt: true, fam: { select: { name: true } } } });
    if (invite) {
      const issuer = await prisma.famMembership.findUnique({ where: { userId_famId: { userId: invite.invitedById, famId: invite.famId } }, select: { role: true } });
      if (issuer && ["OWNER", "ADMIN"].includes(issuer.role)) return NextResponse.json({ success: true, fam: invite.fam, expiresAt: invite.expiresAt }, { headers: { "Cache-Control": "no-store" } });
    }
    return NextResponse.json({ error: "Invitation unavailable" }, { status: 404 });
  } catch { return NextResponse.json({ error: "Could not check invitation" }, { status: 500 }); }
}
