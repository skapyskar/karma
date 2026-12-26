BEGIN;

-- Serialize sequence allocation per account until the writing transaction ends.
-- A sequence/identity column alone can allocate numbers in a different order to commit.
LOCK TABLE "Task", "TaskTombstone" IN SHARE ROW EXCLUSIVE MODE;
CREATE TABLE "TaskChangeClock" (
  "userId" text PRIMARY KEY REFERENCES "User"(id) ON DELETE CASCADE,
  revision bigint NOT NULL
);
CREATE TABLE "TaskChange" (
  "userId" text NOT NULL REFERENCES "User"(id) ON DELETE CASCADE,
  revision bigint NOT NULL,
  "taskId" text NOT NULL,
  PRIMARY KEY ("userId", revision)
);

INSERT INTO "TaskChange" ("userId", revision, "taskId")
SELECT "userId", row_number() OVER (PARTITION BY "userId" ORDER BY id), id
FROM (SELECT "userId", id FROM "Task" UNION SELECT "userId", "taskId" FROM "TaskTombstone") initial;
INSERT INTO "TaskChangeClock" SELECT "userId", max(revision) FROM "TaskChange" GROUP BY "userId";

CREATE FUNCTION karma_record_task_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  owner_id text;
  task_id text;
  rev bigint;
BEGIN
  IF TG_OP = 'DELETE' THEN
    owner_id := OLD."userId";
    task_id := OLD.id;
  ELSE
    owner_id := NEW."userId";
    task_id := NEW.id;
  END IF;
  -- Cascading account deletion removes the feed too.
  IF NOT EXISTS (SELECT 1 FROM "User" WHERE id = owner_id) THEN RETURN NULL; END IF;
  INSERT INTO "TaskChangeClock" AS clock ("userId", revision) VALUES (owner_id, 1)
    ON CONFLICT ("userId") DO UPDATE SET revision = clock.revision + 1
    RETURNING revision INTO rev;
  INSERT INTO "TaskChange" VALUES (owner_id, rev, task_id);
  RETURN NULL;
END;
$$;
CREATE TRIGGER karma_task_changed AFTER INSERT OR UPDATE OR DELETE ON "Task"
FOR EACH ROW EXECUTE FUNCTION karma_record_task_change();
COMMIT;
