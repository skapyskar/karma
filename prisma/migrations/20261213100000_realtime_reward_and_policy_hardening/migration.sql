-- Preserve the already-applied 20261211090000 migration checksum. Apply these
-- fixes forward so existing installations receive the same behavior as new DBs.

-- Reassert the narrow private-channel policy instead of trusting an earlier
-- policy created under the same name.
DO $$
BEGIN
  IF to_regclass('realtime.messages') IS NOT NULL
     AND to_regprocedure('realtime.send(jsonb,text,text,boolean)') IS NOT NULL THEN
    EXECUTE 'DROP POLICY IF EXISTS karma_user_sync_receive ON realtime.messages';
    EXECUTE $policy$
      CREATE POLICY karma_user_sync_receive ON realtime.messages
      FOR SELECT TO authenticated
      USING (topic = realtime.topic() AND realtime.topic() = 'user:' || (SELECT auth.jwt()->>'app_user_id'))
    $policy$;
  END IF;
END;
$$;

-- Related rows do not contain an account ID directly. Resolve their owner
-- through the parent before writing an account-scoped journal entry.
CREATE OR REPLACE FUNCTION public.karma_record_related_user_sync_change()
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
  ELSIF TG_TABLE_NAME = 'TaskReward' THEN
    related_id := row_data->>'taskId';
    SELECT "userId" INTO entity_id FROM public."Task" WHERE id = related_id;
  ELSE
    related_id := row_data->>'reminderId';
    SELECT "userId" INTO entity_id FROM public."Reminder" WHERE id = related_id;
  END IF;
  PERFORM public.karma_record_account_sync_change(entity_id, TG_TABLE_NAME,
    COALESCE(row_data->>'id', related_id), CASE WHEN TG_OP = 'DELETE' THEN 'DELETE' ELSE 'UPSERT' END, NULL);
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS karma_related_sync_change ON public."TaskReward";
CREATE TRIGGER karma_related_sync_change
  AFTER INSERT OR UPDATE OR DELETE ON public."TaskReward"
  FOR EACH ROW EXECUTE FUNCTION public.karma_record_related_user_sync_change();

-- These SECURITY DEFINER helpers are trigger-only, not client-callable RPCs.
REVOKE ALL ON FUNCTION public.karma_record_account_sync_change(text, text, text, text, bigint) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.karma_record_user_sync_change() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.karma_record_related_user_sync_change() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.karma_record_fam_sync_change() FROM PUBLIC;
