import { activeDeviceLostResponse, withActiveDeviceWrite } from "@/lib/activeDeviceRequest";
import { NextResponse } from "next/server";
import { requireUser } from "@/lib/api";
import { prisma } from "@/lib/db";
import { checkRateLimit } from "@/lib/rate-limit";
import { aggregateQualityReports, isQualityAdmin, QUALITY_RETENTION_MS, validateQualityCounts } from "@/lib/assistant/qualityReport";

export const runtime = "nodejs";
function json(data: object, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });
}
async function account(req: Request) {
  const auth = await requireUser().catch(() => null);
  if (!auth) return json({ error: "Session unavailable." }, 503);
  if (auth.error) return auth.error;
  if (req.headers.get("X-Karma-Account") !== auth.user.id) return json({ error: "Account changed." }, 403);
  return auth.user.id;
}
const admin = (id: string) => isQualityAdmin(id, process.env.KARMA_QUALITY_ADMIN_USER_IDS);
const purge = (now: Date) => prisma.assistantQualityReport.deleteMany({ where: { expiresAt: { lte: now } } });

export async function GET(req: Request) {
  const userId = await account(req); if (typeof userId !== "string") return userId;
  const aggregate = new URL(req.url).searchParams.get("aggregate") === "1";
  if (aggregate && !admin(userId)) return json({ error: "Forbidden." }, 403);
  if (!checkRateLimit(`quality-read:${userId}`, 20, 60_000).allowed) return json({ error: "Try again shortly." }, 429);
  try {
    const now = new Date(); await purge(now);
    if (aggregate) {
      const reports = await prisma.assistantQualityReport.findMany({ where: { expiresAt: { gt: now } }, select: { counts: true }, take: 1001 });
      if (reports.length > 1000) return json({ error: "Aggregate capacity exceeded." }, 503);
      // Audit the authorized read; never log report contents or session credentials.
      console.info(JSON.stringify({ event: "quality.aggregate.read", actor: userId, at: now.toISOString() }));
      return json(aggregateQualityReports(reports.map(report => report.counts)));
    }
    const report = await prisma.assistantQualityReport.findFirst({ where: { userId, expiresAt: { gt: now } }, select: { submittedAt: true, expiresAt: true } });
    return json({ report, canViewAggregate: admin(userId) });
  } catch { return json({ error: "Quality reports unavailable." }, 503); }
}

export async function POST(req: Request) {
  const userId = await account(req); if (typeof userId !== "string") return userId;
  if (!checkRateLimit(`quality-write:${userId}`, 10, 60_000).allowed) return json({ error: "Try again shortly." }, 429);
  if (Number(req.headers.get("content-length")) > 32768) return json({ error: "Report too large." }, 413);
  // Read at most 32 KiB, including when Content-Length is absent.
  const reader = req.body?.getReader(); if (!reader) return json({ error: "Missing report." }, 400);
  const decoder = new TextDecoder(); let bytes = 0, raw = "";
  try {
    for (;;) {
      const part = await reader.read(); if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > 32768) { await reader.cancel().catch(() => undefined); return json({ error: "Report too large." }, 413); }
      raw += decoder.decode(part.value, { stream: true });
    }
    raw += decoder.decode();
  } catch { return json({ error: "Invalid report." }, 400); }
  finally { reader.releaseLock(); }
  let body: unknown; try { body = JSON.parse(raw); } catch { return json({ error: "Invalid report." }, 400); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "Invalid report." }, 400);
  const value = body as Record<string, unknown>;
  const counts = validateQualityCounts(value.counts);
  if (Object.keys(value).length !== 2 || value.consent !== true || !counts) return json({ error: "Review and consent to a valid counts-only report." }, 400);
  try {
    const now = new Date(); const expiresAt = new Date(now.getTime() + QUALITY_RETENTION_MS);
    await purge(now);
    const report = await withActiveDeviceWrite(userId, tx => tx.assistantQualityReport.upsert({ where: { userId }, create: { userId, counts, submittedAt: now, expiresAt }, update: { counts, submittedAt: now, expiresAt }, select: { submittedAt: true, expiresAt: true } }));
    return json({ report }, 201);
  } catch (error) { return activeDeviceLostResponse(error) ?? json({ error: "Report not saved." }, 503); }
}

export async function DELETE(req: Request) {
  const userId = await account(req); if (typeof userId !== "string") return userId;
  try { await withActiveDeviceWrite(userId, tx => tx.assistantQualityReport.deleteMany({ where: { userId } })); return json({ deleted: true }); }
  catch (error) { return activeDeviceLostResponse(error) ?? json({ error: "Report could not be deleted." }, 503); }
}
