import { activeDeviceLostResponse, withActiveDeviceWrite } from "@/lib/activeDeviceRequest";
import { NextResponse } from "next/server";
import { requireUser } from "@/lib/api";
import { checkRateLimit } from "@/lib/rate-limit";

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

export async function DELETE(req: Request, { params }: { params: Promise<{ reminderId: string }> }) {
  const userId = await authorize(req);
  if (typeof userId !== "string") return userId;
  if (!checkRateLimit(`assistant-reminders:${userId}`, 30, 60_000).allowed) return json({ error: "Too many reminder requests. Try again shortly." }, 429);
  const { reminderId } = await params;
  if (reminderId.length > 100) return json({ error: "Invalid reminder." }, 400);
  const length = Number(req.headers.get("content-length"));
  if (Number.isFinite(length) && length > 1024) return json({ error: "Reminder cancellation request is too large." }, 413);
  const raw = await req.text().catch(() => "");
  if (new TextEncoder().encode(raw).byteLength > 1024) return json({ error: "Reminder cancellation request is too large." }, 413);
  const input: unknown = await Promise.resolve().then(() => JSON.parse(raw)).catch(() => null);
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      typeof (input as Record<string, unknown>).deviceId !== "string" ||
      !/^[0-9a-f-]{36}$/i.test((input as Record<string, string>).deviceId)) {
    return json({ error: "Choose a valid device schedule." }, 400);
  }
  const deviceId = (input as Record<string, string>).deviceId;
  try {
    const result = await withActiveDeviceWrite(userId, async tx => {
      const reminder = await tx.reminder.findFirst({ where: { id: reminderId, userId },
        select: { id: true, deliveries: { select: { id: true, deviceId: true, notificationId: true, notificationIds: true, status: true } } } });
      if (!reminder) return { error: "That reminder is no longer available.", status: 404 } as const;
      const delivery = reminder.deliveries.find(item => item.deviceId === deviceId);
      if (!delivery) return { error: "This device has no recorded schedule for that reminder.", status: 404 } as const;
      await tx.reminderDelivery.update({ where: { id: delivery.id }, data: { status: "cancelled" } });
      const otherScheduled = reminder.deliveries.some(item => item.status === "scheduled" && item.deviceId !== deviceId);
      if (!otherScheduled) await tx.reminder.update({ where: { id: reminder.id, userId }, data: { status: "CANCELLED" } });
      return { cancelled: true, notificationId: delivery.notificationId, notificationIds: delivery.notificationIds.length ? delivery.notificationIds : [delivery.notificationId], localOnly: otherScheduled } as const;
    });
    if ("error" in result) return json({ error: result.error }, result.status);
    return json(result);
  } catch (error) {
    const lost = activeDeviceLostResponse(error);
    if (lost) return lost;
    return json({ error: "Could not cancel this reminder." }, 503);
  }
}
