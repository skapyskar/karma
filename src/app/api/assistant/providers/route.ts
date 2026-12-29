import { NextResponse } from "next/server";
import { requireUser } from "@/lib/api";
import { prisma } from "@/lib/db";
import { activeDeviceLostResponse, withActiveDeviceWrite } from "@/lib/activeDeviceRequest";
import { checkRateLimit } from "@/lib/rate-limit";
import { isAiChatProvider, updateAssistantProviderSettings, type AssistantProviderSettingsPatch } from "@/lib/assistant/providerSettings";

const defaults = { aiChatProvider: "openrouter", autoPlayAssistantReplies: false, onlineEnabled: false } as const;
const providerFields = { aiChatProvider: true, autoPlayAssistantReplies: true, onlineEnabled: true } as const;
const json = (data: object, status = 200) => NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });

async function authorize(req: Request) {
  const auth = await requireUser();
  if (auth.error) return auth.error;
  if (req.headers.get("X-Karma-Account") !== auth.user.id) return json({ error: "Session account changed. Sign in again." }, 403);
  return auth.user.id;
}

export async function GET(req: Request) {
  const userId = await authorize(req);
  if (typeof userId !== "string") return userId;
  try {
    const settings = await prisma.assistantSettings.findUnique({ where: { userId }, select: providerFields });
    return json({ ...defaults, ...settings });
  } catch (error) { return activeDeviceLostResponse(error) ?? json({ error: "Could not load assistant providers." }, 503); }
}

export async function PATCH(req: Request) {
  const userId = await authorize(req);
  if (typeof userId !== "string") return userId;
  if (!checkRateLimit(`assistant-providers:${userId}`, 30, 60_000).allowed) return json({ error: "Too many provider changes. Try again shortly." }, 429);
  const body = await req.json().catch(() => null);
  const data: AssistantProviderSettingsPatch = {};
  if (body?.aiChatProvider !== undefined) {
    if (!isAiChatProvider(body.aiChatProvider)) return json({ error: "Choose OpenRouter or Sarvam for AI chat." }, 400);
    data.aiChatProvider = body.aiChatProvider;
  }
  if (body?.autoPlayAssistantReplies !== undefined) {
    if (typeof body.autoPlayAssistantReplies !== "boolean") return json({ error: "Choose whether assistant replies should play automatically." }, 400);
    data.autoPlayAssistantReplies = body.autoPlayAssistantReplies;
  }
  if (!Object.keys(data).length) return json({ error: "Choose a provider setting to update." }, 400);
  try {
    const settings = await withActiveDeviceWrite(userId, tx => updateAssistantProviderSettings(tx, userId, data));
    return json({ ...defaults, ...settings });
  } catch (error) { return activeDeviceLostResponse(error) ?? json({ error: "Could not save assistant providers." }, 503); }
}
