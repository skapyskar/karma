import { NextResponse } from "next/server";
import { activeDeviceLostResponse } from "@/lib/activeDeviceRequest";
import { randomBytes } from "node:crypto";
import { prisma } from "@/lib/db";
import { formatFamInviteLink, parseFamInviteLink } from "@/lib/famInviteLink";
import { withFamMembershipTransaction } from "@/lib/famMembershipTransaction";
import { requireUser } from "@/lib/api";
import { requireRole, DEFAULT_INVITE_EXPIRY_DAYS } from "@/lib/fam";
import { normalizeUsername } from "@/lib/username";

export async function POST(request: Request) {
  try {
    const { user, error } = await requireUser();
    if (error) return error;
    const account = request.headers.get("X-Karma-Account");
    if (account && account !== user.id) return NextResponse.json({ error: "Session account changed" }, { status: 403 });

    const body = await request.json();
    const famId = typeof body?.famId === "string" ? body.famId : "";
    const rawUsername = typeof body?.username === "string" ? body.username : "";

    if (!famId) {
      return NextResponse.json({ error: "famId required" }, { status: 400 });
    }

    return await withFamMembershipTransaction(user.id, famId, async tx => {
      const roleCheck = await requireRole(user.id, famId, ["OWNER", "ADMIN"], tx);
      if (roleCheck.error) return roleCheck.error;

      const expiresAt = new Date(Date.now() + DEFAULT_INVITE_EXPIRY_DAYS * 86_400_000);

      if (!rawUsername) {
        // Link-only invite — anyone with the code can accept it.
        const invite = await tx.famInvite.create({
          data: { id: randomBytes(24).toString("hex"), famId, invitedById: user.id, expiresAt },
        });
        return NextResponse.json({ success: true, invite, link: formatFamInviteLink(process.env.NEXTAUTH_URL, invite.id) });
      }

      const username = normalizeUsername(rawUsername);
      const invitedUser = await tx.user.findUnique({ where: { username } });
      if (!invitedUser) {
        return NextResponse.json({ error: "No user with that username" }, { status: 404 });
      }

      const alreadyMember = await tx.famMembership.findUnique({
        where: { userId_famId: { userId: invitedUser.id, famId } },
      });
      if (alreadyMember) {
        return NextResponse.json({ error: "That user is already in this Fam" }, { status: 400 });
      }

      const invite = await tx.famInvite.create({
        data: {
          famId,
          invitedUserId: invitedUser.id,
          invitedUsername: invitedUser.username,
          invitedById: user.id,
          expiresAt,
        },
      });

      return NextResponse.json({ success: true, invite });
    });
  } catch (err) {
    const lost = activeDeviceLostResponse(err);
    if (lost) return lost;
    console.error("Invite fam error:", err);
    return NextResponse.json({ error: "Failed to create invite" }, { status: 500 });
  }
}

// Revoking a pending link deletes it under the same Fam lock used for redemption.
export async function DELETE(request: Request) {
  try {
    const { user, error } = await requireUser();
    if (error) return error;
    const account = request.headers.get("X-Karma-Account");
    if (account && account !== user.id) return NextResponse.json({ error: "Session account changed" }, { status: 403 });
    const body = await request.json();
    const id = typeof body?.inviteId === "string" ? parseFamInviteLink(body.inviteId) : null;
    if (!id) return NextResponse.json({ error: "Invalid invitation" }, { status: 400 });
    const pointer = await prisma.famInvite.findUnique({ where: { id }, select: { famId: true } });
    if (!pointer) return NextResponse.json({ error: "Invitation not available" }, { status: 404 });
    return await withFamMembershipTransaction(user.id, pointer.famId, async tx => {
      const role = await requireRole(user.id, pointer.famId, ["OWNER", "ADMIN"], tx);
      if (role.error) return role.error;
      const removed = await tx.famInvite.deleteMany({ where: { id, famId: pointer.famId, status: "PENDING", invitedUserId: null } });
      if (!removed.count) return NextResponse.json({ error: "Invitation not available" }, { status: 404 });
      return NextResponse.json({ success: true });
    });
  } catch (err) { return activeDeviceLostResponse(err) ?? NextResponse.json({ error: "Could not revoke invitation" }, { status: 500 }); }
}
