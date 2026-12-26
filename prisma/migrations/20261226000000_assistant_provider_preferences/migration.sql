ALTER TABLE "AssistantSettings"
  ADD COLUMN "aiChatProvider" TEXT NOT NULL DEFAULT 'openrouter',
  ADD COLUMN "voiceInputProvider" TEXT NOT NULL DEFAULT 'native',
  ADD COLUMN "voiceOutputProvider" TEXT NOT NULL DEFAULT 'native',
  ADD COLUMN "autoPlayAssistantReplies" BOOLEAN NOT NULL DEFAULT false;
