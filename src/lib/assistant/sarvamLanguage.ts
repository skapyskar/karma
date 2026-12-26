/** Bounded, server-side Sarvam adapters. Never accept an arbitrary provider URL. */
export const LANGUAGES = ["en-IN", "hi-IN", "bn-IN", "gu-IN", "kn-IN", "ml-IN", "mr-IN", "od-IN", "pa-IN", "ta-IN", "te-IN"] as const;
export const MAX_AUDIO = 192_000;
export const MAX_TTS_BASE64 = 500_000;
export function isLanguage(value: unknown): value is typeof LANGUAGES[number] {
  return typeof value === "string" && (LANGUAGES as readonly string[]).includes(value);
}
export function validText(value: unknown, max: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= max;
}
export type SarvamInput = { op: "lid"; text: string } | { op: "translate"; text: string; target: string } | { op: "tts"; text: string; language: string } | { op: "stt"; audio: string; mime: string; english: boolean };
export function parseSarvamInput(body: Record<string, unknown>): SarvamInput | null {
  if (body.op === "lid" && validText(body.text, 1000)) return { op: "lid", text: body.text };
  if (body.op === "translate" && validText(body.text, 1000) && isLanguage(body.target)) return { op: "translate", text: body.text, target: body.target };
  if (body.op === "tts" && validText(body.text, 600) && (body.language === "auto" || isLanguage(body.language))) return { op: "tts", text: body.text, language: body.language };
  if (body.op === "stt" && typeof body.audio === "string" && body.audio.length <= Math.ceil(MAX_AUDIO / 3) * 4 && body.audio.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(body.audio) && (body.mime === "audio/webm" || body.mime === "audio/ogg") && typeof body.english === "boolean") return { op: "stt", audio: body.audio, mime: body.mime, english: body.english };
  return null;
}
export async function requestSarvamLanguage(input: SarvamInput, key: string, signal: AbortSignal, transport: typeof fetch = fetch) {
  let endpoint: string;
  let payload: BodyInit;
  let ttsLanguage: string | undefined;
  const headers: Record<string, string> = { "api-subscription-key": key };
  if (input.op === "stt") {
    const data = Buffer.from(input.audio, "base64");
    const magic = input.mime === "audio/webm" ? "1a45dfa3" : "4f676753";
    if (data.length < 32 || data.length > MAX_AUDIO || data.subarray(0, 4).toString("hex") !== magic) throw new Error("invalid-audio");
    const form = new FormData();
    form.set("file", new Blob([new Uint8Array(data)], { type: input.mime }), input.mime === "audio/webm" ? "voice.webm" : "voice.ogg");
    form.set("model", "saaras:v4");
    form.set("mode", input.english ? "translate" : "transcribe");
    endpoint = "/speech-to-text";
    payload = form;
  } else {
    headers["Content-Type"] = "application/json";
    if (input.op === "lid") {
      endpoint = "/text-lid";
      payload = JSON.stringify({ input: input.text });
    } else if (input.op === "translate") {
      endpoint = "/translate";
      payload = JSON.stringify({ input: input.text, source_language_code: "auto", target_language_code: input.target, model: "mayura:v1", mode: "formal" });
    } else {
      let language = input.language;
      if (language === "auto") {
        const detected = await requestSarvamLanguage({ op: "lid", text: input.text }, key, signal, transport);
        language = detected.language;
        // Mixed Hinglish commonly contains Devanagari and Latin words. Sarvam's
        // Hindi voice handles that naturally; don't translate or force English.
        const text = input.text.toLowerCase();
        const hinglishWordCount = (text.match(/\b(?:hai|hain|nahi|nahin|kya|kaise|mujhe|mera|meri|tum|aap|hum|chahiye|bahut|accha|achha|raha|rahi|hoon)\b/gu) ?? []).length;
        if (language === "en-IN" && (/[\u0900-\u097f]/u.test(text) || hinglishWordCount >= 1)) language = "hi-IN";
      }
      ttsLanguage = language;
      endpoint = "/text-to-speech";
      payload = JSON.stringify({ text: input.text, language_code: language, model: "bulbul:v4-flash", speaker: language === "hi-IN" ? "simran_enhi_customer" : "simran_en_customer", output_audio_codec: "mp3", speech_sample_rate: 16000 });
    }
  }
  const response = await transport(`https://api.sarvam.ai${endpoint}`, { method: "POST", headers, body: payload, signal, cache: "no-store", redirect: "error" });
  if (!response.ok) throw new Error(`upstream-${response.status}`);
  const reader = response.body?.getReader();
  if (!reader) throw new Error("empty-response");
  const maxBytes = input.op === "tts" ? MAX_TTS_BASE64 + 4096 : 32_768;
  let size = 0, raw = "";
  const decoder = new TextDecoder();
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > maxBytes) { await reader.cancel(); throw new Error("response-too-large"); }
      raw += decoder.decode(part.value, { stream: true });
    }
    raw += decoder.decode();
  } finally { reader.releaseLock(); }
  const result = JSON.parse(raw);
  if (input.op === "lid" && isLanguage(result?.language_code)) return { language: result.language_code, script: typeof result.script_code === "string" && /^[A-Za-z]{4}$/.test(result.script_code) ? result.script_code : null };
  if (input.op === "translate" && validText(result?.translated_text, 4000)) return { text: result.translated_text };
  if (input.op === "stt" && validText(result?.transcript, 4000)) return { text: result.transcript, language: isLanguage(result.language_code) ? result.language_code : null };
  if (input.op === "tts" && Array.isArray(result?.audios) && result.audios.length === 1 && typeof result.audios[0] === "string" && result.audios[0].length <= MAX_TTS_BASE64 && result.audios[0].length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(result.audios[0])) return { audio: result.audios[0], language: ttsLanguage };
  throw new Error("invalid-response");
}
