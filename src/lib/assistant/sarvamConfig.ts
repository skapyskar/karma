/** Server-only shared Sarvam configuration; never return the key to clients. */
export const SARVAM_CHAT_ENDPOINT = "https://api.sarvam.ai/v2/chat/completions";
export const SARVAM_DEFAULT_MODEL = "sarvam-105b";

export function sharedSarvamModel(): string | null {
  if (!process.env.SARVAM_API_KEY?.trim()) return null;
  return process.env.SARVAM_MODEL?.trim() || (process.env.AI_PROVIDER === "sarvam" ? process.env.AI_MODEL?.trim() : undefined) || SARVAM_DEFAULT_MODEL;
}
