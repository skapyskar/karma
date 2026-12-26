BEGIN;

-- Ordered, account-scoped shared-data journal. Realtime Broadcast is an
-- optimization; clients still catch up through authenticated sync/pull.
CREATE TABLE "SyncChangeClock" (
  "userId" text PRIMARY KEY REFERENCES "User"(id) ON DELETE CASCADE,
  revision bigint NOT NULL
);

CREATE TABLE "SyncChange" (
  "userId" text NOT NULL REFERENCES "User"(id) ON DELETE CASCADE,
  revision bigint NOT NULL,
  "entityType" varchar(64) NOT NULL,
  "entityId" varchar(128) NOT NULL,
  operation varchar(16) NOT NULL,
  "entityVersion" bigint,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("userId", revision)
);
CREATE INDEX "SyncChange_userId_entityType_revision_idx" ON "SyncChange"("userId", "entityType", revision);

-- Private Broadcast authorization uses a short-lived server JWT. GitGud user
-- IDs are cuid strings, so the signed app_user_id claim is the RLS identity.
DO $$
BEGIN
  IF to_regclass('realtime.messages') IS NULL OR to_regprocedure('realtime.send(jsonb,text,text,boolean)') IS NULL THEN
    RAISE NOTICE 'Supabase Realtime unavailable; durable journal remains enabled and clients use fallback pulls';
    RETURN;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'realtime' AND tablename = 'messages' AND policyname = 'karma_user_sync_receive'
  ) THEN
    EXECUTE $policy$
      CREATE POLICY karma_user_sync_receive ON realtime.messages
      FOR SELECT TO authenticated
      USING (topic = realtime.topic() AND realtime.topic() = 'user:' || (SELECT auth.jwt()->>'app_user_id'))
    $policy$;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION karma_record_account_sync_change(
  p_user_id text,
  p_entity_type text,
  p_entity_id text,
  p_operation text,
  p_entity_version bigint
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  next_revision bigint;
BEGIN
  IF p_user_id IS NULL OR p_entity_id IS NULL OR NOT EXISTS (SELECT 1 FROM public."User" WHERE id = p_user_id) THEN
    RETURN;
  END IF;
  INSERT INTO public."SyncChangeClock" AS clock ("userId", revision) VALUES (p_user_id, 1)
    ON CONFLICT ("userId") DO UPDATE SET revision = clock.revision + 1
    RETURNING revision INTO next_revision;
  INSERT INTO public."SyncChange" ("userId", revision, "entityType", "entityId", operation, "entityVersion")
    VALUES (p_user_id, next_revision, left(p_entity_type, 64), left(p_entity_id, 128), p_operation, p_entity_version);
  -- Keep a bounded tail. Clients older than the retained range receive an
  -- invalidation and rebuild their server-backed view; task tombstones stay
  -- covered by the separately ordered TaskChange feed.
  DELETE FROM public."SyncChange" WHERE "userId" = p_user_id AND revision <= next_revision - 10000;

  IF to_regprocedure('realtime.send(jsonb,text,text,boolean)') IS NOT NULL THEN
    BEGIN
      EXECUTE 'SELECT realtime.send($1, $2, $3, $4)'
        USING jsonb_build_object('kind', 'invalidate'), 'sync-invalidate', 'user:' || p_user_id, true;
    EXCEPTION WHEN OTHERS THEN
      -- Realtime is only a hint. A Realtime outage must not roll back the
      -- authoritative mutation or its durable journal entry.
      RAISE WARNING 'GitGud Realtime invalidation failed (SQLSTATE %)', SQLSTATE;
    END;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION karma_record_user_sync_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  row_data jsonb;
  owner_id text;
  entity_id text;
  version_text text;
BEGIN
  IF TG_OP = 'DELETE' THEN row_data := to_jsonb(OLD);
  ELSE row_data := to_jsonb(NEW);
  END IF;
  owner_id := row_data->>TG_ARGV[0];
  entity_id := COALESCE(row_data->>'id', row_data->>TG_ARGV[0]);
  version_text := row_data->>'version';
  PERFORM public.karma_record_account_sync_change(owner_id, TG_ARGV[1], entity_id,
    CASE WHEN TG_OP = 'DELETE' THEN 'DELETE' ELSE 'UPSERT' END,
    CASE WHEN version_text ~ '^[0-9]+$' THEN version_text::bigint ELSE NULL END);
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION karma_record_related_user_sync_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  row_data jsonb;
  related_id text;
  entity_id text;
BEGIN
  IF TG_OP = 'DELETE' THEN row_data := to_jsonb(OLD);
  ELSE row_data := to_jsonb(NEW);
  END IF;
  IF TG_TABLE_NAME = 'AssistantRoutineVersion' THEN
    related_id := row_data->>'routineId';
    SELECT "userId" INTO entity_id FROM public."AssistantRoutine" WHERE id = related_id;
  ELSIF TG_TABLE_NAME = 'AssistantRuleEvent' THEN
    related_id := row_data->>'ruleId';
    SELECT "userId" INTO entity_id FROM public."AssistantRule" WHERE id = related_id;
  ELSIF TG_TABLE_NAME IN ('AssistantWorkflowEvent', 'AssistantWorkflowStep') THEN
    related_id := row_data->>'workflowId';
    SELECT "userId" INTO entity_id FROM public."AssistantWorkflow" WHERE id = related_id;
  ELSE
    related_id := row_data->>'reminderId';
    SELECT "userId" INTO entity_id FROM public."Reminder" WHERE id = related_id;
  END IF;
  PERFORM public.karma_record_account_sync_change(entity_id, TG_TABLE_NAME,
    COALESCE(row_data->>'id', related_id), CASE WHEN TG_OP = 'DELETE' THEN 'DELETE' ELSE 'UPSERT' END, NULL);
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION karma_record_fam_sync_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  old_row jsonb;
  new_row jsonb;
  fam_ids text[] := ARRAY[]::text[];
  fam_id text;
  owner_id text;
  entity_id text;
  extra_user_ids text[] := ARRAY[]::text[];
  version_text text;
  operation_name text;
  member_id text;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN old_row := to_jsonb(OLD); END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN new_row := to_jsonb(NEW); END IF;
  operation_name := CASE WHEN TG_OP = 'DELETE' THEN 'DELETE' ELSE 'UPSERT' END;

  IF TG_TABLE_NAME = 'Fam' THEN
    IF old_row IS NOT NULL THEN
      fam_ids := array_append(fam_ids, old_row->>'id');
      owner_id := old_row->>'ownerId';
      entity_id := old_row->>'id';
    END IF;
    IF new_row IS NOT NULL THEN
      fam_ids := array_append(fam_ids, new_row->>'id');
      IF owner_id IS DISTINCT FROM new_row->>'ownerId' THEN
        -- The previous and current owners both need the invalidation.
        PERFORM public.karma_record_account_sync_change(owner_id, TG_TABLE_NAME, new_row->>'id', operation_name, NULL);
      END IF;
      owner_id := new_row->>'ownerId';
      entity_id := new_row->>'id';
    END IF;
    IF TG_OP = 'DELETE' THEN
      SELECT COALESCE(array_agg(DISTINCT user_id), ARRAY[]::text[]) INTO extra_user_ids
      FROM (
        SELECT "invitedUserId" AS user_id FROM public."FamInvite" WHERE "famId" = old_row->>'id'
        UNION SELECT "invitedById" FROM public."FamInvite" WHERE "famId" = old_row->>'id'
      ) invite_users WHERE user_id IS NOT NULL;
    END IF;
  ELSIF TG_TABLE_NAME = 'FamMembership' THEN
    IF old_row IS NOT NULL THEN
      fam_ids := array_append(fam_ids, old_row->>'famId');
      entity_id := old_row->>'id';
      extra_user_ids := array_append(extra_user_ids, old_row->>'userId');
    END IF;
    IF new_row IS NOT NULL THEN
      fam_ids := array_append(fam_ids, new_row->>'famId');
      entity_id := new_row->>'id';
      extra_user_ids := array_append(extra_user_ids, new_row->>'userId');
    END IF;
  ELSIF TG_TABLE_NAME = 'FamInvite' THEN
    IF old_row IS NOT NULL THEN
      fam_ids := array_append(fam_ids, old_row->>'famId');
      entity_id := old_row->>'id';
      extra_user_ids := array_append(extra_user_ids, old_row->>'invitedUserId');
      extra_user_ids := array_append(extra_user_ids, old_row->>'invitedById');
    END IF;
    IF new_row IS NOT NULL THEN
      fam_ids := array_append(fam_ids, new_row->>'famId');
      entity_id := new_row->>'id';
      extra_user_ids := array_append(extra_user_ids, new_row->>'invitedUserId');
      extra_user_ids := array_append(extra_user_ids, new_row->>'invitedById');
    END IF;
  ELSIF TG_TABLE_NAME = 'FamGoalVote' THEN
    IF old_row IS NOT NULL THEN
      SELECT "famId" INTO fam_id FROM public."FamGoal" WHERE id = old_row->>'goalId';
      IF fam_id IS NOT NULL THEN fam_ids := array_append(fam_ids, fam_id); END IF;
      entity_id := old_row->>'id';
      extra_user_ids := array_append(extra_user_ids, old_row->>'userId');
    END IF;
    IF new_row IS NOT NULL THEN
      SELECT "famId" INTO fam_id FROM public."FamGoal" WHERE id = new_row->>'goalId';
      IF fam_id IS NOT NULL THEN fam_ids := array_append(fam_ids, fam_id); END IF;
      entity_id := new_row->>'id';
      extra_user_ids := array_append(extra_user_ids, new_row->>'userId');
    END IF;
  ELSIF TG_TABLE_NAME = 'FamGoal' THEN
    IF old_row IS NOT NULL THEN
      fam_ids := array_append(fam_ids, old_row->>'famId');
      entity_id := old_row->>'id';
      extra_user_ids := array_append(extra_user_ids, old_row->>'proposedById');
    END IF;
    IF new_row IS NOT NULL THEN
      fam_ids := array_append(fam_ids, new_row->>'famId');
      entity_id := new_row->>'id';
      extra_user_ids := array_append(extra_user_ids, new_row->>'proposedById');
    END IF;
  ELSIF TG_TABLE_NAME = 'FamActivity' THEN
    IF old_row IS NOT NULL THEN
      fam_ids := array_append(fam_ids, old_row->>'famId');
      entity_id := old_row->>'id';
      extra_user_ids := array_append(extra_user_ids, old_row->>'actorId');
    END IF;
    IF new_row IS NOT NULL THEN
      fam_ids := array_append(fam_ids, new_row->>'famId');
      entity_id := new_row->>'id';
      extra_user_ids := array_append(extra_user_ids, new_row->>'actorId');
    END IF;
  ELSIF TG_TABLE_NAME = 'FamChallenge' THEN
    IF old_row IS NOT NULL THEN
      fam_ids := array_append(fam_ids, old_row->>'famId');
      entity_id := old_row->>'id';
      extra_user_ids := array_append(extra_user_ids, old_row->>'challengerId');
      extra_user_ids := array_append(extra_user_ids, old_row->>'opponentId');
      extra_user_ids := array_append(extra_user_ids, old_row->>'winnerId');
    END IF;
    IF new_row IS NOT NULL THEN
      fam_ids := array_append(fam_ids, new_row->>'famId');
      entity_id := new_row->>'id';
      extra_user_ids := array_append(extra_user_ids, new_row->>'challengerId');
      extra_user_ids := array_append(extra_user_ids, new_row->>'opponentId');
      extra_user_ids := array_append(extra_user_ids, new_row->>'winnerId');
    END IF;
  ELSE
    IF old_row IS NOT NULL THEN
      fam_ids := array_append(fam_ids, old_row->>'famId');
      entity_id := COALESCE(old_row->>'id', old_row->>'famId');
    END IF;
    IF new_row IS NOT NULL THEN
      fam_ids := array_append(fam_ids, new_row->>'famId');
      entity_id := COALESCE(new_row->>'id', new_row->>'famId');
    END IF;
  END IF;
  fam_ids := array_remove(fam_ids, NULL);
  IF cardinality(fam_ids) = 0 OR entity_id IS NULL THEN RETURN NULL; END IF;
  version_text := COALESCE(new_row->>'version', old_row->>'version');
  FOR member_id IN
    SELECT "userId" FROM public."FamMembership" WHERE "famId" = ANY(fam_ids)
    UNION SELECT "ownerId" FROM public."Fam" WHERE id = ANY(fam_ids)
    UNION SELECT owner_id WHERE owner_id IS NOT NULL
    UNION SELECT unnest(extra_user_ids)
  LOOP
    PERFORM public.karma_record_account_sync_change(member_id, TG_TABLE_NAME, entity_id,
      operation_name, CASE WHEN version_text ~ '^[0-9]+$' THEN version_text::bigint ELSE NULL END);
  END LOOP;
  IF TG_TABLE_NAME = 'Fam' AND TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NULL;
END;
$$;

DO $$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'Task', 'DayLog', 'Reminder', 'InventoryItem', 'AssistantConnection', 'AssistantSettings',
    'AssistantSession', 'AssistantMemory', 'AssistantRoutine', 'AssistantRoutineRun', 'AssistantRule',
    'AssistantActionLog', 'AssistantWorkflow'
  ] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS karma_sync_change ON public.%I', table_name);
    EXECUTE format(
      'CREATE TRIGGER karma_sync_change AFTER INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION karma_record_user_sync_change(%L, %L)',
      table_name, 'userId', table_name
    );
  END LOOP;

  EXECUTE 'DROP TRIGGER IF EXISTS karma_sync_change ON public."User"';
  EXECUTE 'CREATE TRIGGER karma_sync_change AFTER INSERT OR UPDATE ON public."User" FOR EACH ROW EXECUTE FUNCTION karma_record_user_sync_change(''id'', ''User'')';

  FOREACH table_name IN ARRAY ARRAY[
    'AssistantRoutineVersion', 'AssistantRuleEvent', 'AssistantWorkflowEvent', 'AssistantWorkflowStep', 'ReminderDelivery'
  ] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS karma_related_sync_change ON public.%I', table_name);
    EXECUTE format(
      'CREATE TRIGGER karma_related_sync_change AFTER INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION karma_record_related_user_sync_change()',
      table_name
    );
  END LOOP;

  FOREACH table_name IN ARRAY ARRAY[
    'Fam', 'FamMembership', 'FamInvite', 'FamGoal', 'FamGoalVote', 'FamAchievement', 'FamActivity',
    'FamChallenge', 'FamDailyStat'
  ] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS karma_fam_sync_change ON public.%I', table_name);
    IF table_name = 'Fam' THEN
      EXECUTE 'CREATE TRIGGER karma_fam_sync_change AFTER INSERT OR UPDATE ON public."Fam" FOR EACH ROW EXECUTE FUNCTION karma_record_fam_sync_change()';
      EXECUTE 'DROP TRIGGER IF EXISTS karma_fam_sync_change_before_delete ON public."Fam"';
      EXECUTE 'CREATE TRIGGER karma_fam_sync_change_before_delete BEFORE DELETE ON public."Fam" FOR EACH ROW EXECUTE FUNCTION karma_record_fam_sync_change()';
    ELSE
      EXECUTE format(
        'CREATE TRIGGER karma_fam_sync_change AFTER INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION karma_record_fam_sync_change()',
        table_name
      );
    END IF;
  END LOOP;
