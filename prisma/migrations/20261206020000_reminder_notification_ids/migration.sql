ALTER TABLE "ReminderDelivery"
  ADD COLUMN "notificationIds" INTEGER[] NOT NULL DEFAULT ARRAY[]::INTEGER[];

UPDATE "ReminderDelivery"
SET "notificationIds" = ARRAY["notificationId"]
WHERE cardinality("notificationIds") = 0;
