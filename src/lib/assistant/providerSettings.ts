import type { Prisma } from "../../../prisma/generated/client";

export const AI_CHAT_PROVIDERS = ["openrouter", "sarvam"] as const;
export type AiChatProvider = (typeof AI_CHAT_PROVIDERS)[number];
export type AssistantProviderSettingsPatch = {
  aiChatProvider?: AiChatProvider;
  autoPlayAssistantReplies?: boolean;
};

export function isAiChatProvider(value: unknown): value is AiChatProvider {
  return AI_CHAT_PROVIDERS.includes(value as AiChatProvider);
}

/** Shared account-scoped persistence for the settings UI and assistant tools. */
export async function updateAssistantProviderSettings(
  client: Pick<Prisma.TransactionClient, "assistantSettings">,
  userId: string,
  patch: AssistantProviderSettingsPatch,
) {
  if (!userId || !Object.keys(patch).length) throw new Error("Choose an assistant provider setting to update.");
  if (patch.aiChatProvider !== undefined && !isAiChatProvider(patch.aiChatProvider)) {
    throw new Error("Choose OpenRouter or Sarvam for AI chat.");
  }
  if (patch.autoPlayAssistantReplies !== undefined && typeof patch.autoPlayAssistantReplies !== "boolean") {
    throw new Error("Choose whether assistant replies should play automatically.");
  }
  return client.assistantSettings.upsert({
    where: { userId },
    create: { userId, ...patch },
    update: patch,
    select: { aiChatProvider: true, autoPlayAssistantReplies: true, onlineEnabled: true },
  });
}