END;
$$;

-- Server-owned objects: do not inherit Supabase client API grants.
ALTER TABLE public."SyncChangeClock" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public."SyncChangeClock" FROM PUBLIC;
ALTER TABLE public."SyncChange" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public."SyncChange" FROM PUBLIC;
REVOKE ALL ON FUNCTION public.karma_record_account_sync_change(text, text, text, text, bigint) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.karma_record_user_sync_change() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.karma_record_related_user_sync_change() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.karma_record_fam_sync_change() FROM PUBLIC;
DO $$
DECLARE client_role text;
BEGIN
  FOR client_role IN SELECT rolname::text FROM pg_roles WHERE rolname IN ('anon', 'authenticated') LOOP
    EXECUTE format('REVOKE ALL ON TABLE public."SyncChangeClock" FROM %I', client_role);
    IF has_table_privilege(client_role, 'public."SyncChangeClock"', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') THEN
      RAISE EXCEPTION 'Unexpected inherited client grant on SyncChangeClock';
    END IF;
    EXECUTE format('REVOKE ALL ON TABLE public."SyncChange" FROM %I', client_role);
    IF has_table_privilege(client_role, 'public."SyncChange"', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') THEN
      RAISE EXCEPTION 'Unexpected inherited client grant on SyncChange';
    END IF;
    EXECUTE format('REVOKE ALL ON FUNCTION public.karma_record_account_sync_change(text, text, text, text, bigint) FROM %I', client_role);
    IF has_function_privilege(client_role, 'public.karma_record_account_sync_change(text, text, text, text, bigint)', 'EXECUTE') THEN
      RAISE EXCEPTION 'Unexpected inherited client function grant';
    END IF;
    EXECUTE format('REVOKE ALL ON FUNCTION public.karma_record_user_sync_change() FROM %I', client_role);
    IF has_function_privilege(client_role, 'public.karma_record_user_sync_change()', 'EXECUTE') THEN
      RAISE EXCEPTION 'Unexpected inherited client function grant';
    END IF;
    EXECUTE format('REVOKE ALL ON FUNCTION public.karma_record_related_user_sync_change() FROM %I', client_role);
    IF has_function_privilege(client_role, 'public.karma_record_related_user_sync_change()', 'EXECUTE') THEN
      RAISE EXCEPTION 'Unexpected inherited client function grant';
    END IF;
    EXECUTE format('REVOKE ALL ON FUNCTION public.karma_record_fam_sync_change() FROM %I', client_role);
    IF has_function_privilege(client_role, 'public.karma_record_fam_sync_change()', 'EXECUTE') THEN
      RAISE EXCEPTION 'Unexpected inherited client function grant';
    END IF;
  END LOOP;
END;
$$;

COMMIT;
