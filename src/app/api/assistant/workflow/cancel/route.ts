import { activeDeviceLostResponse } from "@/lib/activeDeviceRequest";
import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "@/lib/api";
import { checkRateLimit } from "@/lib/rate-limit";
import { requestAssistantWorkflowCancellation } from "@/lib/assistant/workflow";

export async function POST(req: NextRequest) {
  const auth = await requireUser().catch(() => null);
  if (!auth) return NextResponse.json({ error: "Karma could not check your session." }, { status: 503 });
  if (auth.error) return auth.error;
  if (req.headers.get("X-Karma-Account") !== auth.user.id) {
    return NextResponse.json({ error: "Session account changed. Sign in again." }, { status: 403 });
  }
  const input = await req.json().catch(() => null) as { requestId?: unknown; preventLateStart?: unknown } | null;
  if (typeof input?.requestId !== "string" || !/^[a-zA-Z0-9_-]{8,100}$/.test(input.requestId)) {
    return NextResponse.json({ error: "Assistant request ID is invalid." }, { status: 400 });
  }
  try {
    const reserve = input.preventLateStart === true;
    if (reserve && !checkRateLimit(`assistant-cancel:${auth.user.id}`, 30, 60_000).allowed) {
      return NextResponse.json({ error: "Too many cancellation requests." }, { status: 429 });
    }
    const result = await requestAssistantWorkflowCancellation(auth.user.id, input.requestId, reserve);
    return result.found
      ? NextResponse.json({ status: result.status })
      : NextResponse.json({ error: "No saved workflow exists for this request." }, { status: 404 });
  } catch (error) {
    const lost = activeDeviceLostResponse(error);
    if (lost) return lost;
    return NextResponse.json({ error: "Could not record the cancellation request." }, { status: 503 });
  }
}
