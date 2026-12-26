CREATE TABLE "AssistantConnection" (
    "userId" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "encryptedKey" TEXT NOT NULL,
    CONSTRAINT "AssistantConnection_pkey" PRIMARY KEY ("userId"),
    CONSTRAINT "AssistantConnection_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

ALTER TABLE "AssistantConnection" ENABLE ROW LEVEL SECURITY;
