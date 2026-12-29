import { NextResponse } from "next/server";
import { activeDeviceLostResponse } from "@/lib/activeDeviceRequest";
import { withFamMembershipTransaction } from "@/lib/famMembershipTransaction";
import { requireUser } from "@/lib/api";
import { requireRole } from "@/lib/fam";

export async function DELETE(request: Request, { params }: { params: Promise<{ famId: string }> }) {
  try {
    const { user, error } = await requireUser();
    if (error) return error;
    const account = request.headers.get("X-Karma-Account");
    if (account && account !== user.id) return NextResponse.json({ error: "Session account changed" }, { status: 403 });
    const { famId } = await params;

    return await withFamMembershipTransaction(user.id, famId, async tx => {
      const roleCheck = await requireRole(user.id, famId, ["OWNER"], tx);
      if (roleCheck.error) return roleCheck.error;

      const fam = await tx.fam.findUniqueOrThrow({ where: { id: famId }, select: { ownerId: true } });
      if (fam.ownerId !== user.id) return NextResponse.json({ error: "Ownership changed" }, { status: 409 });
      // FamMembership/FamInvite cascade-delete via the schema's onDelete: Cascade.
      await tx.fam.delete({ where: { id: famId } });
      return NextResponse.json({ success: true });
    });
  } catch (err) {
    const lost = activeDeviceLostResponse(err);
    if (lost) return lost;
    console.error("Delete fam error:", err);
    return NextResponse.json({ error: "Failed to delete Fam" }, { status: 500 });
  }
}
