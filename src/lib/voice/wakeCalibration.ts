/** Small, on-device calibration sample; never a speaker authentication decision. */
export const CALIBRATION_SENSITIVITIES = ["conservative", "balanced", "high"] as const;
export type CalibrationSensitivity = typeof CALIBRATION_SENSITIVITIES[number];
export type CalibrationTrial = { sensitivity: CalibrationSensitivity; kind: "spoken" | "background"; detected: boolean };
export type NamedCalibrationTrial = CalibrationTrial & { phrase: string; detectionMs?: number };
export function trialsForPhrase<T extends NamedCalibrationTrial>(trials: readonly T[], phrase: string): T[] {
  return trials.filter(t => t.phrase === phrase);
}
export function medianDetectionMs(trials: readonly NamedCalibrationTrial[]): number | null {
  const times = trials.filter(t => t.kind === "spoken" && t.detected && typeof t.detectionMs === "number" && Number.isFinite(t.detectionMs) && t.detectionMs >= 0)
    .map(t => t.detectionMs!).sort((a,b) => a-b);
  if (!times.length) return null;
  const i = Math.floor(times.length / 2);
  return times.length % 2 ? times[i] : (times[i-1] + times[i]) / 2;
}
export function captureHint(audio: { audioMs: number; peakDbfs: number; clippedPercent: number }): string {
  if (audio.audioMs <= 0) return "No audio samples received.";
  if (audio.clippedPercent >= 1) return "Possible clipping — try speaking farther from the microphone.";
  if (audio.peakDbfs < -45) return "Very low audio level — check microphone access, routing and distance.";
  return "Audio samples received; level alone cannot confirm speech clarity.";
}
export const MIN_SPOKEN = 5;
export const MIN_BACKGROUND = 3;
export function calibrationSummary(trials: readonly CalibrationTrial[], sensitivity: CalibrationSensitivity) {
  const spoken = trials.filter(t => t.sensitivity === sensitivity && t.kind === "spoken");
  const background = trials.filter(t => t.sensitivity === sensitivity && t.kind === "background");
  return { spoken: spoken.length, hits: spoken.filter(t => t.detected).length,
    background: background.length, falseTriggers: background.filter(t => t.detected).length };
}
export function recommendSensitivity(trials: readonly CalibrationTrial[], minSpoken = MIN_SPOKEN): CalibrationSensitivity | null {
  const qualified = CALIBRATION_SENSITIVITIES.map(sensitivity => ({ sensitivity, ...calibrationSummary(trials, sensitivity) }))
    .filter(s => s.spoken >= Math.max(MIN_SPOKEN, minSpoken) && s.background >= MIN_BACKGROUND && s.falseTriggers === 0 && s.hits / s.spoken >= 0.8);
  // Compare observed recall, then prefer the less sensitive profile on a tie.
  qualified.sort((a, b) => b.hits / b.spoken - a.hits / a.spoken);
  return qualified[0]?.sensitivity ?? null;
}
