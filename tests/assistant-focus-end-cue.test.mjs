import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(".") && !specifier.endsWith(".ts") && context.parentURL) {
      const candidate = fileURLToPath(new URL(`${specifier}.ts`, context.parentURL));
      if (existsSync(candidate)) return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
});

const { focusEndCuePlan, scheduleFocusEndCue } = await import("../src/lib/assistant/focusEndCue.ts");

test("focus-end cue is scheduled only for an enabled future timer", () => {
  const now = Date.parse("2026-12-06T10:00:00Z");
  const end = now + 25 * 60_000;
  assert.deepEqual(focusEndCuePlan({ enabled: true, endsAt: end, now }), { action: "schedule", at: new Date(end) });
  assert.deepEqual(focusEndCuePlan({ enabled: false, endsAt: end, now }), { action: "cancel" });
  assert.deepEqual(focusEndCuePlan({ enabled: true, endsAt: null, now }), { action: "cancel" });
  assert.deepEqual(focusEndCuePlan({ enabled: true, endsAt: now, now }), { action: "cancel" });
  assert.deepEqual(focusEndCuePlan({ enabled: true, endsAt: Number.NaN, now }), { action: "cancel" });
});

test("routine break cue reports success only after permission and native scheduling succeed", async () => {
  const now = Date.parse("2026-12-06T10:00:00Z");
  const endsAt = now + 25 * 60_000;
  let scheduledAt;
  const scheduled = await scheduleFocusEndCue({ endsAt, now,
    permission: async () => true, schedule: async at => { scheduledAt = at; } });
  assert.deepEqual(scheduled, { ok: true, message: "Break cue scheduled for the end of Focus." });
  assert.deepEqual(scheduledAt, new Date(endsAt));

  let attempted = false;
  const denied = await scheduleFocusEndCue({ endsAt, now,
    permission: async () => false, schedule: async () => { attempted = true; } });
  assert.deepEqual(denied, { ok: false, message: "Notification permission is required for the break cue." });
  assert.equal(attempted, false);

  const failed = await scheduleFocusEndCue({ endsAt, now, permission: async () => true,
    schedule: async () => { throw new Error("plugin failure"); } });
  assert.deepEqual(failed, { ok: false, message: "Android could not schedule the break cue." });

  const noTimer = await scheduleFocusEndCue({ endsAt: null, now, permission: async () => true, schedule: async () => {} });
  assert.deepEqual(noTimer, { ok: false, message: "Start a Focus session before setting a break cue." });
});
