import test from "node:test";
import assert from "node:assert/strict";
import { trialsForPhrase, medianDetectionMs, captureHint, recommendSensitivity } from "../src/lib/voice/wakeCalibration.ts";
const trial = (phrase, detected, detectionMs) => ({ phrase, sensitivity: "balanced", kind: "spoken", detected, detectionMs });
test("wake-name comparison never combines trial counts across names", () => {
  const trials = [trial("zuno", true, 1000), trial("nova", false)];
  assert.deepEqual(trialsForPhrase(trials, "zuno"), [trials[0]]);
});
test("median ignores misses, background and invalid timing", () => {
  assert.equal(medianDetectionMs([trial("zuno", true, 500), trial("zuno", true, 900), trial("zuno", false, 100), trial("zuno", true, NaN), {...trial("zuno", true, 200),kind:"background"}]),700);
  assert.equal(medianDetectionMs([]),null);
});
test("larger spoken targets require more evidence", () => {
  const good = [...Array.from({length:5},()=>trial("zuno",true,1000)), ...Array.from({length:3},()=>({...trial("zuno",false),kind:"background"}))];
  assert.equal(recommendSensitivity(good,5),"balanced");
  assert.equal(recommendSensitivity(good,10),null);
});
test("audio hints distinguish missing samples, low level and clipping", () => {
  assert.match(captureHint({audioMs:0,peakDbfs:-90,clippedPercent:0}),/No audio/);
  assert.match(captureHint({audioMs:100,peakDbfs:-60,clippedPercent:0}),/low audio/);
  assert.match(captureHint({audioMs:100,peakDbfs:0,clippedPercent:2}),/clipping/);
  assert.match(captureHint({audioMs:100,peakDbfs:-5,clippedPercent:0}),/cannot confirm/);
});
