BEGIN;

CREATE TABLE "AuthAttemptLimit" (
    "key" TEXT NOT NULL,
    "count" INTEGER NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AuthAttemptLimit_pkey" PRIMARY KEY ("key"),
    CONSTRAINT "AuthAttemptLimit_positive_count" CHECK ("count" > 0)
);
CREATE INDEX "AuthAttemptLimit_expiresAt_idx" ON "AuthAttemptLimit"("expiresAt");
ALTER TABLE "AuthAttemptLimit" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "AssistantQualityReport" ENABLE ROW LEVEL SECURITY;

-- Server-owned objects: do not inherit Supabase client API grants.
ALTER TABLE public."AuthAttemptLimit" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public."AuthAttemptLimit" FROM PUBLIC;
DO $$
DECLARE client_role text;
BEGIN
  FOR client_role IN SELECT rolname::text FROM pg_roles WHERE rolname IN ('anon', 'authenticated') LOOP
    EXECUTE format('REVOKE ALL ON TABLE public."AuthAttemptLimit" FROM %I', client_role);
    IF has_table_privilege(client_role, 'public."AuthAttemptLimit"', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') THEN
      RAISE EXCEPTION 'Unexpected inherited client grant on AuthAttemptLimit';
    END IF;
  END LOOP;
END;
$$;

COMMIT;
