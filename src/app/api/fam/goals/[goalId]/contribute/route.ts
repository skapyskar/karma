import { NextResponse } from "next/server";
import { activeDeviceLostResponse } from "@/lib/activeDeviceRequest";
import { requireUser } from "@/lib/api";
import { checkAndUnlockAchievements, logActivity } from "@/lib/fam";
import { validFamContributionOperationId, withFamContributionReceipt } from "@/lib/famContributionReceipt";

export async function POST(request: Request, { params }: { params: Promise<{ goalId: string }> }) {
  try {
    const { user, error } = await requireUser();
    if (error) return error;
    const { goalId } = await params;

    const body = await request.json();
    const amount = Number(body?.amount);
    if (!Number.isSafeInteger(amount) || amount <= 0 || amount > 1000000000) {
      return NextResponse.json({ error: "amount must be a positive whole number no greater than 1,000,000,000" }, { status: 400 });
    }
    const operationId = body?.operationId;
    if (operationId !== undefined && !validFamContributionOperationId(operationId)) {
      return NextResponse.json({ error: "operationId must be a UUID" }, { status: 400 });
    }

    return await withFamContributionReceipt({ userId: user.id, operationId,
      toolName: "fam_goal_contribution", targetId: goalId, amount }, async tx => {
      const goal = await tx.famGoal.findUnique({ where: { id: goalId } });
      if (!goal) return { status: 404, body: { error: "Goal not found" } };
      if (goal.status !== "ACTIVE") return { status: 400, body: { error: "This goal isn't active" } };
      const membership = await tx.famMembership.findUnique({ where: { userId_famId: { userId: user.id, famId: goal.famId } } });
      if (!membership) return { status: 403, body: { error: "Not a member of this Fam" } };

      const newValue = Math.min(goal.targetValue, goal.currentValue + amount);
      const isComplete = newValue >= goal.targetValue;
      const update = await tx.famGoal.updateMany({
        where: { id: goalId, status: "ACTIVE", currentValue: goal.currentValue },
        data: { currentValue: newValue, status: isComplete ? "COMPLETED" : "ACTIVE",
          completedAt: isComplete ? new Date() : null },
      });
      if (!update.count) return { status: 409, body: { error: "Goal progress changed. Refresh Fam and preview the contribution again." } };

      if (isComplete) {
        await logActivity(goal.famId, "GOAL_COMPLETED", `Goal completed: "${goal.description}"`, user.id, tx);
        await checkAndUnlockAchievements(goal.famId, tx);
      }
      return { status: 200, body: { success: true, currentValue: newValue, completed: isComplete } };
    });
  } catch (err) {
    const lost = activeDeviceLostResponse(err);
    if (lost) return lost;
    console.error("Contribute to goal error:", err);
    return NextResponse.json({ error: "Failed to contribute. If the result is uncertain, retry the same confirmation." }, { status: 500 });
  }
}
