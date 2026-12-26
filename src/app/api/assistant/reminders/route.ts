import { activeDeviceLostResponse, withActiveDeviceWrite } from "@/lib/activeDeviceRequest";
import { NextResponse } from "next/server";
import { requireUser } from "@/lib/api";
import { checkRateLimit } from "@/lib/rate-limit";
import { ReminderCreateError, createReminderForUser, findActiveRemindersForUser, findReminderByRequestId } from "@/lib/assistant/reminderService";

export const runtime = "nodejs";

function json(data: object, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

async function authorize(req: Request) {
  const auth = await requireUser().catch(() => null);
  if (!auth) return json({ error: "Karma could not check your session. Try again." }, 503);
  if (auth.error) return auth.error;
  if (req.headers.get("X-Karma-Account") !== auth.user.id) return json({ error: "Session account changed. Sign in again." }, 403);
  return auth.user.id;
}

async function body(req: Request) {
  const length = Number(req.headers.get("content-length"));
  if (Number.isFinite(length) && length > 4096) return null;
  const raw = await req.text().catch(() => "");
  if (new TextEncoder().encode(raw).byteLength > 4096) return null;
  try { return JSON.parse(raw) as unknown; } catch { return null; }
}

export async function GET(req: Request) {
  const userId = await authorize(req);
  if (typeof userId !== "string") return userId;
  try {
    const ids = new URL(req.url).searchParams.getAll("clientRequestId");
    if (ids.length) {
      if (ids.length !== 1 || !/^[A-Za-z0-9_-]{12,80}$/.test(ids[0])) return json({ error: "Invalid reminder request ID." }, 400);
      if (!checkRateLimit(`assistant-reminder-evidence:${userId}`, 30, 60_000).allowed) return json({ error: "Too many reminder lookups. Try again shortly." }, 429);
      const reminder = await findReminderByRequestId(userId, ids[0]);
      return reminder ? json({ reminder }) : json({ error: "No matching saved reminder found." }, 404);
    }
    const reminders = await findActiveRemindersForUser(userId);
    return json({ reminders });
  } catch { return json({ error: "Reminders are temporarily unavailable." }, 503); }
}

export async function POST(req: Request) {
  const userId = await authorize(req);
  if (typeof userId !== "string") return userId;
  if (!checkRateLimit(`assistant-reminders:${userId}`, 30, 60_000).allowed) return json({ error: "Too many reminder requests. Try again shortly." }, 429);
  const input = await body(req);
  try {
    const created = await withActiveDeviceWrite(userId, tx => createReminderForUser(userId, input, tx));
    return json(created, created.reused ? 200 : 201);
  } catch (error) {
    const lost = activeDeviceLostResponse(error);
    if (lost) return lost;
    if (error instanceof ReminderCreateError) return json({ error: error.message }, error.status);
    return json({ error: "Could not save this reminder." }, 503);
  }
}
