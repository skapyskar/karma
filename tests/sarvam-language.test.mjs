import test from "node:test";
import assert from "node:assert/strict";
import { BULBUL_LANGUAGES, SAARAS_LANGUAGES, SARVAM_CHAT_LANGUAGES, SARVAM_TRANSLATE_LANGUAGES, parseSarvamInput, requestSarvamLanguage, translateSarvamTranscript } from "../src/lib/assistant/sarvamLanguage.ts";
const signal = new AbortController().signal;
test("Sarvam LID and Mayura translation use fixed endpoints, not a supplied URL", async () => {
  let calls = 0;
  const transport = async (url, init) => {
    calls++;
    assert.equal(init.headers["api-subscription-key"], "synthetic");
    assert.equal(init.redirect, "error");
    if (calls === 1) { assert.equal(url, "https://api.sarvam.ai/text-lid"); assert.deepEqual(JSON.parse(init.body), { input: "Hello" }); return Response.json({ language_code: "en-IN", script_code: "Latn" }); }
    assert.equal(url, "https://api.sarvam.ai/translate");
    assert.equal(JSON.parse(init.body).model, "mayura:v1");
    assert.equal(JSON.parse(init.body).source_language_code, "auto");
    return Response.json({ translated_text: "नमस्ते" });
  };
  assert.deepEqual(await requestSarvamLanguage({ op: "lid", text: "Hello" }, "synthetic", signal, transport), { language: "en-IN", script: "Latn" });
  assert.deepEqual(await requestSarvamLanguage({ op: "translate", text: "Hello", target: "hi-IN" }, "synthetic", signal, transport), { text: "नमस्ते" });
});
test("Saaras multipart and Bulbul compressed speech output", async () => {
  const audio = Buffer.concat([Buffer.from("1a45dfa3", "hex"), Buffer.alloc(40)]).toString("base64");
  const input = parseSarvamInput({ op: "stt", audio, mime: "audio/webm", english: true });
  assert.ok(input);
  assert.deepEqual(await requestSarvamLanguage(input, "synthetic", signal, async (url, init) => {
    assert.equal(url, "https://api.sarvam.ai/speech-to-text");
    assert.equal(init.body.get("model"), "saaras:v4");
    assert.equal(init.body.get("mode"), "translate");
    assert.equal(init.body.get("file").type, "audio/webm");
    return Response.json({ transcript: "Hello", language_code: "hi-IN" });
  }), { text: "Hello", language: "hi-IN" });
  const oggAudio = Buffer.concat([Buffer.from("4f676753", "hex"), Buffer.alloc(40)]).toString("base64");
  const nativePrimary = parseSarvamInput({ op: "stt", audio: oggAudio, mime: "audio/ogg", english: false });
  assert.ok(nativePrimary);
  await requestSarvamLanguage(nativePrimary, "synthetic", signal, async (_url, init) => {
    assert.equal(init.body.get("mode"), "transcribe");
    return Response.json({ transcript: "नमस्ते", language_code: "hi-IN" });
  });
  assert.deepEqual(await requestSarvamLanguage({ op: "tts", text: "Hello", language: "en-IN" }, "synthetic", signal, async (url, init) => {
    assert.equal(url, "https://api.sarvam.ai/text-to-speech");
    const body = JSON.parse(init.body);
    assert.equal(body.model, "bulbul:v4-flash"); assert.equal(body.output_audio_codec, "mp3");
    return Response.json({ audios: ["AAAA"] });
  }), { audio: "AAAA", language: "en-IN" });
});
test("Saaras preserves each documented language code while Bulbul exposes its own 11-language set", async () => {
  assert.equal(SAARAS_LANGUAGES.length, 23);
  assert.deepEqual(SARVAM_TRANSLATE_LANGUAGES, SAARAS_LANGUAGES);
  assert.equal(SARVAM_CHAT_LANGUAGES.length, 11);
  assert.equal(BULBUL_LANGUAGES.length, 11);
  for (const language of BULBUL_LANGUAGES) {
    const result = await requestSarvamLanguage({ op: "tts", text: `native reply ${language}`, language }, "synthetic", signal,
      async (_url, init) => {
        const body = JSON.parse(init.body);
        assert.equal(body.language_code, language);
        assert.equal(body.model, "bulbul:v4-flash");
        return Response.json({ audios: ["AAAA"] });
      });
    assert.deepEqual(result, { audio: "AAAA", language });
  }
  const audio = Buffer.concat([Buffer.from("1a45dfa3", "hex"), Buffer.alloc(40)]).toString("base64");
  const input = parseSarvamInput({ op: "stt", audio, mime: "audio/webm", english: false });
  assert.ok(input);
  for (const language of SAARAS_LANGUAGES) {
    const result = await requestSarvamLanguage(input, "synthetic", signal, async () => Response.json({
      transcript: `native transcript ${language}`, language_code: language,
    }));
    assert.equal(result.language, language);
    assert.match(result.text, new RegExp(language));
    const translated = await requestSarvamLanguage({ op: "translate", text: "native transcript", source: language, target: "en-IN" },
      "synthetic", signal, async (url, init) => {
        assert.equal(url, "https://api.sarvam.ai/translate");
        const body = JSON.parse(init.body);
        assert.equal(body.model, "sarvam-translate:v1");
        assert.equal(body.source_language_code, language);
        assert.equal(body.target_language_code, "en-IN");
        return Response.json({ translated_text: "interpretation aid" });
      });
    assert.deepEqual(translated, { text: "interpretation aid" });
  }
  assert.equal(parseSarvamInput({ op: "tts", text: "hello", language: "as-IN" }), null,
    "Assamese STT support does not advertise Bulbul TTS support");
  assert.equal(parseSarvamInput({ op: "translate", text: "hello", target: "as-IN" }), null,
    "Sarvam Translate requires an explicit source language outside the Mayura set");
  assert.deepEqual(parseSarvamInput({ op: "translate", text: "hello", source: "as-IN", target: "en-IN" }),
    { op: "translate", text: "hello", source: "as-IN", target: "en-IN" });
  const translated = await requestSarvamLanguage({ op: "translate", text: "original", source: "as-IN", target: "en-IN" }, "synthetic", signal,
    async (url, init) => {
      assert.equal(url, "https://api.sarvam.ai/translate");
      assert.deepEqual(JSON.parse(init.body), { input: "original", source_language_code: "as-IN", target_language_code: "en-IN", model: "sarvam-translate:v1" });
      return Response.json({ translated_text: "interpretation aid" });
    });
  assert.deepEqual(translated, { text: "interpretation aid" });
});
test("automatic Bulbul language selection keeps Hindi and Hinglish in Hindi", async () => {
  const input = parseSarvamInput({ op: "tts", text: "Kal meeting hai, see you there", language: "auto" });
  assert.ok(input);
  let calls = 0;
  const result = await requestSarvamLanguage(input, "synthetic", signal, async (url, init) => {
    calls++;
    if (calls === 1) {
      assert.equal(url, "https://api.sarvam.ai/text-lid");
      return Response.json({ language_code: "en-IN", script_code: "Latn" });
    }
    assert.equal(url, "https://api.sarvam.ai/text-to-speech");
    const body = JSON.parse(init.body);
    assert.equal(body.language_code, "hi-IN");
    assert.equal(body.speaker, "simran_enhi_customer");
    return Response.json({ audios: ["AAAA"] });
  });
  assert.deepEqual(result, { audio: "AAAA", language: "hi-IN" });
  assert.equal(calls, 2);
});
test("invalid input, audio header and oversized text cannot reach upstream", async () => {
  assert.equal(parseSarvamInput({ op: "lid", text: "a".repeat(1001) }), null);
  assert.equal(parseSarvamInput({ op: "translate", text: "a", target: "invalid" }), null);
  assert.equal(parseSarvamInput({ op: "tts", text: "a".repeat(601), language: "en-IN" }), null);
  assert.equal(parseSarvamInput({ op: "tts", text: "hello", language: "auto" })?.language, "auto");
  await assert.rejects(requestSarvamLanguage({ op: "stt", audio: Buffer.alloc(40).toString("base64"), mime: "audio/webm", english: false }, "synthetic", signal, async () => { assert.fail("unexpected request"); }), /invalid-audio/);
});
test("provider rejection is not retried and no unvalidated text is returned", async () => {
  let calls = 0;
  await assert.rejects(requestSarvamLanguage({op: "lid", text: "Hello"}, "synthetic", signal, async () => { calls++; return new Response(null, { status: 429 }); }), /upstream-429/);
  assert.equal(calls, 1);
  await assert.rejects(requestSarvamLanguage({op: "lid", text: "Hello"}, "synthetic", signal, async () => Response.json({ language_code: "garbage" })), /invalid-response/);
});

