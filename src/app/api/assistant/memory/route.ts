import { activeDeviceLostResponse, withActiveDeviceWrite } from "@/lib/activeDeviceRequest";
import { randomUUID } from "node:crypto";
import { Prisma } from "../../../../../prisma/generated/client";
import { canonicalAutomaticPreference, canonicalAutomaticBatch, automaticPreference, memoryMode } from "@/lib/assistant/automaticMemory";
import { NextResponse } from "next/server";
import { requireUser } from "@/lib/api";
import { prisma } from "@/lib/db";
import { checkRateLimit } from "@/lib/rate-limit";
import { ASSISTANT_MEMORY_MAX_ITEMS, validateAssistantMemory } from "@/lib/assistant/memoryPolicy";

export const runtime = "nodejs";

function json(data: object, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

async function readBody(req: Request): Promise<{ body: Record<string, unknown> } | { error: NextResponse }> {
  const length = Number(req.headers.get("content-length"));
  if (Number.isFinite(length) && length > 2048) return { error: json({ error: "Preference request is too large." }, 413) };
  const raw = await req.text().catch(() => "");
  if (new TextEncoder().encode(raw).byteLength > 2048) return { error: json({ error: "Preference request is too large." }, 413) };
  try {
    const body: unknown = JSON.parse(raw);
    if (!body || typeof body !== "object" || Array.isArray(body)) return { error: json({ error: "Enter a valid preference request." }, 400) };
    return { body: body as Record<string, unknown> };
  } catch {
    return { error: json({ error: "Enter a valid preference request." }, 400) };
  }
}

async function authorize(req: Request) {
  const auth = await requireUser().catch(() => null);
  if (!auth) return json({ error: "Karma could not check your session. Try again." }, 503);
  if (auth.error) return auth.error;
  if (req.headers.get("X-Karma-Account") !== auth.user.id) return json({ error: "Session account changed. Sign in again." }, 403);
  return auth.user.id;
}

const settingFields = { memoryEnabled: true, memoryAutoVersion: true } as const;
const memoryFields = { id: true, content: true, scope: true, sourceType: true, createdAt: true, updatedAt: true } as const;

async function lockMemoryAccount(tx: Prisma.TransactionClient, userId: string) {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
  if (!rows.length) throw new Error("Account unavailable");
}

export async function GET(req: Request) {
  const userId = await authorize(req);
  if (typeof userId !== "string") return userId;
  try {
    const settings = await prisma.assistantSettings.findUnique({ where: { userId }, select: settingFields });
    const enabled = settings?.memoryEnabled ?? false;
    const mode = memoryMode(settings);
    if (new URL(req.url).searchParams.get("modeOnly") === "1") {
      return json({ enabled, mode, autoVersion: mode === "automatic" ? settings?.memoryAutoVersion : null });
    }
    const memories = enabled ? await prisma.assistantMemory.findMany({
      where: { userId, kind: "preference", OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
      select: memoryFields,
      orderBy: { updatedAt: "desc" }, take: ASSISTANT_MEMORY_MAX_ITEMS,
    }) : [];
    return json({ enabled, mode, memories });
  } catch {
    return json({ error: "Saved preferences are temporarily unavailable." }, 503);
  }
}

export async function PATCH(req: Request) {
  const userId = await authorize(req);
  if (typeof userId !== "string") return userId;
  if (!checkRateLimit(`assistant-memory:${userId}`, 30, 60_000).allowed) return json({ error: "Too many memory changes. Try again shortly." }, 429);
  const parsed = await readBody(req);
  if ("error" in parsed) return parsed.error;
  const mode = parsed.body.mode ?? (typeof parsed.body.enabled === "boolean" ? (parsed.body.enabled ? "manual" : "off") : null);
  if (mode !== "off" && mode !== "manual" && mode !== "automatic") return json({ error: "Choose a memory mode." }, 400);
  try {
    const result = await withActiveDeviceWrite(userId, async tx => {
      await lockMemoryAccount(tx, userId);
      const previous = await tx.assistantSettings.findUnique({ where: { userId }, select: settingFields });
      const data = { memoryEnabled: mode !== "off", memoryAutoVersion: mode === "automatic" ?
        (memoryMode(previous) === "automatic" ? previous!.memoryAutoVersion : randomUUID()) : null };
      return tx.assistantSettings.upsert({ where: { userId }, create: { userId, onlineEnabled: false, ...data }, update: data, select: settingFields });
    });
    return json({ enabled: result.memoryEnabled, mode: memoryMode(result) });
  } catch (error) {
    const lost = activeDeviceLostResponse(error);
    if (lost) return lost;
    return json({ error: "Could not update the Skar memory setting." }, 503);
  }
}

export async function POST(req: Request) {
  const userId = await authorize(req);
  if (typeof userId !== "string") return userId;
  if (!checkRateLimit(`assistant-memory:${userId}`, 30, 60_000).allowed) return json({ error: "Too many memory changes. Try again shortly." }, 429);
  const parsed = await readBody(req);
  if ("error" in parsed) return parsed.error;
  const automatic = parsed.body.automatic === true;
  // Preserve the legacy single-preference response contract. Batch requests are
  // validated in full before any transaction writes; only canonical values cross this boundary.
  if (automatic && "contents" in parsed.body) {
    const candidates = canonicalAutomaticBatch(parsed.body.contents);
    if (!candidates || "content" in parsed.body || typeof parsed.body.autoVersion !== "string") return json({ error: "Invalid automatic preference batch." }, 400);
    try {
      return await withActiveDeviceWrite(userId, async tx => {
        await lockMemoryAccount(tx, userId);
        const settings = await tx.assistantSettings.findUnique({ where: { userId }, select: settingFields });
        if (!settings?.memoryEnabled || memoryMode(settings) !== "automatic" || settings.memoryAutoVersion !== parsed.body.autoVersion) return json({ error: "Automatic memory consent changed." }, 409);
        const existing = await tx.assistantMemory.findMany({ where: { userId, kind: "preference" }, select: memoryFields });
        const planned = candidates.flatMap(candidate => {
          const matches = existing.filter(item => automaticPreference(item.content)?.key === candidate.key);
          if (matches.some(item => item.sourceType !== "automatic")) return [];
          const previous = matches.find(item => item.sourceType === "automatic");
          if (previous?.content === candidate.content) return [];
          return [{ candidate, previous }];
        });
        if (existing.length + planned.filter(item => !item.previous).length > ASSISTANT_MEMORY_MAX_ITEMS) return json({ error: `You can save up to ${ASSISTANT_MEMORY_MAX_ITEMS} preferences. Remove one before adding another.` }, 409);
        const memories = [];
        for (const { candidate, previous } of planned) {
          memories.push(previous
            ? await tx.assistantMemory.update({ where: { id: previous.id }, data: { content: candidate.content, scope: candidate.scope }, select: memoryFields })
            : await tx.assistantMemory.create({ data: { userId, content: candidate.content, scope: candidate.scope, sourceType: "automatic" }, select: memoryFields }));
        }
        return json({ learned: memories.length > 0, memories }, memories.length ? 201 : 200);
      });
    } catch (error) {
      const lost = activeDeviceLostResponse(error);
      if (lost) return lost;
      return json({ error: "Could not save these preferences." }, 503);
    }
  }
  const candidate = automatic ? canonicalAutomaticPreference(parsed.body.content) : null;
  if (automatic && (!candidate || typeof parsed.body.autoVersion !== "string")) return json({ error: "Invalid automatic preference." }, 400);
  const validated = validateAssistantMemory(parsed.body.content);
  if (!validated.valid) return json({ error: validated.error }, 400);
  const scope = candidate?.scope ?? (typeof parsed.body.scope === "string" && ["general", "schedule", "focus", "communication"].includes(parsed.body.scope) ? parsed.body.scope : "general");
  try {
    return await withActiveDeviceWrite(userId, async tx => {
      await lockMemoryAccount(tx, userId);
      const settings = await tx.assistantSettings.findUnique({ where: { userId }, select: settingFields });
      if (!settings?.memoryEnabled) return json({ error: "Enable memory in Assistant settings before saving preferences." }, 409);
      if (candidate && (memoryMode(settings) !== "automatic" || settings.memoryAutoVersion !== parsed.body.autoVersion)) return json({ error: "Automatic memory consent changed." }, 409);
      const existing = await tx.assistantMemory.findMany({ where: { userId, kind: "preference" }, select: memoryFields });
      if (candidate) {
        const sameKey = existing.filter(item => automaticPreference(item.content)?.key === candidate.key);
        if (sameKey.some(item => item.sourceType !== "automatic")) return json({ learned: false });
        const previous = sameKey.find(item => item.sourceType === "automatic");
        if (previous?.content === candidate.content) return json({ learned: false });
        if (previous) {
          const memory = await tx.assistantMemory.update({ where: { id: previous.id }, data: { content: candidate.content, scope }, select: memoryFields });
          return json({ learned: true, memory });
        }
      }
      if (!candidate) {
        const key = automaticPreference(validated.content)?.key;
        const previous = key && existing.find(item => item.sourceType === "automatic" && automaticPreference(item.content)?.key === key);
        if (previous) {
          const memory = await tx.assistantMemory.update({ where: { id: previous.id }, data: { content: validated.content, scope, sourceType: "explicit" }, select: memoryFields });
          if (settings.memoryAutoVersion) await tx.assistantSettings.update({ where: { userId }, data: { memoryAutoVersion: randomUUID() } });
          return json({ memory }, 201);
        }
      }
      if (existing.length >= ASSISTANT_MEMORY_MAX_ITEMS) return json({ error: `You can save up to ${ASSISTANT_MEMORY_MAX_ITEMS} preferences. Remove one before adding another.` }, 409);
      const memory = await tx.assistantMemory.create({ data: { userId, content: validated.content, scope, sourceType: candidate ? "automatic" : "explicit" }, select: memoryFields });
      return json({ memory, ...(candidate && { learned: true }) }, 201);
    });
  } catch (error) {
    const lost = activeDeviceLostResponse(error);
    if (lost) return lost;
    return json({ error: "Could not save this preference." }, 503);
  }
}

export async function PUT(req: Request) {
  const userId = await authorize(req);
  if (typeof userId !== "string") return userId;
  if (!checkRateLimit(`assistant-memory:${userId}`, 30, 60_000).allowed) return json({ error: "Too many memory changes. Try again shortly." }, 429);
  const parsed = await readBody(req);
  if ("error" in parsed) return parsed.error;
  if (typeof parsed.body.id !== "string" || parsed.body.id.length > 100) return json({ error: "Choose a saved preference to edit." }, 400);
  const validated = validateAssistantMemory(parsed.body.content);
  if (!validated.valid) return json({ error: validated.error }, 400);
  const scope = typeof parsed.body.scope === "string" && ["general", "schedule", "focus", "communication"].includes(parsed.body.scope) ? parsed.body.scope : "general";
  const id = parsed.body.id;
  try {
    return await withActiveDeviceWrite(userId, async tx => {
      await lockMemoryAccount(tx, userId);
      const settings = await tx.assistantSettings.findUnique({ where: { userId }, select: settingFields });
      if (!settings?.memoryEnabled) return json({ error: "Memory is off, so I did not update the preference." }, 409);
      const result = await tx.assistantMemory.updateMany({ where: { id, userId, kind: "preference" }, data: { content: validated.content, scope, sourceType: "explicit" } });
      if (!result.count) return json({ error: "That preference no longer exists." }, 404);
      if (settings.memoryAutoVersion) await tx.assistantSettings.update({ where: { userId }, data: { memoryAutoVersion: randomUUID() } });
      const memory = await tx.assistantMemory.findFirst({ where: { id, userId }, select: memoryFields });
      return json({ memory });
    });
  } catch (error) {
    const lost = activeDeviceLostResponse(error);
    if (lost) return lost;
    return json({ error: "Could not update this preference." }, 503);
  }
}

export async function DELETE(req: Request) {
  const userId = await authorize(req);
  if (typeof userId !== "string") return userId;
  if (!checkRateLimit(`assistant-memory:${userId}`, 30, 60_000).allowed) return json({ error: "Too many memory changes. Try again shortly." }, 429);
  const parsed = await readBody(req);
  if ("error" in parsed) return parsed.error;
  if (typeof parsed.body.id !== "string" || parsed.body.id.length > 100) return json({ error: "Choose a saved preference to delete." }, 400);
  const id = parsed.body.id;
  try {
    return await withActiveDeviceWrite(userId, async tx => {
      await lockMemoryAccount(tx, userId);
      const removed = await tx.assistantMemory.deleteMany({ where: { id, userId, kind: "preference" } });
      if (!removed.count) return json({ error: "That preference no longer exists." }, 404);
      const settings = await tx.assistantSettings.findUnique({ where: { userId }, select: settingFields });
      if (settings?.memoryAutoVersion) await tx.assistantSettings.update({ where: { userId }, data: { memoryAutoVersion: randomUUID() } });
      return json({ deleted: true });
    });
  } catch (error) {
    const lost = activeDeviceLostResponse(error);
    if (lost) return lost;
    return json({ error: "Could not delete this preference." }, 503);
  }
}
