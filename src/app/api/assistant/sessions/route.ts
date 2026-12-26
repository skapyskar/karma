import { NextResponse } from "next/server";
import { createHash, randomUUID } from "node:crypto";
import { Prisma } from "../../../../../prisma/generated/client";
import { readBoundedJson } from "@/lib/boundedJson";
import { isSessionConsentVersion, matchesSessionConsentVersion } from "@/lib/assistant/sessionConsent";
import { requireUser } from "@/lib/api";
import { prisma } from "@/lib/db";
import { assertActiveDeviceTransaction, activeDeviceLostResponse, activeDeviceEnforced } from "@/lib/activeDeviceRequest";
import { checkRateLimit } from "@/lib/rate-limit";
import { mergeAssistantSessions, normalizeAssistantSessions, type SyncedAssistantSession } from "@/lib/assistant/sessionSync";
import { canWriteSession, getRevision, parseSessionRevisions, revisionInput } from "@/lib/assistant/sessionRevisions";

function revisionsFor(sessions: SyncedAssistantSession[]) {
  return Object.fromEntries(sessions.map(session => [session.id, createHash("sha256").update(revisionInput(session)).digest("hex")]));
}

export const runtime = "nodejs";
const MAX_BODY_BYTES = 1_000_000;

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

async function parseBody(req: Request) {
  const parsed = await readBoundedJson(req, MAX_BODY_BYTES);
  if ("status" in parsed) return { error: json({ error: "Invalid or oversized chat sync request." }, parsed.status) } as const;
  return { body: parsed.body } as const;
}

function authorizedToSync(userId: string) {
  return checkRateLimit(`assistant-sessions:${userId}`, 30, 60_000).allowed;
}

// Serialize cloud transcript reads, uploads and consent changes for this account.
// The User row always exists even before AssistantSettings has been created.
async function lockSessionAccount(tx: Prisma.TransactionClient, userId: string) {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
  if (!rows.length) throw new Error("Session account no longer exists");
  await assertActiveDeviceTransaction(tx, userId);
}

export async function GET(req: Request) {
  const userId = await authorize(req);
  if (typeof userId !== "string") return userId;
  if (!authorizedToSync(userId)) return json({ error: "Too many chat sync requests. Try again shortly." }, 429);
  try {
    const enforced = activeDeviceEnforced();
    return await prisma.$transaction(async tx => {
      // In legacy mode this is a read snapshot, not a user-row write lock.
      // Ownership mode retains the transaction fence on every account read.
      if (enforced) await lockSessionAccount(tx, userId);
      const settings = await tx.assistantSettings.findUnique({ where: { userId }, select: { sessionSyncEnabled: true, sessionSyncVersion: true } });
      if (!settings?.sessionSyncEnabled) return json({ enabled: false, sessions: [], consentVersion: settings?.sessionSyncVersion ?? null });
      if (!settings.sessionSyncVersion) return json({ error: "Chat consent needs repair." }, 503);
      const rows = await tx.assistantSession.findMany({ where: { userId }, orderBy: { updatedAt: "desc" },
        select: { id: true, starred: true, updatedAt: true, messages: true } });
      const normalized = normalizeAssistantSessions(rows.map(row => ({ ...row, updatedAt: row.updatedAt.toISOString() })));
      if (normalized.error) return json({ error: "Saved chats need repair before they can sync." }, 503);
      return json({ enabled: true, retention: "all-v1", consentVersion: settings.sessionSyncVersion, sessions: normalized.sessions, revisions: revisionsFor(normalized.sessions) });
    }, { isolationLevel: enforced ? "ReadCommitted" : "RepeatableRead" });
  } catch (error) { return activeDeviceLostResponse(error) ?? json({ error: "Saved chats are temporarily unavailable." }, 503); }
}

