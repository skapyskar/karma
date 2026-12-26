-- CreateTable
CREATE TABLE "TaskTombstone" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "deletedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TaskTombstone_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TaskTombstone_userId_deletedAt_idx" ON "TaskTombstone"("userId", "deletedAt");

-- CreateIndex
CREATE UNIQUE INDEX "TaskTombstone_userId_taskId_key" ON "TaskTombstone"("userId", "taskId");

-- AddForeignKey
ALTER TABLE "TaskTombstone" ADD CONSTRAINT "TaskTombstone_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
