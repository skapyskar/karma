CREATE TABLE "AssistantRoutine" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "normalizedName" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "stepsJson" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),
    CONSTRAINT "AssistantRoutine_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AssistantRoutineVersion" (
    "id" TEXT NOT NULL,
    "routineId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "stepsJson" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AssistantRoutineVersion_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AssistantRoutineRun" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "routineId" TEXT,
    "routineName" TEXT NOT NULL,
    "routineVersion" INTEGER NOT NULL,
    "requestId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'RUNNING',
    "resultsJson" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    CONSTRAINT "AssistantRoutineRun_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AssistantRoutine_userId_normalizedName_live_key" ON "AssistantRoutine"("userId", "normalizedName") WHERE "deletedAt" IS NULL;
CREATE INDEX "AssistantRoutine_userId_enabled_deletedAt_idx" ON "AssistantRoutine"("userId", "enabled", "deletedAt");
CREATE UNIQUE INDEX "AssistantRoutineVersion_routineId_version_key" ON "AssistantRoutineVersion"("routineId", "version");
CREATE UNIQUE INDEX "AssistantRoutineRun_userId_requestId_key" ON "AssistantRoutineRun"("userId", "requestId");
CREATE INDEX "AssistantRoutineRun_userId_createdAt_idx" ON "AssistantRoutineRun"("userId", "createdAt");
CREATE INDEX "AssistantRoutineRun_routineId_createdAt_idx" ON "AssistantRoutineRun"("routineId", "createdAt");

ALTER TABLE "AssistantRoutine" ADD CONSTRAINT "AssistantRoutine_userId_fkey"
FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AssistantRoutineVersion" ADD CONSTRAINT "AssistantRoutineVersion_routineId_fkey"
FOREIGN KEY ("routineId") REFERENCES "AssistantRoutine"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AssistantRoutineRun" ADD CONSTRAINT "AssistantRoutineRun_userId_fkey"
FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AssistantRoutineRun" ADD CONSTRAINT "AssistantRoutineRun_routineId_fkey"
FOREIGN KEY ("routineId") REFERENCES "AssistantRoutine"("id") ON DELETE SET NULL ON UPDATE CASCADE;