test("Bulbul retains detected Marathi despite the shared Devanagari script", async () => {
  let calls = 0;
  const result = await requestSarvamLanguage({ op: "tts", text: "तुम्ही कसे आहात?", language: "auto" }, "synthetic", signal, async (url, init) => {
    if (++calls === 1) return Response.json({ language_code: "mr-IN", script_code: "Deva" });
    assert.equal(JSON.parse(init.body).language_code, "mr-IN");
    return Response.json({ audios: ["AAAA"] });
  });
  assert.equal(result.language, "mr-IN");
});

test("Sarvam Translate chunks long speech transcripts without losing source characters", async () => {
  const original = `${"অসমীয়া বাক্য। ".repeat(270)}`;
  const inputs = [];
  const translated = await translateSarvamTranscript(original, "as-IN", "synthetic", signal, async (_url, init) => {
    const body = JSON.parse(init.body);
    assert.equal(body.model, "sarvam-translate:v1");
    assert.equal(body.source_language_code, "as-IN");
    assert.ok(Array.from(body.input).length <= 1800);
    inputs.push(body.input);
    return Response.json({ translated_text: "piece" });
  });
  assert.ok(inputs.length > 1);
  assert.equal(inputs.join(""), original);
  assert.equal(translated.split("\n").length, inputs.length);
});
