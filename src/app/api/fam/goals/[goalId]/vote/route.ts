import { NextResponse } from "next/server";
import { activeDeviceLostResponse } from "@/lib/activeDeviceRequest";
import { withFamMembershipTransaction } from "@/lib/famMembershipTransaction";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/api";
import { getMembership, logActivity } from "@/lib/fam";

export async function POST(request: Request, { params }: { params: Promise<{ goalId: string }> }) {
  try {
    const { user, error } = await requireUser();
    if (error) return error;
    const { goalId } = await params;

    const body = await request.json();
    const approve = body?.approve === true;

    const pointer = await prisma.famGoal.findUnique({ where: { id: goalId }, select: { famId: true } });
    if (!pointer) return NextResponse.json({ error: "Goal not found" }, { status: 404 });
    return await withFamMembershipTransaction(user.id, pointer.famId, async tx => {
      const goal = await tx.famGoal.findUnique({ where: { id: goalId } });
      if (!goal) {
        return NextResponse.json({ error: "Goal not found" }, { status: 404 });
      }
      if (goal.status !== "PROPOSED") {
        return NextResponse.json({ error: "This goal is no longer open for voting" }, { status: 400 });
      }

      const membership = await getMembership(user.id, goal.famId, tx);
      if (!membership) {
        return NextResponse.json({ error: "Not a member of this Fam" }, { status: 403 });
      }

      await tx.famGoalVote.upsert({
        where: { goalId_userId: { goalId, userId: user.id } },
        update: { approve },
        create: { goalId, userId: user.id, approve },
      });

      // 50%+ of current active members approving activates the goal.
      const [memberCount, approveCount] = await Promise.all([
        tx.famMembership.count({ where: { famId: goal.famId } }),
        tx.famGoalVote.count({ where: { goalId, approve: true } }),
      ]);

      let activated = false;
      if (approveCount / memberCount >= 0.5) {
        const updated = await tx.famGoal.updateMany({
          where: { id: goalId, status: "PROPOSED" },
          data: { status: "ACTIVE", activatedAt: new Date() },
        });
        if (updated.count === 1) {
          activated = true;
          await logActivity(goal.famId, "GOAL_ACTIVATED", `Goal activated: "${goal.description}"`, undefined, tx);
        }
      }

      return NextResponse.json({ success: true, activated });
    });
  } catch (err) {
    const lost = activeDeviceLostResponse(err);
    if (lost) return lost;
    console.error("Vote on goal error:", err);
    return NextResponse.json({ error: "Failed to vote" }, { status: 500 });
  }
}
