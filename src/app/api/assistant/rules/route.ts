import { activeDeviceLostResponse, withActiveDeviceWrite } from "@/lib/activeDeviceRequest";
import { NextResponse } from "next/server";
import { requireUser } from "@/lib/api";
import { prisma } from "@/lib/db";
import { checkRateLimit } from "@/lib/rate-limit";
import { validateAssistantRule } from "@/lib/assistant/rulePolicy";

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

async function readBody(req: Request) {
  const length = Number(req.headers.get("content-length"));
  if (Number.isFinite(length) && length > 8_192) return null;
  const raw = await req.text().catch(() => "");
  if (new TextEncoder().encode(raw).byteLength > 8_192) return null;
  try {
    const value: unknown = JSON.parse(raw);
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch { return null; }
}

function limited(userId: string) {
  return !checkRateLimit(`assistant-rules:${userId}`, 30, 60_000).allowed;
}

function present<T extends { weekdays: string | null }>(rule: T) {
  return { ...rule, weekdays: rule.weekdays ? rule.weekdays.split(",").map(Number) : [] };
}

export async function GET(req: Request) {
  const userId = await authorize(req);
  if (typeof userId !== "string") return userId;
  if (!checkRateLimit(`assistant-rules-read:${userId}`, 60, 60_000).allowed) return json({ error: "Too many rule reads. Try again shortly." }, 429);
  try {
    const rules = await prisma.assistantRule.findMany({ where: { userId, deletedAt: null }, orderBy: { updatedAt: "desc" }, take: 30,
      select: { id: true, name: true, triggerType: true, actionType: true, notificationTitle: true, notificationBody: true,
        timeZone: true, triggerTime: true, weekdays: true, quietHoursStart: true, quietHoursEnd: true, maxPerDay: true,
        enabled: true, expiresAt: true, deletedAt: true, version: true, createdAt: true, updatedAt: true,
        events: { orderBy: { occurredAt: "desc" }, take: 10, select: { id: true, eventKey: true, triggerType: true, state: true, outcome: true, occurredAt: true, completedAt: true } } } });
    return json({ rules: rules.map(present) });
  } catch { return json({ error: "Skar rules are temporarily unavailable." }, 503); }
}

export async function POST(req: Request) {
  const userId = await authorize(req);
  if (typeof userId !== "string") return userId;
  if (limited(userId)) return json({ error: "Too many rule changes. Try again shortly." }, 429);
  const body = await readBody(req);
  if (!body || body.confirmed !== true) return json({ error: "Review and confirm this rule before saving it." }, 409);
  const validated = validateAssistantRule(body.definition);
  if (!validated.valid) return json({ error: validated.error }, 400);
  try {
    return await withActiveDeviceWrite(userId, async tx => {
      const count = await tx.assistantRule.count({ where: { userId, deletedAt: null } });
      if (count >= 20) return json({ error: "You can keep up to 20 active or disabled rules. Remove one before adding another." }, 409);
      const d = validated.definition;
      const rule = await tx.assistantRule.create({ data: {
        userId, name: d.name, triggerType: d.triggerType, actionType: "NOTIFY",
        notificationTitle: d.notificationTitle, notificationBody: d.notificationBody,
        timeZone: d.timeZone, triggerTime: d.triggerTime, weekdays: d.weekdays.length ? d.weekdays.join(",") : null,
        quietHoursStart: d.quietHoursStart, quietHoursEnd: d.quietHoursEnd, maxPerDay: d.maxPerDay,
        expiresAt: d.expiresAt ? new Date(d.expiresAt) : null,
      } });
      return json({ rule: present({ ...rule, events: [] }) }, 201);
    });
  } catch (error) {
    const lost = activeDeviceLostResponse(error);
    if (lost) return lost;
    return json({ error: "Could not save this rule." }, 503);
  }
}

export async function PATCH(req: Request) {
  const userId = await authorize(req);
  if (typeof userId !== "string") return userId;
  if (limited(userId)) return json({ error: "Too many rule changes. Try again shortly." }, 429);
  const body = await readBody(req);
  if (!body || typeof body.id !== "string" || body.id.length > 100 || !Number.isSafeInteger(body.expectedVersion) || Number(body.expectedVersion) < 1 || typeof body.enabled !== "boolean") {
    return json({ error: "Choose a rule, its current version, and enabled state." }, 400);
  }
  try {
    return await withActiveDeviceWrite(userId, async tx => {
      const changed = await tx.assistantRule.updateMany({ where: { id: body.id as string, userId, version: Number(body.expectedVersion), deletedAt: null },
        data: { enabled: body.enabled as boolean, version: { increment: 1 } } });
      if (!changed.count) return json({ error: "This rule changed or no longer exists. Refresh the list." }, 409);
      const rule = await tx.assistantRule.findFirstOrThrow({ where: { id: body.id as string, userId, deletedAt: null },
        include: { events: { orderBy: { occurredAt: "desc" }, take: 10 } } });
      return json({ rule: present(rule) });
    });
  } catch (error) {
    const lost = activeDeviceLostResponse(error);
    if (lost) return lost;
    return json({ error: "Could not update this rule." }, 503);
  }
}

export async function PUT(req: Request) {
  const userId = await authorize(req);
  if (typeof userId !== "string") return userId;
  if (limited(userId)) return json({ error: "Too many rule changes. Try again shortly." }, 429);
  const body = await readBody(req);
  if (!body || body.confirmed !== true || typeof body.id !== "string" || body.id.length > 100 || !Number.isSafeInteger(body.expectedVersion)) {
    return json({ error: "Review the change and include the rule's current version." }, 409);
  }
  const validated = validateAssistantRule(body.definition);
  if (!validated.valid) return json({ error: validated.error }, 400);
  try {
    return await withActiveDeviceWrite(userId, async tx => {
      const d = validated.definition;
      const changed = await tx.assistantRule.updateMany({ where: { id: body.id as string, userId, version: Number(body.expectedVersion), deletedAt: null }, data: {
        name: d.name, triggerType: d.triggerType, actionType: "NOTIFY", notificationTitle: d.notificationTitle,
        notificationBody: d.notificationBody, timeZone: d.timeZone, triggerTime: d.triggerTime,
        weekdays: d.weekdays.length ? d.weekdays.join(",") : null, quietHoursStart: d.quietHoursStart, quietHoursEnd: d.quietHoursEnd,
        maxPerDay: d.maxPerDay, expiresAt: d.expiresAt ? new Date(d.expiresAt) : null, version: { increment: 1 },
      } });
      if (!changed.count) return json({ error: "This rule changed or no longer exists. Refresh the list." }, 409);
      const rule = await tx.assistantRule.findFirstOrThrow({ where: { id: body.id as string, userId, deletedAt: null },
        include: { events: { orderBy: { occurredAt: "desc" }, take: 10 } } });
      return json({ rule: present(rule) });
    });
  } catch (error) {
    const lost = activeDeviceLostResponse(error);
    if (lost) return lost;
    return json({ error: "Could not update this rule." }, 503);
  }
}

export async function DELETE(req: Request) {
  const userId = await authorize(req);
  if (typeof userId !== "string") return userId;
  if (limited(userId)) return json({ error: "Too many rule changes. Try again shortly." }, 429);
  const body = await readBody(req);
  if (!body || body.confirmed !== true || typeof body.id !== "string" || body.id.length > 100 || !Number.isSafeInteger(body.expectedVersion)) {
    return json({ error: "Confirm removal with the rule's current version." }, 409);
  }
  try {
    return await withActiveDeviceWrite(userId, async tx => {
      const result = await tx.assistantRule.updateMany({ where: { id: body.id as string, userId, version: Number(body.expectedVersion), deletedAt: null },
        data: { enabled: false, deletedAt: new Date(), version: { increment: 1 } } });
      return result.count ? json({ deleted: true, historyRetained: true }) : json({ error: "This rule changed or no longer exists." }, 409);
    });
  } catch (error) {
    const lost = activeDeviceLostResponse(error);
    if (lost) return lost;
    return json({ error: "Could not remove this rule." }, 503);
  }
}
