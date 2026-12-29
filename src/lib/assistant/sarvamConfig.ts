/** Server-only shared Sarvam configuration; never return keys or rollout IDs to clients. */
export const SARVAM_CHAT_ENDPOINT = "https://api.sarvam.ai/v2/chat/completions";
export const SARVAM_DEFAULT_MODEL = "sarvam-105b";
export const SARVAM_V2_MODELS = [SARVAM_DEFAULT_MODEL, "glm5.3-flash"] as const;
export type SarvamV2Model = typeof SARVAM_V2_MODELS[number];

export function sharedSarvamModel(): string | null {
  if (!process.env.SARVAM_API_KEY?.trim()) return null;
  return process.env.SARVAM_MODEL?.trim() || (process.env.AI_PROVIDER === "sarvam" ? process.env.AI_MODEL?.trim() : undefined) || SARVAM_DEFAULT_MODEL;
}

/** Preserve the explicitly selected shared/override model, including an unsupported
 * one, so the caller can reject it instead of silently routing to another model. */
export function selectedAssistantV2Model(): string {
  return process.env.KARMA_V2_PLANNER_MODEL?.trim() || sharedSarvamModel() || SARVAM_DEFAULT_MODEL;
}

export function isSupportedAssistantV2Model(model: string): model is SarvamV2Model {
  return (SARVAM_V2_MODELS as readonly string[]).includes(model);
}

const rolloutId = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_ROLLOUT_ACCOUNTS = 256;

/** Reviewed V2 is opt-in and Sarvam-only. Rollout configuration is exclusively
 * server-owned, and a canary must match the authenticated account's exact ID.
 * The existing explicit master=true without scope is retained (global opt-in)
 * for isolated deployments; an ambiguous, malformed, or empty scope fails
 * closed. Scope IDs must never be returned to clients or sent to the provider. */
export function assistantV2Enabled(provider: string, accountId?: string): boolean {
  if (provider !== "sarvam" || process.env.KARMA_ASSISTANT_V2 !== "true") return false;
  const mode = process.env.KARMA_ASSISTANT_V2_ROLLOUT;
  const accounts = process.env.KARMA_ASSISTANT_V2_ACCOUNT_IDS;
  if (mode === undefined || mode === "all") return accounts === undefined;
  if (mode !== "allowlist" || accounts === undefined || accounts.length > MAX_ROLLOUT_ACCOUNTS * 129 ||
      typeof accountId !== "string" || !rolloutId.test(accountId)) return false;
  const ids = accounts.split(",").map(value => value.trim());
  if (ids.length > MAX_ROLLOUT_ACCOUNTS || ids.some(id => !rolloutId.test(id)) ||
      new Set(ids).size !== ids.length) return false;
  return ids.includes(accountId);
}
