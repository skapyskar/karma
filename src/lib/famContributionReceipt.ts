import { NextResponse } from "next/server";
import { Prisma } from "../../prisma/generated/client";
import { withActiveDeviceWrite } from "@/lib/activeDeviceRequest";
import { assistantOperationFingerprint } from "@/lib/assistant/operationReceipt";

type ContributionResult = { status: number; body: Record<string, unknown> };

/**
 * Run one Fam contribution and its durable assistant receipt in the same DB
 * transaction. Replaying the same account-scoped operation ID returns the
 * original result without applying progress or rewards twice.
 */
export async function withFamContributionReceipt(args: {
  userId: string;
  operationId?: string;
  requestId?: string;
  toolName: "fam_goal_contribution" | "fam_challenge_contribution";
  targetId: string;
  amount: number;
}, operation: (tx: Prisma.TransactionClient) => Promise<ContributionResult>) {
  const fingerprint = assistantOperationFingerprint(args.toolName, { targetId: args.targetId, amount: args.amount });
  const result = await withActiveDeviceWrite(args.userId, async (tx): Promise<ContributionResult> => {
    if (args.operationId) {
      const existing = await tx.assistantActionLog.findUnique({
        where: { userId_operationId: { userId: args.userId, operationId: args.operationId } },
        select: { toolName: true, operationFingerprint: true, resultJson: true },
      });
      if (existing) {
        if (existing.toolName !== args.toolName || existing.operationFingerprint !== fingerprint) {
          return { status: 409, body: { error: "This confirmation ID was already used for a different contribution." } };
        }
        const saved = existing.resultJson;
        if (!saved || typeof saved !== "object" || Array.isArray(saved)) {
          return { status: 409, body: { error: "The saved contribution receipt is incomplete. Check Fam before retrying." } };
        }
        return { status: 200, body: { ...(saved as Record<string, unknown>), replayed: true } };
      }
    }

    const outcome = await operation(tx);
    if (outcome.status < 200 || outcome.status >= 300 || !args.operationId) return outcome;
    await tx.assistantActionLog.create({ data: {
      userId: args.userId,
      requestId: args.requestId,
      operationId: args.operationId,
      operationFingerprint: fingerprint,
      toolName: args.toolName,
      argsJson: { targetId: args.targetId, amount: args.amount },
      resultJson: outcome.body as Prisma.InputJsonValue,
      undoJson: Prisma.DbNull,
    } });
    return outcome;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  return NextResponse.json(result.body, { status: result.status });
}

export function validFamContributionOperationId(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}
