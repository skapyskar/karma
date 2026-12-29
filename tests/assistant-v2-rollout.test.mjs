import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { createJiti } from "jiti";

const { assistantV2Enabled, selectedAssistantV2Model, isSupportedAssistantV2Model, SARVAM_V2_MODELS } =
  await createJiti(import.meta.url).import("../src/lib/assistant/sarvamConfig.ts");
const keys = ["KARMA_ASSISTANT_V2", "KARMA_ASSISTANT_V2_ROLLOUT", "KARMA_ASSISTANT_V2_ACCOUNT_IDS",
  "KARMA_V2_PLANNER_MODEL", "AI_PROVIDER", "AI_MODEL", "SARVAM_API_KEY", "SARVAM_MODEL"];
const before = Object.fromEntries(keys.map(key => [key, process.env[key]]));
const reset = () => { for (const key of keys) delete process.env[key]; };
afterEach(() => { reset(); for (const key of keys) if (before[key] !== undefined) process.env[key] = before[key]; });
const optIn = () => { reset(); process.env.KARMA_ASSISTANT_V2 = "true"; };

test("V2 rollout is Sarvam-only, off by default, and globally enabled only by explicit opt-in", () => {
  reset();
  assert.equal(assistantV2Enabled("sarvam", "account-a"), false);
  process.env.KARMA_ASSISTANT_V2_ROLLOUT = "all";
  assert.equal(assistantV2Enabled("sarvam", "account-a"), false);
  optIn();
  assert.equal(assistantV2Enabled("sarvam", "account-a"), true);
  process.env.KARMA_ASSISTANT_V2_ROLLOUT = "all";
  assert.equal(assistantV2Enabled("sarvam", "account-b"), true);
  for (const provider of ["openrouter", "openai", "gemini", "mock", "Sarvam"]) {
    assert.equal(assistantV2Enabled(provider, "account-a"), false);
  }
  process.env.KARMA_ASSISTANT_V2 = "false";
  assert.equal(assistantV2Enabled("sarvam", "account-a"), false);
});

test("server account canary admits only exact authenticated allowlist accounts", () => {
  optIn();
  process.env.KARMA_ASSISTANT_V2_ROLLOUT = "allowlist";
  process.env.KARMA_ASSISTANT_V2_ACCOUNT_IDS = "account-a, account-b";
  for (const accountId of ["account-a", "account-b"]) assert.equal(assistantV2Enabled("sarvam", accountId), true);
  for (const accountId of [undefined, "", "account-A", "account", "account-c", " account-a", "account-a,account-b"]) {
    assert.equal(assistantV2Enabled("sarvam", accountId), false);
  }
  assert.equal(assistantV2Enabled("openrouter", "account-a"), false);
  delete process.env.KARMA_ASSISTANT_V2;
  assert.equal(assistantV2Enabled("sarvam", "account-a"), false);
});

test("malformed, unscoped and conflicting rollout settings fail closed", () => {
  optIn();
  for (const mode of ["", "ALL", "allow-list", "percent", " all", "true"]) {
    process.env.KARMA_ASSISTANT_V2_ROLLOUT = mode;
    assert.equal(assistantV2Enabled("sarvam", "account-a"), false);
  }
  process.env.KARMA_ASSISTANT_V2_ROLLOUT = "allowlist";
  for (const value of [undefined, "", "*", "account-a,", "account-a,,account-b", "account-a,account-a", "account-a, bad id",
    "account-a,https://example.com", "account-a,"+"x".repeat(129), Array.from({length:257},(_,i)=>"account-"+i).join(",")]) {
    if (value === undefined) delete process.env.KARMA_ASSISTANT_V2_ACCOUNT_IDS;
    else process.env.KARMA_ASSISTANT_V2_ACCOUNT_IDS = value;
    assert.equal(assistantV2Enabled("sarvam", "account-a"), false);
  }
  process.env.KARMA_ASSISTANT_V2_ACCOUNT_IDS = "account-a";
  process.env.KARMA_ASSISTANT_V2_ROLLOUT = "all";
  assert.equal(assistantV2Enabled("sarvam", "account-a"), false);
  delete process.env.KARMA_ASSISTANT_V2_ROLLOUT;
  assert.equal(assistantV2Enabled("sarvam", "account-a"), false);
});

test("V2 model override never silently falls back when explicitly unsupported", () => {
  reset();
  assert.equal(selectedAssistantV2Model(), "sarvam-105b");
  process.env.SARVAM_API_KEY = "synthetic-key";
  process.env.SARVAM_MODEL = "sarvam-105b";
  process.env.KARMA_V2_PLANNER_MODEL = "glm5.3-flash";
  assert.equal(selectedAssistantV2Model(), "glm5.3-flash");
  assert.deepEqual(SARVAM_V2_MODELS, ["sarvam-105b", "glm5.3-flash"]);
  assert.equal(isSupportedAssistantV2Model(selectedAssistantV2Model()), true);
  process.env.KARMA_V2_PLANNER_MODEL = "unreviewed-model";
  assert.equal(selectedAssistantV2Model(), "unreviewed-model");
  assert.equal(isSupportedAssistantV2Model(selectedAssistantV2Model()), false);
  delete process.env.KARMA_V2_PLANNER_MODEL;
  process.env.SARVAM_MODEL = "another-unreviewed-model";
  assert.equal(selectedAssistantV2Model(), "another-unreviewed-model");
  assert.equal(isSupportedAssistantV2Model(selectedAssistantV2Model()), false);
});
