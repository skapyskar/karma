ALTER TABLE "AssistantSettings"
ADD COLUMN "sessionSyncEnabled" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "AssistantSession" (
    "userId" TEXT NOT NULL,
    "id" TEXT NOT NULL,
    "starred" BOOLEAN NOT NULL DEFAULT false,
    "messages" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AssistantSession_pkey" PRIMARY KEY ("userId", "id")
);

CREATE INDEX "AssistantSession_userId_updatedAt_idx" ON "AssistantSession"("userId", "updatedAt");

ALTER TABLE "AssistantSession" ADD CONSTRAINT "AssistantSession_userId_fkey"
FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
