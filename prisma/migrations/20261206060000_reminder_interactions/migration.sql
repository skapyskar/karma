ALTER TABLE "ReminderDelivery"
  ADD COLUMN "lastAction" VARCHAR(24),
  ADD COLUMN "lastActionAt" TIMESTAMP(3),
  ADD COLUMN "snoozedUntil" TIMESTAMP(3);
