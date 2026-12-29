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
  const body = input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : null;
  const notificationIds = body?.notificationIds;
  const scheduledAt = typeof body?.scheduledAt === "string" ? new Date(body.scheduledAt) : null;
  const repeatDays = body?.repeatDays;
  if (!body || typeof body.deviceId !== "string" || !/^[0-9a-f-]{36}$/i.test(body.deviceId) ||
      !Array.isArray(notificationIds) || notificationIds.length < 1 || notificationIds.length > 8 ||
      notificationIds.some(id => typeof id !== "number" || !Number.isSafeInteger(id) || id < 1 || id > 2_147_483_647) ||
      new Set(notificationIds).size !== notificationIds.length || !scheduledAt || !Number.isFinite(scheduledAt.getTime()) ||
      scheduledAt.toISOString() !== body.scheduledAt || !(repeatDays === null || typeof repeatDays === "string" && repeatDays.length <= 13)) {
    return json({ error: "Choose a valid device schedule." }, 400);
  }
  const deviceId = body.deviceId;
  const expectedIds = notificationIds as number[];
  const sortedExpectedIds = [...expectedIds].sort((a, b) => a - b);
  const sameIds = (current: number[]) => {
    if (current.length !== sortedExpectedIds.length) return false;
    const sortedCurrentIds = [...current].sort((a, b) => a - b);
    return sortedCurrentIds.every((id, index) => id === sortedExpectedIds[index]);
  };
  try {
    const result = await withActiveDeviceWrite(userId, async tx => {
      const reminder = await tx.reminder.findFirst({ where: { id: reminderId, userId },
        select: { id: true, scheduledAt: true, repeatDays: true,
          deliveries: { select: { id: true, deviceId: true, notificationId: true, notificationIds: true, status: true, updatedAt: true } } } });
      if (!reminder) return { error: "That reminder is no longer available.", status: 404 } as const;
      if (reminder.scheduledAt.toISOString() !== body.scheduledAt || reminder.repeatDays !== repeatDays) {
        return { error: "The reminder schedule changed. Refresh the reminder list before cancelling.", status: 409 } as const;
      }
      const delivery = reminder.deliveries.find(item => item.deviceId === deviceId);
      if (!delivery) return { error: "This device has no recorded schedule for that reminder.", status: 404 } as const;
      const currentIds = delivery.notificationIds.length ? delivery.notificationIds : [delivery.notificationId];
      if (!sameIds(currentIds)) return { error: "This device schedule changed. Refresh the reminder list before cancelling.", status: 409 } as const;
      if (delivery.status !== "cancelled") {
        const updated = await tx.reminderDelivery.updateMany({ where: { id: delivery.id, status: delivery.status, updatedAt: delivery.updatedAt },
          data: { status: "cancelled" } });
        if (updated.count !== 1) return { error: "The device schedule changed during cancellation. Refresh before retrying.", status: 409 } as const;
      }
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
