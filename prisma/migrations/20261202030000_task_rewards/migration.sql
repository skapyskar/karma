CREATE TABLE "TaskReward" (
  id bigserial PRIMARY KEY,
  "taskId" text NOT NULL REFERENCES "Task"(id) ON DELETE CASCADE,
  day timestamp(3) NOT NULL,
  tier "TaskTier" NOT NULL,
  ticks integer NOT NULL,
  xp integer NOT NULL,
  coins integer NOT NULL,
  finished boolean NOT NULL
);
CREATE INDEX "TaskReward_taskId_id_idx" ON "TaskReward"("taskId", id);
