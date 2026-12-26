import { NextResponse } from "next/server";
import { requireUser } from "@/lib/api";
import { prisma } from "@/lib/db";
import { checkRateLimit } from "@/lib/rate-limit";
import { readBoundedJson } from "@/lib/boundedJson";

export const maxDuration = 30;
const json = (data: object, status = 200) => NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });

export async function POST(req: Request) {
  try {
    const auth = await requireUser();
    if (auth.error) return auth.error;
    if (req.headers.get("X-Karma-Account") !== auth.user.id) return json({ error: "Account changed." }, 403);
    if (!checkRateLimit(`bulbul:${auth.user.id}`, 20, 60_000).allowed) return json({ error: "Bulbul is temporarily rate limited." }, 429);
    const settings = await prisma.assistantSettings.findUnique({ where: { userId: auth.user.id }, select: { onlineEnabled: true } });
    if (!settings?.onlineEnabled) return json({ error: "Enable online AI first." }, 403);
    const key = process.env.SARVAM_API_KEY?.trim();
    if (!key) return json({ error: "Bulbul is not configured on this server." }, 503);
    const parsed = await readBoundedJson(req, 12_000);
    if ("status" in parsed) return json({ error: "Invalid or oversized speech request." }, parsed.status);
    const text = typeof parsed.body.text === "string" ? parsed.body.text.trim().slice(0, 2500) : "";
    if (!text) return json({ error: "There is no assistant reply to play yet." }, 400);
    const upstream = await fetch("https://api.sarvam.ai/text-to-speech", {
      method: "POST", headers: { "api-subscription-key": key, "Content-Type": "application/json" },
      body: JSON.stringify({ model: "bulbul:v4-flash", speaker: "simran_en_customer", language_code: "en-IN", output_audio_codec: "mp3", text }),
      signal: AbortSignal.any([req.signal, AbortSignal.timeout(24_000)]), cache: "no-store", redirect: "error",
    });
    const data = await upstream.json().catch(() => null) as { audios?: unknown } | null;
    const encoded = Array.isArray(data?.audios) && typeof data.audios[0] === "string" ? data.audios[0] : "";
    if (!upstream.ok || !encoded) return json({ error: "Bulbul could not create audio. Native speech is available as a fallback." }, upstream.status === 429 ? 429 : 502);
    const audio = Buffer.from(encoded, "base64");
    if (!audio.length || audio.length > 10_000_000) return json({ error: "Bulbul returned an invalid audio response." }, 502);
    return new Response(audio, { headers: { "Content-Type": "audio/mpeg", "Cache-Control": "private, no-store", "Content-Length": String(audio.length) } });
  } catch { return json({ error: "Bulbul is unavailable. Native speech is available as a fallback." }, 502); }
}
