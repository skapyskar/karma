import { activeDeviceLostResponse, withActiveDeviceWrite } from "@/lib/activeDeviceRequest";
import { NextResponse } from "next/server";
import { requireUser } from "@/lib/api";
import { checkRateLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";

function json(data: object, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: Request) {
  const auth = await requireUser().catch(() => null);
  if (!auth) return json({ error: "Karma could not check your session. Try again." }, 503);
  if (auth.error) return auth.error;
  const userId = auth.user.id;
  if (req.headers.get("X-Karma-Account") !== userId) return json({ error: "Session account changed. Sign in again." }, 403);
  if (!checkRateLimit(`assistant-rule-event-receipts:${userId}`, 60, 60_000).allowed) return json({ error: "Too many rule receipts. Try again shortly." }, 429);
  const raw = await req.text().catch(() => "");
  if (new TextEncoder().encode(raw).byteLength > 2048) return json({ error: "Rule receipt is too large." }, 413);
  let body: Record<string, unknown>;
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("shape");
    body = value as Record<string, unknown>;
  } catch { return json({ error: "Enter a valid rule receipt." }, 400); }
  if (typeof body.ruleId !== "string" || body.ruleId.length > 100 || typeof body.eventKey !== "string" || body.eventKey.length > 120 || !["SCHEDULED", "FAILED"].includes(String(body.state))) {
    return json({ error: "Enter the rule event and a scheduled/failed state." }, 400);
  }
  const outcome = typeof body.outcome === "string" ? body.outcome.slice(0, 240) : null;
  try {
    return await withActiveDeviceWrite(userId, async tx => {
      const event = await tx.assistantRuleEvent.findFirst({ where: { eventKey: body.eventKey as string, ruleId: body.ruleId as string, rule: { userId, deletedAt: null } } });
      if (!event || event.state !== "CLAIMED") return json({ error: "That rule event is not awaiting a device receipt." }, 409);
      const updated = await tx.assistantRuleEvent.updateMany({ where: { id: event.id, state: "CLAIMED" }, data: {
        state: body.state as string, outcome, completedAt: new Date(),
      } });
      if (!updated.count) return json({ error: "That rule event already has a receipt." }, 409);
      return json({ accepted: true, scheduled: body.state === "SCHEDULED", deliveryConfirmed: false });
    });
  } catch (error) {
    const lost = activeDeviceLostResponse(error);
    if (lost) return lost;
    return json({ error: "Could not save the device rule receipt." }, 503);
  }
}
