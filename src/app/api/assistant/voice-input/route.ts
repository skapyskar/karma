import { NextResponse } from "next/server";
import { requireUser } from "@/lib/api";
import { prisma } from "@/lib/db";
import { checkRateLimit } from "@/lib/rate-limit";

export const maxDuration = 30;
const json = (data: object, status = 200) => NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });

export async function POST(req: Request) {
  try {
    const auth = await requireUser();
    if (auth.error) return auth.error;
    if (req.headers.get("X-Karma-Account") !== auth.user.id) return json({ error: "Account changed." }, 403);
    if (!checkRateLimit(`saaras:${auth.user.id}`, 12, 60_000).allowed) return json({ error: "Saaras is temporarily rate limited." }, 429);
    const settings = await prisma.assistantSettings.findUnique({ where: { userId: auth.user.id }, select: { onlineEnabled: true, voiceInputProvider: true } });
    if (!settings?.onlineEnabled) return json({ error: "Enable online AI first." }, 403);
    if (settings.voiceInputProvider !== "saaras") return json({ error: "Select Saaras as the voice input provider first." }, 409);
    const key = process.env.SARVAM_API_KEY?.trim();
    if (!key) return json({ error: "Saaras is not configured on this server." }, 503);
    const form = await req.formData();
    const file = form.get("audio");
    if (!(file instanceof File) || file.size < 1 || file.size > 9_000_000) return json({ error: "Record a clip under 30 seconds and try again." }, 400);
    const upstreamForm = new FormData();
    upstreamForm.append("file", file, file.name || "recording.webm");
    upstreamForm.append("model", "saaras:v4");
    upstreamForm.append("mode", "transcribe");
    const upstream = await fetch("https://api.sarvam.ai/speech-to-text", {
      method: "POST", headers: { "api-subscription-key": key }, body: upstreamForm,
      signal: AbortSignal.any([req.signal, AbortSignal.timeout(24_000)]), cache: "no-store", redirect: "error",
    });
    const data = await upstream.json().catch(() => null) as { transcript?: unknown } | null;
    if (!upstream.ok) return json({ error: "Saaras could not transcribe this clip. Try again or use native recognition." }, upstream.status === 429 ? 429 : 502);
    const transcript = typeof data?.transcript === "string" ? data.transcript.trim().slice(0, 4000) : "";
    if (!transcript) return json({ error: "Saaras did not detect speech. Try again or use native recognition." }, 422);
    return json({ transcript });
  } catch { return json({ error: "Saaras is unavailable. Try again or use native recognition." }, 502); }
}
