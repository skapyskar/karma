import { NextResponse } from "next/server";
import { activeDeviceLostResponse } from "@/lib/activeDeviceRequest";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/api";
import { withFamMembershipTransaction } from "@/lib/famMembershipTransaction";
import { logActivity, checkAndUnlockAchievements } from "@/lib/fam";

export async function POST(request: Request) {
  try {
    const { user, error } = await requireUser();
    if (error) return error;
    const account = request.headers.get("X-Karma-Account");
    if (account && account !== user.id) return NextResponse.json({ error: "Session account changed" }, { status: 403 });

    const body = await request.json();
    const inviteId = typeof body?.inviteId === "string" ? body.inviteId : "";
    const action = body?.action === "accept" || body?.action === "decline" ? body.action : null;

    if (!inviteId || !action) {
      return NextResponse.json({ error: "inviteId and action are required" }, { status: 400 });
    }

    // Resolve the immutable Fam ID, then re-read invite status under its lock.
    const pointer = await prisma.famInvite.findUnique({ where: { id: inviteId }, select: { famId: true } });
    if (!pointer) return NextResponse.json({ error: "Invite not found or already resolved" }, { status: 404 });
    return await withFamMembershipTransaction(user.id, pointer.famId, async tx => {
      const invite = await tx.famInvite.findUnique({ where: { id: inviteId } });
      if (!invite || invite.status !== "PENDING") {
        return NextResponse.json({ error: "Invite not found or already resolved" }, { status: 404 });
      }

      // A targeted invite may only be resolved by its target; a link invite (invitedUserId
      // null) may be resolved by anyone holding it.
      if (invite.invitedUserId && invite.invitedUserId !== user.id) {
        return NextResponse.json({ error: "This invite isn't for you" }, { status: 403 });
      }

      // Revoked authority cannot be used to admit a new member.
      const inviter = await tx.famMembership.findUnique({
        where: { userId_famId: { userId: invite.invitedById, famId: invite.famId } },
      });
      if (!inviter || !["OWNER", "ADMIN"].includes(inviter.role)) {
        return NextResponse.json({ error: "Invite issuer no longer has permission" }, { status: 403 });
      }
      if (invite.expiresAt <= new Date()) {
        await tx.famInvite.update({ where: { id: inviteId }, data: { status: "EXPIRED" } });
        return NextResponse.json({ error: "Invite has expired" }, { status: 410 });
      }

      if (action === "decline") {
        await tx.famInvite.update({ where: { id: inviteId }, data: { status: "DECLINED" } });
        return NextResponse.json({ success: true });
      }

      const alreadyMember = await tx.famMembership.findUnique({
        where: { userId_famId: { userId: user.id, famId: invite.famId } },
      });
      if (alreadyMember) {
        await tx.famInvite.update({ where: { id: inviteId }, data: { status: "ACCEPTED" } });
        return NextResponse.json({ success: true, alreadyMember: true });
      }

      await tx.famMembership.create({ data: { userId: user.id, famId: invite.famId, role: "MEMBER" } });
      await tx.famInvite.update({ where: { id: inviteId }, data: { status: "ACCEPTED" } });

      const label = user.username ? `@${user.username}` : user.name || "A new member";
      await logActivity(invite.famId, "MEMBER_JOINED", `${label} joined the Fam`, user.id, tx);
      await checkAndUnlockAchievements(invite.famId, tx);

      return NextResponse.json({ success: true });
    });
  } catch (err) {
    const lost = activeDeviceLostResponse(err);
    if (lost) return lost;
    console.error("Respond to invite error:", err);
    return NextResponse.json({ error: "Failed to respond to invite" }, { status: 500 });
  }
}
