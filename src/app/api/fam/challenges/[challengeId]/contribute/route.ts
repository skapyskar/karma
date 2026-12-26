import { NextResponse } from "next/server";
import { activeDeviceLostResponse } from "@/lib/activeDeviceRequest";
import { requireUser } from "@/lib/api";
import { logActivity } from "@/lib/fam";
import { CHALLENGE_WIN_COINS, CHALLENGE_WIN_XP } from "@/lib/fam-constants";
import { validFamContributionOperationId, withFamContributionReceipt } from "@/lib/famContributionReceipt";

export async function POST(request: Request, { params }: { params: Promise<{ challengeId: string }> }) {
  try {
    const { user, error } = await requireUser();
    if (error) return error;
    const { challengeId } = await params;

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
      toolName: "fam_challenge_contribution", targetId: challengeId, amount }, async tx => {
      const challenge = await tx.famChallenge.findUnique({ where: { id: challengeId } });
      if (!challenge) return { status: 404, body: { error: "Challenge not found" } };
      if (challenge.status !== "ACTIVE") return { status: 400, body: { error: "This challenge isn't active" } };

      const isChallenger = challenge.challengerId === user.id;
      const isOpponent = challenge.opponentId === user.id;
      if (!isChallenger && !isOpponent) return { status: 403, body: { error: "You're not part of this challenge" } };

      const nextChallengerProgress = isChallenger
        ? Math.min(challenge.target, challenge.challengerProgress + amount)
        : challenge.challengerProgress;
      const nextOpponentProgress = isOpponent
        ? Math.min(challenge.target, challenge.opponentProgress + amount)
        : challenge.opponentProgress;
      const challengerWon = nextChallengerProgress >= challenge.target;
      const opponentWon = nextOpponentProgress >= challenge.target;
      const winnerId = challengerWon ? challenge.challengerId : opponentWon ? challenge.opponentId : null;

      const updated = await tx.famChallenge.updateMany({
        where: { id: challengeId, status: "ACTIVE", challengerProgress: challenge.challengerProgress,
          opponentProgress: challenge.opponentProgress },
        data: { challengerProgress: nextChallengerProgress, opponentProgress: nextOpponentProgress,
          status: winnerId ? "COMPLETED" : "ACTIVE", winnerId, resolvedAt: winnerId ? new Date() : null },
      });
      if (!updated.count) return { status: 409, body: { error: "Challenge progress changed. Refresh Fam and preview the contribution again." } };

      if (winnerId) {
        const winner = await tx.user.update({
          where: { id: winnerId },
          data: { coins: { increment: CHALLENGE_WIN_COINS }, xp: { increment: CHALLENGE_WIN_XP } },
          select: { username: true, name: true },
        });
        const label = winner.username ? `@${winner.username}` : winner.name || "A member";
        await logActivity(challenge.famId, "CHALLENGE_WON",
          `${label} won the challenge "${challenge.metric}" (+${CHALLENGE_WIN_XP} XP, +${CHALLENGE_WIN_COINS} coins)`, user.id, tx);
      }

      return { status: 200, body: { success: true, challengerProgress: nextChallengerProgress,
        opponentProgress: nextOpponentProgress, winnerId } };
    });
  } catch (err) {
    const lost = activeDeviceLostResponse(err);
    if (lost) return lost;
    console.error("Contribute to challenge error:", err);
    return NextResponse.json({ error: "Failed to contribute. If the result is uncertain, retry the same confirmation." }, { status: 500 });
  }
}