export async function PATCH(req: Request) {
  const userId = await authorize(req);
  if (typeof userId !== "string") return userId;
  if (!authorizedToSync(userId)) return json({ error: "Too many chat sync requests. Try again shortly." }, 429);
  const parsed = await parseBody(req);
  if ("error" in parsed) return parsed.error;
  if (typeof parsed.body.enabled !== "boolean") return json({ error: "Choose whether chat sync is enabled." }, 400);
  const enabled = parsed.body.enabled;
  const expected = parsed.body.consentVersion;
  if (!isSessionConsentVersion(expected)) return json({ error: "Update Karma to change chat sync." }, 400);
  try {
    const result = await prisma.$transaction(async tx => {
      await lockSessionAccount(tx, userId);
      const current = await tx.assistantSettings.findUnique({ where: { userId }, select: { sessionSyncEnabled: true, sessionSyncVersion: true } });
      if (!matchesSessionConsentVersion(expected, current?.sessionSyncVersion ?? null)) return null;
      const version = current?.sessionSyncEnabled === enabled && current.sessionSyncVersion ? current.sessionSyncVersion : randomUUID();
      const settings = await tx.assistantSettings.upsert({ where: { userId },
        create: { userId, onlineEnabled: false, sessionSyncEnabled: enabled, sessionSyncVersion: version },
        update: { sessionSyncEnabled: enabled, sessionSyncVersion: version }, select: { sessionSyncEnabled: true, sessionSyncVersion: true } });
      if (!settings.sessionSyncEnabled) await tx.assistantSession.deleteMany({ where: { userId } });
      return settings;
    }, { isolationLevel: "ReadCommitted" });
    if (!result) return json({ error: "Chat sync setting changed. Refresh before changing it again." }, 409);
    return json({ enabled: result.sessionSyncEnabled, consentVersion: result.sessionSyncVersion, deletedRemoteChats: !result.sessionSyncEnabled });
  } catch (error) { return activeDeviceLostResponse(error) ?? json({ error: "Could not update the chat sync setting." }, 503); }
}

export async function PUT(req: Request) {
  const userId = await authorize(req);
  if (typeof userId !== "string") return userId;
  if (!authorizedToSync(userId)) return json({ error: "Too many chat sync requests. Try again shortly." }, 429);
  const parsed = await parseBody(req);
  if ("error" in parsed) return parsed.error;
  const normalized = normalizeAssistantSessions(parsed.body.sessions);
  if (normalized.error) return json({ error: normalized.error }, 413);
  const base = parseSessionRevisions(parsed.body.baseRevisions);
  const expected = parsed.body.consentVersion;
  if (!base || typeof expected !== "string" || !isSessionConsentVersion(expected)) return json({ error: "Update Karma and refresh before uploading saved chats." }, 400);
  try {
    const result = await prisma.$transaction(async tx => {
      await lockSessionAccount(tx, userId);
      const settings = await tx.assistantSettings.findUnique({ where: { userId }, select: { sessionSyncEnabled: true, sessionSyncVersion: true } });
      if (!settings?.sessionSyncEnabled || !matchesSessionConsentVersion(expected, settings.sessionSyncVersion)) return null;
      const before = await tx.assistantSession.findMany({ where: { userId }, select: { id: true, starred: true, updatedAt: true, messages: true } });
      const previous = normalizeAssistantSessions(before.map(row => ({ ...row, updatedAt: row.updatedAt.toISOString() })));
      if (previous.error) throw new Error("Stored assistant session is invalid");
      const byId = new Map(previous.sessions.map(session => [session.id, session]));
      const revisions = revisionsFor(previous.sessions);
      const conflicts = normalized.sessions.filter(session => !canWriteSession(byId.get(session.id), session, getRevision(revisions, session.id), base)).map(session => session.id);
      if (conflicts.length) return { conflicts } as const; // No writes in a conflicting batch.
      for (const session of normalized.sessions) {
        const existing = byId.get(session.id);
        if (existing && revisionInput(existing) === revisionInput(session)) continue;
        const updatedAt = existing ? new Date(Math.max(Date.now(), Date.parse(existing.updatedAt) + 1)) : new Date(session.updatedAt);
        await tx.assistantSession.upsert({ where: { userId_id: { userId, id: session.id } },
          create: { userId, id: session.id, starred: session.starred, messages: session.messages as unknown as Prisma.InputJsonValue, updatedAt },
          update: { starred: session.starred, messages: session.messages as unknown as Prisma.InputJsonValue, updatedAt } });
      }
      const current = await tx.assistantSession.findMany({ where: { userId }, orderBy: { updatedAt: "desc" },
        select: { id: true, starred: true, updatedAt: true, messages: true } });
      const currentNormalized = normalizeAssistantSessions(current.map(row => ({ ...row, updatedAt: row.updatedAt.toISOString() })));
      if (currentNormalized.error) throw new Error("Stored assistant session is invalid");
      const merged = mergeAssistantSessions(currentNormalized.sessions);
      // No implicit chat deletion on upload. The bounded normalization above
      // rolls back the transaction at capacity; explicit consent withdrawal
      // remains the only whole-account remote-chat deletion path.
      return { sessions: merged, revisions: revisionsFor(merged), consentVersion: settings.sessionSyncVersion };
    }, { isolationLevel: "ReadCommitted" });
    if (!result) return json({ error: "Chat sync consent changed. Refresh before uploading saved sessions." }, 409);
    if ("conflicts" in result) return json({ error: "Chat changed on another device. Both copies were preserved.", conflicts: result.conflicts }, 409);
    return json({ enabled: true, retention: "all-v1", ...result });
  } catch (error) { return activeDeviceLostResponse(error) ?? json({ error: "Could not sync saved chats." }, 503); }
}
