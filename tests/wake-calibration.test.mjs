import test from "node:test";
import assert from "node:assert/strict";
import { calibrationSummary, recommendSensitivity } from "../src/lib/voice/wakeCalibration.ts";
function trials(sensitivity, hits, spoken = 5, falseTriggers = 0, background = 3) {
  return [...Array.from({ length: spoken }, (_, i) => ({ sensitivity, kind: "spoken", detected: i < hits })),
    ...Array.from({ length: background }, (_, i) => ({ sensitivity, kind: "background", detected: i < falseTriggers }))];
}
test("calibration keeps spoken and background outcomes separate", () => {
  assert.deepEqual(calibrationSummary(trials("balanced", 4, 5, 1), "balanced"), { spoken: 5, hits: 4, background: 3, falseTriggers: 1 });
});
test("calibration refuses small samples and profiles with false wakes", () => {
  assert.equal(recommendSensitivity(trials("balanced", 4, 4)), null);
  assert.equal(recommendSensitivity(trials("balanced", 5, 5, 0, 2)), null);
  assert.equal(recommendSensitivity(trials("balanced", 5, 5, 1)), null);
  assert.equal(recommendSensitivity(trials("balanced", 3)), null);
});
test("calibration chooses best observed recall and less sensitive ties", () => {
  assert.equal(recommendSensitivity([...trials("conservative", 4), ...trials("balanced", 5), ...trials("high", 5)]), "balanced");
  assert.equal(recommendSensitivity([...trials("conservative", 5), ...trials("balanced", 5)]), "conservative");
  assert.equal(recommendSensitivity([...trials("balanced", 5, 5, 1), ...trials("high", 4)]), "high");
});
