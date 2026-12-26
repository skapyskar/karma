export const MEANINGFUL_SPEECH_QUIET_MS = 2_000;
export const FILLER_RECOVERY_QUIET_MS = 5_000;
export const SILENCE_TIMEOUTS_MS = [1_000, 1_500, 2_000, 3_000] as const;
export const RECOGNITION_TIMEOUTS_MS = [15_000, 30_000, 45_000] as const;
export const MAX_REVIEWABLE_PARTIAL_TRANSCRIPT = 240;

/** Preserve an uncertain partial for user review; never treat it as a final command. */
export function reviewablePartialTranscript(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const transcript = value.trim().slice(0, MAX_REVIEWABLE_PARTIAL_TRANSCRIPT);
  return transcript || null;
}

export function normalizeSilenceTimeout(value: unknown): number {
  return typeof value === "number" && SILENCE_TIMEOUTS_MS.includes(value as typeof SILENCE_TIMEOUTS_MS[number]) ? value : MEANINGFUL_SPEECH_QUIET_MS;
}

export function normalizeRecognitionTimeout(value: unknown): number {
  return typeof value === "number" && RECOGNITION_TIMEOUTS_MS.includes(value as typeof RECOGNITION_TIMEOUTS_MS[number]) ? value : 30_000;
}

const FILLER_TOKEN = /^(?:a{2,}|u+h*|u+m+|e+r+|h+m+|m+|h+|ah+|eh+|oh+|[bcdfghjklmnpqrstvwxyz])$/i;
const REPEATED_NOISE = /^([a-z])\1{2,}$/i;

/** Filler-only/noise transcripts should extend listening, never become a command. */
export function isFillerOnlyTranscript(text: string): boolean {
  const words = text.match(/[\p{L}\p{N}]+/gu) ?? [];
  return words.length === 0 || words.every(word => FILLER_TOKEN.test(word) || REPEATED_NOISE.test(word));
}

/** Keep ordinary commands quick while giving hesitation/noise a recovery window. */
export function speechEndpointDelay(hasMeaningfulSpeech: boolean, meaningfulQuietMs = MEANINGFUL_SPEECH_QUIET_MS): number {
  return hasMeaningfulSpeech ? meaningfulQuietMs : Math.max(FILLER_RECOVERY_QUIET_MS, meaningfulQuietMs * 2);
}
