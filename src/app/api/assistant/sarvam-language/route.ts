import { NextResponse } from "next/server";
import { requireUser } from "@/lib/api";
import { prisma } from "@/lib/db";
import { readBoundedJson } from "@/lib/boundedJson";
import { checkRateLimit } from "@/lib/rate-limit";
import { unsupportedSensitiveActionReply } from "@/lib/assistant/securityPolicy";
import { sharedSarvamModel } from "@/lib/assistant/sarvamConfig";
import { parseSarvamInput, requestSarvamLanguage } from "@/lib/assistant/sarvamLanguage";
export const maxDuration = 30;
const json = (data: object, status = 200) => NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
export async function POST(req: Request) {
  try {
    const auth = await requireUser();
    if (auth.error) return auth.error;
    if (req.headers.get("X-Karma-Account") !== auth.user.id) return json({ error: "Account changed." }, 403);
    const key = process.env.SARVAM_API_KEY?.trim();
    if (!key || !sharedSarvamModel()) return json({ error: "Sarvam is not configured." }, 503);
    const enabled = await prisma.assistantSettings.findUnique({ where: { userId: auth.user.id }, select: { onlineEnabled: true } });
    if (!enabled?.onlineEnabled) return json({ error: "Enable online AI first." }, 403);
    if (!checkRateLimit(`sarvam-language:${auth.user.id}`, 12, 60_000).allowed || !checkRateLimit("sarvam-language:global", 60, 60_000).allowed) return json({ error: "Sarvam language tools are temporarily rate limited." }, 429);
    const parsed = await readBoundedJson(req, 265_000);
    if ("status" in parsed) return json({ error: "Invalid or oversized request." }, parsed.status);
    const input = parseSarvamInput(parsed.body);
    if (!input || parsed.body.consent !== true) return json({ error: "Invalid request or missing explicit cloud consent." }, 400);
    if ("text" in input && unsupportedSensitiveActionReply(input.text)) return json({ error: "Remove sensitive content before using online language tools." }, 400);
    const signal = AbortSignal.any([req.signal, AbortSignal.timeout(18_000)]);
    const result = await requestSarvamLanguage(input, key, signal);
    if (signal.aborted) return json({ error: "Request expired." }, 408);
    if ("text" in result && result.text && unsupportedSensitiveActionReply(result.text)) return json({ error: "Result may contain sensitive content." }, 400);
    return json(result);
  } catch (error) {
    const reason = error instanceof Error ? error.message : "";
    if (/^upstream-(429|4\d\d|5\d\d)$/.test(reason)) return json({ error: `Sarvam request failed (${reason.slice(9)}). Check the recording or try again.` }, reason.endsWith("429") ? 429 : 502);
    if (reason === "invalid-audio") return json({ error: "Saaras could not read this compressed recording. Please record again." }, 400);
    if (reason === "response-too-large") return json({ error: "Sarvam returned an oversized response. Try again." }, 502);
    if (reason === "invalid-response" || reason === "empty-response") return json({ error: "Sarvam returned an invalid response. Try again." }, 502);
    return json({ error: "Sarvam language service is unavailable. Try again or choose native speech once." }, 502);
  }
}
