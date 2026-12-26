CREATE TABLE "AssistantSettings" (
    "userId" TEXT NOT NULL,
    "onlineEnabled" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AssistantSettings_pkey" PRIMARY KEY ("userId")
);

ALTER TABLE "AssistantSettings"
    ADD CONSTRAINT "AssistantSettings_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Preserve the prior behavior for users who explicitly saved an OpenRouter connection:
-- before AssistantSettings existed, the chat route used that connection without a separate toggle.
INSERT INTO "AssistantSettings" ("userId", "onlineEnabled", "updatedAt")
SELECT "userId", TRUE, CURRENT_TIMESTAMP
FROM "AssistantConnection"
ON CONFLICT ("userId") DO NOTHING;

ALTER TABLE "AssistantActionLog" ADD COLUMN "operationId" TEXT;
ALTER TABLE "AssistantActionLog" ADD COLUMN "operationFingerprint" TEXT;
ALTER TABLE "AssistantActionLog" ADD COLUMN "requestId" TEXT;
CREATE UNIQUE INDEX "AssistantActionLog_userId_operationId_key"
    ON "AssistantActionLog"("userId", "operationId");
CREATE INDEX "AssistantActionLog_userId_requestId_idx"
    ON "AssistantActionLog"("userId", "requestId");
