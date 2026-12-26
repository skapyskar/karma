CREATE TABLE "AssistantWorkflow" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "inputFingerprint" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'RECEIVED',
    "outcomeJson" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "completedAt" TIMESTAMP(3),
    CONSTRAINT "AssistantWorkflow_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AssistantWorkflowEvent" (
    "id" TEXT NOT NULL,
    "workflowId" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "detailsJson" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AssistantWorkflowEvent_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AssistantWorkflowStep" (
    "id" TEXT NOT NULL,
    "workflowId" TEXT NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "operationId" TEXT,
    "capabilityId" TEXT NOT NULL,
    "inputFingerprint" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'RUNNING',
    "receiptId" TEXT,
    "errorCode" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "completedAt" TIMESTAMP(3),
    CONSTRAINT "AssistantWorkflowStep_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "AssistantActionLog" ADD COLUMN "workflowId" TEXT;

ALTER TABLE "AssistantWorkflow"
    ADD CONSTRAINT "AssistantWorkflow_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AssistantWorkflowEvent"
    ADD CONSTRAINT "AssistantWorkflowEvent_workflowId_fkey"
    FOREIGN KEY ("workflowId") REFERENCES "AssistantWorkflow"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AssistantWorkflowStep"
    ADD CONSTRAINT "AssistantWorkflowStep_workflowId_fkey"
    FOREIGN KEY ("workflowId") REFERENCES "AssistantWorkflow"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AssistantActionLog"
    ADD CONSTRAINT "AssistantActionLog_workflowId_fkey"
    FOREIGN KEY ("workflowId") REFERENCES "AssistantWorkflow"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE UNIQUE INDEX "AssistantWorkflow_userId_requestId_key" ON "AssistantWorkflow"("userId", "requestId");
CREATE INDEX "AssistantWorkflow_userId_status_updatedAt_idx" ON "AssistantWorkflow"("userId", "status", "updatedAt");
CREATE INDEX "AssistantWorkflowEvent_workflowId_createdAt_idx" ON "AssistantWorkflowEvent"("workflowId", "createdAt");
CREATE UNIQUE INDEX "AssistantWorkflowStep_workflowId_ordinal_key" ON "AssistantWorkflowStep"("workflowId", "ordinal");
CREATE UNIQUE INDEX "AssistantWorkflowStep_workflowId_operationId_key" ON "AssistantWorkflowStep"("workflowId", "operationId");
CREATE INDEX "AssistantWorkflowStep_workflowId_state_ordinal_idx" ON "AssistantWorkflowStep"("workflowId", "state", "ordinal");
CREATE INDEX "AssistantActionLog_userId_workflowId_idx" ON "AssistantActionLog"("userId", "workflowId");
