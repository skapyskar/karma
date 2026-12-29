import { NextResponse } from "next/server";
import { activeDeviceLostResponse } from "@/lib/activeDeviceRequest";
import { withFamMembershipTransaction } from "@/lib/famMembershipTransaction";
import { requireUser } from "@/lib/api";
import { requireRole, logActivity } from "@/lib/fam";

const ROLE_RANK = { OWNER: 0, ADMIN: 1, MEMBER: 2 } as const;

export async function POST(request: Request, { params }: { params: Promise<{ famId: string }> }) {
  try {
    const { user, error } = await requireUser();
    if (error) return error;
    const account = request.headers.get("X-Karma-Account");
    if (account && account !== user.id) return NextResponse.json({ error: "Session account changed" }, { status: 403 });
    const { famId } = await params;

    const body = await request.json();
    const targetUserId = typeof body?.userId === "string" ? body.userId : "";
    if (!targetUserId) {
      return NextResponse.json({ error: "userId required" }, { status: 400 });
    }
    if (targetUserId === user.id) {
      return NextResponse.json({ error: "Use the leave endpoint to remove yourself" }, { status: 400 });
    }

    return await withFamMembershipTransaction(user.id, famId, async tx => {
      const roleCheck = await requireRole(user.id, famId, ["OWNER", "ADMIN"], tx);
      if (roleCheck.error) return roleCheck.error;

      const target = await tx.famMembership.findUnique({
        where: { userId_famId: { userId: targetUserId, famId } },
        include: { user: { select: { username: true, name: true } } },
      });
      if (!target) {
        return NextResponse.json({ error: "That user isn't a member" }, { status: 404 });
      }

      // Admins may only kick Members; Owner may kick anyone but themselves.
      const fam = await tx.fam.findUniqueOrThrow({ where: { id: famId }, select: { ownerId: true } });
      if (fam.ownerId === targetUserId || ROLE_RANK[target.role] <= ROLE_RANK[roleCheck.membership.role]) {
        return NextResponse.json({ error: "Insufficient permissions to remove this member" }, { status: 403 });
      }

      await tx.famMembership.delete({ where: { userId_famId: { userId: targetUserId, famId } } });

      const label = target.user.username ? `@${target.user.username}` : target.user.name || "A member";
      await logActivity(famId, "MEMBER_LEFT", `${label} was removed from the Fam`, user.id, tx);

      return NextResponse.json({ success: true });
    });
  } catch (err) {
    const lost = activeDeviceLostResponse(err);
    if (lost) return lost;
    console.error("Kick member error:", err);
    return NextResponse.json({ error: "Failed to remove member" }, { status: 500 });
  }
}
