import { activeDeviceLostResponse, withActiveDeviceWrite } from "@/lib/activeDeviceRequest";
import { NextResponse } from "next/server";
import { requireUser } from "@/lib/api";
import { checkRateLimit } from "@/lib/rate-limit";
import { validReminderInteraction } from "@/lib/assistant/reminderPolicy";

export const runtime = "nodejs";

function json(data: object, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: Request, { params }: { params: Promise<{ reminderId: string }> }) {
  const auth = await requireUser().catch(() => null);
  if (!auth) return json({ error: "Karma could not check your session. Try again." }, 503);
  if (auth.error) return auth.error;
  const userId = auth.user.id;
  if (req.headers.get("X-Karma-Account") !== userId) return json({ error: "Session account changed. Sign in again." }, 403);
  if (!checkRateLimit(`assistant-reminders:${userId}`, 30, 60_000).allowed) return json({ error: "Too many reminder requests. Try again shortly." }, 429);
  const { reminderId } = await params;
  const size = Number(req.headers.get("content-length"));
  if (Number.isFinite(size) && size > 1024) return json({ error: "Reminder receipt is too large." }, 413);
  const raw = await req.text().catch(() => "");
  if (new TextEncoder().encode(raw).byteLength > 1024) return json({ error: "Reminder receipt is too large." }, 413);
  const input: unknown = await Promise.resolve().then(() => JSON.parse(raw)).catch(() => null);
  if (!input || typeof input !== "object" || Array.isArray(input)) return json({ error: "Invalid device schedule receipt." }, 400);
  const receipt = input as Record<string, unknown>;
  if ("action" in receipt) {
    if (!validReminderInteraction(receipt)) return json({ error: "Invalid reminder action receipt." }, 400);
    try {
      return await withActiveDeviceWrite(userId, async tx => {
        const reminder = await tx.reminder.findFirst({ where: { id: reminderId, userId },
          select: { id: true, status: true, deliveries: { where: { deviceId: receipt.deviceId },
            select: { id: true, status: true, notificationIds: true, notificationId: true } } } });
        const delivery = reminder?.deliveries[0];
        if (!reminder || reminder.status === "CANCELLED" || !delivery || delivery.status !== "scheduled" ||
            !(delivery.notificationIds.length ? delivery.notificationIds : [delivery.notificationId]).includes(receipt.notificationId)) {
          return json({ error: "This reminder action is not linked to an active device schedule." }, 404);
        }
        const actionAt = new Date(receipt.actionAt);
        await tx.reminderDelivery.updateMany({ where: { id: delivery.id, OR: [{ lastActionAt: null }, { lastActionAt: { lte: actionAt } }] }, data: {
          lastAction: receipt.action, lastActionAt: actionAt, deliveredAt: actionAt,
          snoozedUntil: receipt.action === "snoozed" ? new Date(receipt.snoozedUntil!) : null,
        } });
        return json({ recorded: true, action: receipt.action });
      });
    } catch (error) {
      const lost = activeDeviceLostResponse(error);
      if (lost) return lost;
      return json({ error: "Could not record the reminder action." }, 503);
    }
  }
  const ids = Array.isArray(receipt.notificationIds) ? receipt.notificationIds : [receipt.notificationId];
  if (typeof receipt.deviceId !== "string" || !/^[0-9a-f-]{36}$/i.test(receipt.deviceId) ||
      !ids.length || ids.length > 8 || ids.some(id => !Number.isSafeInteger(id) || Number(id) < 1 || Number(id) > 2_147_483_647) ||
      new Set(ids).size !== ids.length ||
      !["scheduled", "failed"].includes(String(receipt.status))) {
    return json({ error: "Invalid device schedule receipt." }, 400);
  }
  const deviceId = receipt.deviceId;
  const status = receipt.status as "scheduled" | "failed";
  const notificationIds = ids.map(Number);
  const notificationId = notificationIds[0];
  const reviewedRequestId = receipt.clientRequestId;
  if (reviewedRequestId !== undefined && (typeof reviewedRequestId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(reviewedRequestId) || status !== "scheduled" || receipt.notificationId !== notificationId || notificationIds.length !== 2 || notificationIds.some(id => id < 2_001_000_000 || id > 2_049_999_999))) return json({ error: "Invalid reviewed schedule receipt." }, 400);
  try {
    return await withActiveDeviceWrite(userId, async tx => {
      const reminder = await tx.reminder.findFirst({ where: { id: reminderId, userId }, select: { id: true, scheduledAt: true, status: true, clientRequestId: true, deliveries: { select: { deviceId: true, notificationId: true, notificationIds: true, status: true } } } });
      if (!reminder || reminder.status === "CANCELLED") return json({ error: "That reminder is no longer active." }, 404);
      if (reviewedRequestId !== undefined) {
        if (reminder.clientRequestId !== reviewedRequestId) return json({ error: "Reviewed reminder identity changed." }, 409);
        const same = reminder.deliveries.some((d: { deviceId: string; status: string; notificationId: number; notificationIds: number[] }) => d.deviceId === deviceId && d.status === "scheduled" && d.notificationId === notificationId && JSON.stringify(d.notificationIds) === JSON.stringify(notificationIds));
        if (same && reminder.status === "SCHEDULED") return json({ recorded: true, status });
        if (reminder.status !== "PENDING_DELIVERY" || reminder.deliveries.length || reminder.scheduledAt.getTime() <= Date.now()) return json({ error: "Reviewed schedule no longer eligible." }, 409);
      }
      await tx.reminderDelivery.upsert({
        where: { reminderId_deviceId: { reminderId: reminder.id, deviceId } },
        create: { reminderId: reminder.id, deviceId, notificationId, notificationIds,
          status, scheduledAt: status === "scheduled" ? reminder.scheduledAt : null,
          lastError: status === "failed" ? "device-schedule-failed" : null },
        update: { notificationId, notificationIds, status,
          scheduledAt: status === "scheduled" ? reminder.scheduledAt : null,
          lastError: status === "failed" ? "device-schedule-failed" : null },
      });
      const scheduled = await tx.reminderDelivery.count({ where: { reminderId: reminder.id, status: "scheduled" } });
      await tx.reminder.update({ where: { id: reminder.id, userId }, data: { status: scheduled ? "SCHEDULED" : "FAILED" } });
      return json({ recorded: true, status });
    }, reviewedRequestId !== undefined ? { isolationLevel: "Serializable" } : undefined);
  } catch (error) {
    const lost = activeDeviceLostResponse(error);
    if (lost) return lost;
    return json({ error: "Could not record the device schedule receipt." }, 503);
  }
}
