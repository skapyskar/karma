import { prisma } from "@/lib/db";
import { checkRateLimit } from "@/lib/rate-limit";
import { unsupportedSensitiveActionReply } from "./securityPolicy";
import { sharedSarvamModel } from "./sarvamConfig";
import { requestSarvamLanguage, type SarvamInput } from "./sarvamLanguage";

export type SarvamLanguageExecution =
  | { ok: true; result: unknown }
  | { ok: false; status: number; error: string };

/** Shared authenticated operation used by the manual utility route and the
 * Sarvam-only assistant capabilities. The caller must provide explicit consent. */
export async function executeSarvamLanguageForAccount(userId: string, input: SarvamInput,
  signal: AbortSignal | undefined, consent: boolean,
  expectedProvider?: "sarvam",
  transport: typeof fetch = fetch): Promise<SarvamLanguageExecution> {
  if (!consent) return { ok: false, status: 400, error: "Invalid request or missing explicit cloud consent." };
  const key = process.env.SARVAM_API_KEY?.trim();
  if (!key || !sharedSarvamModel()) return { ok: false, status: 503, error: "Sarvam is not configured." };
  const enabled = await prisma.assistantSettings.findUnique({ where: { userId }, select: { onlineEnabled: true, aiChatProvider: true } });
  if (!enabled?.onlineEnabled) return { ok: false, status: 403, error: "Enable online AI first." };
  if (expectedProvider && enabled.aiChatProvider !== expectedProvider) return { ok: false, status: 409, error: "Select Sarvam as the assistant provider before using this language capability." };
  if (!checkRateLimit(`sarvam-language:${userId}`, 12, 60_000).allowed ||
      !checkRateLimit("sarvam-language:global", 60, 60_000).allowed) {
    return { ok: false, status: 429, error: "Sarvam language tools are temporarily rate limited." };
  }
  if ("text" in input && unsupportedSensitiveActionReply(input.text)) {
    return { ok: false, status: 400, error: "Remove sensitive content before using online language tools." };
  }
  const timeout = AbortSignal.timeout(18_000);
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    const result = await requestSarvamLanguage(input, key, requestSignal, transport);
    if (signal?.aborted || timeout.aborted) return { ok: false, status: 408, error: "Request expired." };
    if ("text" in result && result.text && unsupportedSensitiveActionReply(result.text)) {
      return { ok: false, status: 400, error: "Result may contain sensitive content." };
    }
    return { ok: true, result };
  } catch (error) {
    if (signal?.aborted || timeout.aborted) return { ok: false, status: 408, error: "Request expired." };
    const reason = error instanceof Error ? error.message : "";
    if (/^upstream-(429|4\d\d|5\d\d)$/.test(reason)) return {
      ok: false, status: reason.endsWith("429") ? 429 : 502,
      error: `Sarvam request failed (${reason.slice(9)}). Check the recording or try again.`,
    };
    if (reason === "invalid-audio") return { ok: false, status: 400, error: "Saaras could not read this compressed recording. Please record again." };
    if (reason === "response-too-large") return { ok: false, status: 502, error: "Sarvam returned an oversized response. Try again." };
    if (reason === "invalid-response" || reason === "empty-response") return { ok: false, status: 502, error: "Sarvam returned an invalid response. Try again." };
    return { ok: false, status: 502, error: "Sarvam language service is unavailable. Try again or choose native speech once." };
  }
}
