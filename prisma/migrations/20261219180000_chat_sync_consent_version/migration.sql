ALTER TABLE "AssistantSettings" ADD COLUMN "sessionSyncVersion" TEXT;
UPDATE "AssistantSettings" SET "sessionSyncVersion" = gen_random_uuid()::text WHERE "sessionSyncEnabled";
