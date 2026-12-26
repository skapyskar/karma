CREATE TABLE "AssistantRule" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "triggerType" VARCHAR(32) NOT NULL,
    "actionType" VARCHAR(24) NOT NULL DEFAULT 'NOTIFY',
    "notificationTitle" VARCHAR(80) NOT NULL,
    "notificationBody" VARCHAR(240) NOT NULL,
    "timeZone" VARCHAR(80) NOT NULL,
    "triggerTime" VARCHAR(5),
    "weekdays" VARCHAR(13),
    "quietHoursStart" VARCHAR(5),
    "quietHoursEnd" VARCHAR(5),
    "maxPerDay" INTEGER NOT NULL DEFAULT 1,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "expiresAt" TIMESTAMP(3),
    "deletedAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AssistantRule_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AssistantRuleEvent" (
    "id" TEXT NOT NULL,
    "ruleId" TEXT NOT NULL,
    "eventKey" VARCHAR(120) NOT NULL,
    "triggerType" VARCHAR(32) NOT NULL,
    "state" VARCHAR(32) NOT NULL DEFAULT 'CLAIMED',
    "outcome" VARCHAR(240),
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    CONSTRAINT "AssistantRuleEvent_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "AssistantRule_userId_enabled_triggerType_deletedAt_idx" ON "AssistantRule"("userId", "enabled", "triggerType", "deletedAt");
CREATE INDEX "AssistantRule_userId_expiresAt_deletedAt_idx" ON "AssistantRule"("userId", "expiresAt", "deletedAt");
CREATE UNIQUE INDEX "AssistantRuleEvent_ruleId_eventKey_key" ON "AssistantRuleEvent"("ruleId", "eventKey");
CREATE INDEX "AssistantRuleEvent_ruleId_occurredAt_idx" ON "AssistantRuleEvent"("ruleId", "occurredAt");
CREATE INDEX "AssistantRuleEvent_ruleId_state_occurredAt_idx" ON "AssistantRuleEvent"("ruleId", "state", "occurredAt");

ALTER TABLE "AssistantRule" ADD CONSTRAINT "AssistantRule_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AssistantRuleEvent" ADD CONSTRAINT "AssistantRuleEvent_ruleId_fkey"
  FOREIGN KEY ("ruleId") REFERENCES "AssistantRule"("id") ON DELETE CASCADE ON UPDATE CASCADE;
