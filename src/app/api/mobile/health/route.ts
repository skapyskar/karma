import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { activeDeviceEnforced } from "@/lib/activeDeviceRequest";

export const dynamic = "force-dynamic";

export async function GET() {
  let status: "ready" | "schema_pending" | "unavailable";
  try {
    const [row] = await prisma.$queryRaw<Array<{ ready: boolean }>>`
      SELECT
        to_regclass('"VerificationToken"') IS NOT NULL AND
        to_regclass('"AuthAttemptLimit"') IS NOT NULL AND
        (${process.env.KARMA_ENFORCE_ACTIVE_DEVICE !== "1"}::boolean OR to_regclass('"ActiveDeviceLease"') IS NOT NULL) AND
        to_regclass('"AssistantQualityReport"') IS NOT NULL AND
        EXISTS (SELECT 1 FROM pg_attribute
          WHERE attrelid = to_regclass('"AssistantSettings"') AND attname = 'memoryAutoVersion' AND NOT attisdropped) AND
        EXISTS (SELECT 1 FROM pg_attribute
          WHERE attrelid = to_regclass('"AssistantSettings"') AND attname = 'sessionSyncVersion' AND NOT attisdropped) AND
        to_regclass('"Session"') IS NOT NULL AND
        to_regclass('"SyncMutation"') IS NOT NULL AND
        to_regclass('"TaskChange"') IS NOT NULL AND
        to_regclass('"TaskChangeClock"') IS NOT NULL AND
        to_regclass('"TaskTombstone"') IS NOT NULL AND
        to_regclass('"TaskReward"') IS NOT NULL AND
        to_regclass('"AssistantActionLog"') IS NOT NULL AND
        EXISTS (SELECT 1 FROM pg_attribute
          WHERE attrelid = to_regclass('"Task"') AND attname = 'version' AND NOT attisdropped) AND
        EXISTS (SELECT 1 FROM pg_attribute
          WHERE attrelid = to_regclass('"Task"') AND attname = 'venue' AND NOT attisdropped) AND
        EXISTS (SELECT 1 FROM pg_trigger
          WHERE tgrelid = to_regclass('"Task"') AND tgname = 'karma_task_changed' AND tgenabled IN ('O', 'A'))
        AS ready
    `;
    status = row?.ready ? "ready" : "schema_pending";
  } catch {
    status = "unavailable";
  }
  return NextResponse.json({ status, assistantBackgroundTextProtocol: "background-text-v1", assistantChatRetention: "all-v1", assistantBackgroundCompletionProtocol: "completion-plan-v1", assistantBackgroundActionProtocol: "action-plan-v1", ...(activeDeviceEnforced() ? { activeDeviceEnforced: true } : {}) }, {
    status: status === "ready" ? 200 : 503,
    headers: { "Cache-Control": "no-store" },
  });
}
