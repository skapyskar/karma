-- Separate control-plane record: never attach synchronization-journal triggers.
CREATE TABLE "ActiveDeviceLease" (
    "userId" TEXT NOT NULL PRIMARY KEY REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "holderHash" TEXT NOT NULL,
    "leaseId" TEXT NOT NULL,
    "kind" TEXT NOT NULL CHECK ("kind" IN ('android', 'web')),
    "expiresAt" TIMESTAMPTZ(3) NOT NULL
);
ALTER TABLE "ActiveDeviceLease" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "ActiveDeviceLease" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        EXECUTE 'REVOKE ALL ON TABLE "ActiveDeviceLease" FROM anon';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        EXECUTE 'REVOKE ALL ON TABLE "ActiveDeviceLease" FROM authenticated';
    END IF;
END $$;
