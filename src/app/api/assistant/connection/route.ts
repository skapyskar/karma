import { NextResponse } from "next/server";
import { requireUser } from "@/lib/api";
import { prisma } from "@/lib/db";
import { withActiveDeviceWrite, activeDeviceLostResponse } from "@/lib/activeDeviceRequest";
import { sealOpenRouterKey } from "@/lib/assistant/openRouterConnection";
import { isOpenRouterModel } from "@/lib/assistant/openRouterModels";
import { checkRateLimit } from "@/lib/rate-limit";
import { assistantV2Enabled, sharedSarvamModel } from "@/lib/assistant/sarvamConfig";

function json(data: object, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

async function authorize(req: Request) {
  const auth = await requireUser();
  if (auth.error) return auth.error;
  if (req.headers.get("X-Karma-Account") !== auth.user.id) return json({ error: "Session account changed. Sign in again." }, 403);
  return auth.user.id;
}

const unavailable = () => json({ error: "OpenRouter settings are temporarily unavailable." }, 503);

export async function GET(req: Request) {
  const userId = await authorize(req);
  if (typeof userId !== "string") return userId;
  try {
    const [connection, settings] = await Promise.all([
      prisma.assistantConnection.findUnique({ where: { userId }, select: { model: true } }),
      prisma.assistantSettings.findUnique({ where: { userId }, select: { onlineEnabled: true, aiChatProvider: true } }),
    ]);
    const shared = sharedSarvamModel();
    const selectedProvider = settings?.aiChatProvider === "sarvam" ? "sarvam" : "openrouter";
    return json({ connected: !!connection, model: connection?.model ?? null, enabled: settings?.onlineEnabled ?? false,
      v2PlannerEnabled: assistantV2Enabled(selectedProvider, userId),
      ...(shared && { sharedSarvamModel: shared }) });
  } catch (error) {
    return activeDeviceLostResponse(error) ?? unavailable();
  }
}

export async function PUT(req: Request) {
  const userId = await authorize(req);
  if (typeof userId !== "string") return userId;
  if (!checkRateLimit(`assistant-connection:${userId}`, 6, 60_000).allowed) {
    return json({ error: "Too many connection attempts. Try again in a minute." }, 429);
  }
  const body = await req.json().catch(() => null);
  const model = typeof body?.model === "string" ? body.model.trim() : null;
  if (!isOpenRouterModel(model)) return json({ error: "Enter an OpenRouter model ID in author/model format." }, 400);
  if (body.apiKey !== undefined && (typeof body.apiKey !== "string" || !/^sk-or-[A-Za-z0-9_-]{20,200}$/.test(body.apiKey))) {
    return json({ error: "Enter a valid OpenRouter API key." }, 400);
  }
  try {
    if (body.apiKey === undefined) {
      const updated = await withActiveDeviceWrite(userId, async tx => tx.assistantConnection.updateMany({ where: { userId }, data: { model } }));
      if (!updated.count) return json({ error: "Enter your OpenRouter API key first." }, 400);
    } else {
      const encryptedKey = sealOpenRouterKey(userId, body.apiKey);
      const upstream = await fetch("https://openrouter.ai/api/v1/key", {
        headers: { Authorization: `Bearer ${body.apiKey}` },
        signal: AbortSignal.timeout(8000),
        redirect: "error",
        cache: "no-store",
      });
      if (upstream.status === 401 || upstream.status === 403) return json({ error: "OpenRouter rejected that key." }, 400);
      if (!upstream.ok) return json({ error: "Could not verify the key with OpenRouter. Try again shortly." }, 502);
      await withActiveDeviceWrite(userId, async tx => tx.assistantConnection.upsert({
        where: { userId },
        create: { userId, encryptedKey, model },
        update: { encryptedKey, model },
      }));
    }
    const settings = await prisma.assistantSettings.findUnique({ where: { userId }, select: { onlineEnabled: true } });
    const shared = sharedSarvamModel();
    return json({ connected: true, model, enabled: settings?.onlineEnabled ?? false, ...(shared && { sharedSarvamModel: shared }) });
  } catch (error) {
    return activeDeviceLostResponse(error) ?? unavailable();
  }
}

export async function PATCH(req: Request) {
  const userId = await authorize(req);
  if (typeof userId !== "string") return userId;
  if (!checkRateLimit(`assistant-settings:${userId}`, 20, 60_000).allowed) {
    return json({ error: "Too many settings changes. Try again shortly." }, 429);
  }
  const body = await req.json().catch(() => null);
  if (typeof body?.enabled !== "boolean") return json({ error: "Choose whether online AI is enabled." }, 400);
  try {
    const settings = await withActiveDeviceWrite(userId, async tx => {
      if (body.enabled) {
        const connection = await tx.assistantConnection.findUnique({ where: { userId }, select: { userId: true } });
        if (!connection && !sharedSarvamModel()) return null;
      }
      return tx.assistantSettings.upsert({
        where: { userId },
        create: { userId, onlineEnabled: body.enabled },
        update: { onlineEnabled: body.enabled },
        select: { onlineEnabled: true },
      });
    });
    if (!settings) return json({ error: "Connect an OpenRouter API key or ask the administrator to configure Sarvam before enabling online AI." }, 409);
    return json({ enabled: settings.onlineEnabled });
  } catch (error) {
    return activeDeviceLostResponse(error) ?? unavailable();
  }
}

export async function DELETE(req: Request) {
  const userId = await authorize(req);
  if (typeof userId !== "string") return userId;
  try {
    await withActiveDeviceWrite(userId, async tx => {
      await tx.assistantConnection.deleteMany({ where: { userId } });
      await tx.assistantSettings.updateMany({ where: { userId }, data: { onlineEnabled: false } });
    });
    const shared = sharedSarvamModel();
    return json({ connected: false, model: null, enabled: false, ...(shared && { sharedSarvamModel: shared }) });
  } catch (error) {
    return activeDeviceLostResponse(error) ?? unavailable();
  }
}
