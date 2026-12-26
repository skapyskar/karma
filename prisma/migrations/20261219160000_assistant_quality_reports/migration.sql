BEGIN;

CREATE TABLE "AssistantQualityReport" (
    "userId" TEXT NOT NULL,
    "counts" JSONB NOT NULL,
    "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AssistantQualityReport_pkey" PRIMARY KEY ("userId")
);
CREATE INDEX "AssistantQualityReport_expiresAt_idx" ON "AssistantQualityReport"("expiresAt");
ALTER TABLE "AssistantQualityReport" ADD CONSTRAINT "AssistantQualityReport_userId_fkey"
FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Server-owned objects: do not inherit Supabase client API grants.
ALTER TABLE public."AssistantQualityReport" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public."AssistantQualityReport" FROM PUBLIC;
DO $$
DECLARE client_role text;
BEGIN
  FOR client_role IN SELECT rolname::text FROM pg_roles WHERE rolname IN ('anon', 'authenticated') LOOP
    EXECUTE format('REVOKE ALL ON TABLE public."AssistantQualityReport" FROM %I', client_role);
    IF has_table_privilege(client_role, 'public."AssistantQualityReport"', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') THEN
      RAISE EXCEPTION 'Unexpected inherited client grant on AssistantQualityReport';
    END IF;
  END LOOP;
END;
$$;

COMMIT;
