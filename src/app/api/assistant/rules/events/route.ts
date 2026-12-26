import { activeDeviceLostResponse, withActiveDeviceWrite } from "@/lib/activeDeviceRequest";
import { NextResponse } from "next/server";
import { requireUser } from "@/lib/api";
import { prisma } from "@/lib/db";
import { checkRateLimit } from "@/lib/rate-limit";
import { ASSISTANT_RULE_TRIGGERS, evaluateAssistantRule, type AssistantRuleTrigger } from "@/lib/assistant/rulePolicy";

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
  if (Number.isFinite(length) && length > 2048) return null;
  const raw = await req.text().catch(() => "");
  if (new TextEncoder().encode(raw).byteLength > 2048) return null;
  try {
    const value: unknown = JSON.parse(raw);
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch { return null; }
}

function localDateKey(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(date);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function isRuleTrigger(value: unknown): value is AssistantRuleTrigger {
  return typeof value === "string" && (ASSISTANT_RULE_TRIGGERS as readonly string[]).includes(value);
}

export async function POST(req: Request) {
  const userId = await authorize(req);
  if (typeof userId !== "string") return userId;
  if (!checkRateLimit(`assistant-rule-events:${userId}`, 30, 60_000).allowed) return json({ error: "Too many automation events. Try again shortly." }, 429);
  const body = await readBody(req);
  const triggerType = body?.triggerType;
  const eventKey = body?.eventKey;
  const source = body?.source;
  const occurredAt = new Date(String(body?.occurredAt ?? ""));
  if (!body || !isRuleTrigger(triggerType) || typeof eventKey !== "string" || !/^[A-Za-z0-9:_-]{1,120}$/.test(eventKey) || !Number.isFinite(occurredAt.getTime())) {
    return json({ error: "Enter a supported event type, event key, and timestamp." }, 400);
  }
  if (source !== undefined && source !== "local_delivery") return json({ error: "Unsupported rule event source." }, 400);
  const now = Date.now();
  if (occurredAt.getTime() > now + 60_000 || occurredAt.getTime() < now - 3 * 60 * 60_000) return json({ error: "This event is outside the allowed time window." }, 400);
  try {
    const rules = await prisma.assistantRule.findMany({ where: { userId, enabled: true, deletedAt: null, triggerType }, take: 50 });
    const notifications: Array<{ ruleId: string; eventKey: string; title: string; body: string }> = [];
    for (const rule of rules) {
      const deliveredLocally = source === "local_delivery" && ["DAY_START", "DAY_END", "WEEK_REVIEW"].includes(triggerType);
      const result = await withActiveDeviceWrite(userId, async tx => {
        // Serialize event evaluation per rule so concurrent distinct events cannot exceed maxPerDay.
        await tx.$queryRaw`SELECT "id" FROM "AssistantRule" WHERE "id" = ${rule.id} AND "userId" = ${userId} FOR UPDATE`;
        const currentRule = await tx.assistantRule.findFirst({ where: { id: rule.id, userId, enabled: true, deletedAt: null } });
        if (!currentRule) return null;
        const existing = await tx.assistantRuleEvent.findUnique({ where: { ruleId_eventKey: { ruleId: rule.id, eventKey } } });
        if (existing && existing.state !== "FAILED") return null;
        const recent = await tx.assistantRuleEvent.findMany({ where: { ruleId: rule.id, occurredAt: { gte: new Date(occurredAt.getTime() - 36 * 60 * 60_000) } },
          select: { occurredAt: true, state: true }, take: 250 });
        const date = localDateKey(occurredAt, currentRule.timeZone);
        const priorCountToday = recent.filter(item => ["CLAIMED", "SCHEDULED", "DELIVERED"].includes(item.state) && localDateKey(item.occurredAt, currentRule.timeZone) === date).length;
        const evaluation = evaluateAssistantRule(currentRule, { triggerType, occurredAt }, { priorCountToday, now });
        const confirmedLocalDelivery = deliveredLocally && evaluation.state === "READY";
        const nextState = evaluation.state === "READY" ? confirmedLocalDelivery ? "DELIVERED" : "CLAIMED" : evaluation.state;
        if (existing) {
          const reclaimed = await tx.assistantRuleEvent.updateMany({ where: { id: existing.id, state: "FAILED" }, data: {
            triggerType, state: nextState, outcome: confirmedLocalDelivery ? "Local notification received by the app; OS delivery is not independently verified." : evaluation.outcome,
            occurredAt, createdAt: new Date(now), completedAt: evaluation.state === "READY" && !deliveredLocally ? null : new Date(now),
          } });
          if (!reclaimed.count) return null;
        } else {
          await tx.assistantRuleEvent.create({ data: { ruleId: rule.id, eventKey, triggerType,
            state: nextState, outcome: confirmedLocalDelivery ? "Local notification received by the app; OS delivery is not independently verified." : evaluation.outcome, occurredAt,
            completedAt: evaluation.state === "READY" && !deliveredLocally ? null : new Date(now) } });
        }
        if (evaluation.state === "EXPIRED") await tx.assistantRule.updateMany({ where: { id: rule.id, userId, version: currentRule.version }, data: { enabled: false, version: { increment: 1 } } });
        return { evaluation, deliveredLocally, rule: currentRule };
      });
      if (!result) continue;
      if (result.evaluation.state === "READY" && !result.deliveredLocally) notifications.push({ ruleId: rule.id, eventKey, title: result.rule.notificationTitle, body: result.rule.notificationBody });
    }
    return json({ notifications });
  } catch (error) {
    const lost = activeDeviceLostResponse(error);
    if (lost) return lost;
    return json({ error: "Skar could not evaluate these rules." }, 503);
  }
}
