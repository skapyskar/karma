CREATE TYPE "ReminderStatus" AS ENUM ('PENDING_DELIVERY', 'SCHEDULED', 'FAILED', 'CANCELLED');

CREATE TABLE "Reminder" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "clientRequestId" TEXT NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "scheduledAt" TIMESTAMP(3) NOT NULL,
    "timeZone" VARCHAR(100) NOT NULL,
    "repeatDays" VARCHAR(13),
    "status" "ReminderStatus" NOT NULL DEFAULT 'PENDING_DELIVERY',
    "taskId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Reminder_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ReminderDelivery" (
    "id" TEXT NOT NULL,
    "reminderId" TEXT NOT NULL,
    "deviceId" VARCHAR(64) NOT NULL,
    "notificationId" INTEGER NOT NULL,
    "status" VARCHAR(24) NOT NULL DEFAULT 'scheduled',
    "lastError" VARCHAR(240),
    "scheduledAt" TIMESTAMP(3),
    "deliveredAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ReminderDelivery_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "Reminder" ADD CONSTRAINT "Reminder_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Reminder" ADD CONSTRAINT "Reminder_taskId_fkey"
    FOREIGN KEY ("taskId") REFERENCES "Task"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ReminderDelivery" ADD CONSTRAINT "ReminderDelivery_reminderId_fkey"
    FOREIGN KEY ("reminderId") REFERENCES "Reminder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE UNIQUE INDEX "Reminder_userId_clientRequestId_key" ON "Reminder"("userId", "clientRequestId");
CREATE INDEX "Reminder_userId_status_scheduledAt_idx" ON "Reminder"("userId", "status", "scheduledAt");
CREATE INDEX "Reminder_taskId_idx" ON "Reminder"("taskId");
CREATE UNIQUE INDEX "ReminderDelivery_reminderId_deviceId_key" ON "ReminderDelivery"("reminderId", "deviceId");
CREATE UNIQUE INDEX "ReminderDelivery_deviceId_notificationId_key" ON "ReminderDelivery"("deviceId", "notificationId");
CREATE INDEX "ReminderDelivery_reminderId_status_idx" ON "ReminderDelivery"("reminderId", "status");
