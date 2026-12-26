import { NextResponse } from "next/server";
import { activeDeviceLostResponse } from "@/lib/activeDeviceRequest";
import { withFamMembershipTransaction } from "@/lib/famMembershipTransaction";
import { requireUser } from "@/lib/api";
import { requireRole } from "@/lib/fam";

export async function POST(request: Request, { params }: { params: Promise<{ famId: string }> }) {
  try {
    const { user, error } = await requireUser();
    if (error) return error;
    const { famId } = await params;

    const body = await request.json();
    const newOwnerId = typeof body?.newOwnerId === "string" ? body.newOwnerId : "";
    if (!newOwnerId || newOwnerId === user.id) {
      return NextResponse.json({ error: "newOwnerId (a different member) required" }, { status: 400 });
    }

    return await withFamMembershipTransaction(user.id, famId, async tx => {
      const roleCheck = await requireRole(user.id, famId, ["OWNER"], tx);
      if (roleCheck.error) return roleCheck.error;

      const newOwnerMembership = await tx.famMembership.findUnique({
        where: { userId_famId: { userId: newOwnerId, famId } },
      });
      if (!newOwnerMembership) {
        return NextResponse.json({ error: "That user isn't a member of this Fam" }, { status: 404 });
      }

      const fam = await tx.fam.findUniqueOrThrow({ where: { id: famId }, select: { ownerId: true } });
      if (fam.ownerId !== user.id) return NextResponse.json({ error: "Ownership changed" }, { status: 409 });
      await tx.fam.update({ where: { id: famId }, data: { ownerId: newOwnerId } });
      await tx.famMembership.update({
        where: { userId_famId: { userId: newOwnerId, famId } }, data: { role: "OWNER" },
      });
      await tx.famMembership.update({
        where: { userId_famId: { userId: user.id, famId } }, data: { role: "ADMIN" },
      });

      return NextResponse.json({ success: true });
    });
  } catch (err) {
    const lost = activeDeviceLostResponse(err);
    if (lost) return lost;
    console.error("Transfer ownership error:", err);
    return NextResponse.json({ error: "Failed to transfer ownership" }, { status: 500 });
  }
}
