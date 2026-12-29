import { NextResponse } from "next/server";
import { activeDeviceLostResponse } from "@/lib/activeDeviceRequest";
import { withFamMembershipTransaction } from "@/lib/famMembershipTransaction";
import { requireUser } from "@/lib/api";
import { getMembership, logActivity } from "@/lib/fam";

export async function POST(request: Request, { params }: { params: Promise<{ famId: string }> }) {
  try {
    const { user, error } = await requireUser();
    if (error) return error;
    const account = request.headers.get("X-Karma-Account");
    if (account && account !== user.id) return NextResponse.json({ error: "Session account changed" }, { status: 403 });
    const { famId } = await params;

    return await withFamMembershipTransaction(user.id, famId, async tx => {
      const membership = await getMembership(user.id, famId, tx);
      if (!membership) {
        return NextResponse.json({ error: "You're not a member of this Fam" }, { status: 404 });
      }
      const fam = await tx.fam.findUniqueOrThrow({ where: { id: famId }, select: { ownerId: true } });
      if (membership.role === "OWNER" || fam.ownerId === user.id) {
        return NextResponse.json(
          { error: "Transfer ownership or delete the Fam before leaving" },
          { status: 400 }
        );
      }

      await tx.famMembership.delete({ where: { userId_famId: { userId: user.id, famId } } });

      const label = user.username ? `@${user.username}` : user.name || "A member";
      await logActivity(famId, "MEMBER_LEFT", `${label} left the Fam`, user.id, tx);

      return NextResponse.json({ success: true });
    });
  } catch (err) {
    const lost = activeDeviceLostResponse(err);
    if (lost) return lost;
    console.error("Leave fam error:", err);
    return NextResponse.json({ error: "Failed to leave Fam" }, { status: 500 });
  }
}
