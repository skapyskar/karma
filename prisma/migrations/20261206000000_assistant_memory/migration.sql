ALTER TABLE "AssistantSettings"
    ADD COLUMN "memoryEnabled" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "AssistantMemory" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'preference',
    "content" VARCHAR(500) NOT NULL,
    "scope" TEXT NOT NULL DEFAULT 'general',
    "sourceType" TEXT NOT NULL DEFAULT 'explicit',
    "confidence" DOUBLE PRECISION NOT NULL DEFAULT 1,
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AssistantMemory_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "AssistantMemory"
    ADD CONSTRAINT "AssistantMemory_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE INDEX "AssistantMemory_userId_kind_updatedAt_idx"
    ON "AssistantMemory"("userId", "kind", "updatedAt");
CREATE INDEX "AssistantMemory_userId_expiresAt_idx"
    ON "AssistantMemory"("userId", "expiresAt");
