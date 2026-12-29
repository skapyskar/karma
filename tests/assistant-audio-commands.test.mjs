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

const { parseAudioCommand, dispatchAudioCommandVerified } = await import("../src/lib/assistant/audioCommands.ts");

test("offline audio controls recognize explicit music playback and navigation", () => {
  assert.deepEqual(parseAudioCommand("Skar, play music"), { kind: "music", action: "play" });
  assert.deepEqual(parseAudioCommand("pause the music"), { kind: "music", action: "pause" });
  assert.deepEqual(parseAudioCommand("skip song"), { kind: "music", action: "next" });
  assert.deepEqual(parseAudioCommand("previous track"), { kind: "music", action: "previous" });
  assert.deepEqual(parseAudioCommand("what's the playback status"), { kind: "music", action: "status" });
  assert.deepEqual(parseAudioCommand("set music volume to 42 percent"), { kind: "music", action: "volume", value: 42 });
  assert.deepEqual(parseAudioCommand("volume up"), { kind: "music", action: "volumeAdjust", value: 10 });
  assert.deepEqual(parseAudioCommand("decrease music volume by 5 percent"), { kind: "music", action: "volumeAdjust", value: -5 });
  assert.deepEqual(parseAudioCommand("seek to 30 seconds"), { kind: "music", action: "seek", value: 30 });
  assert.deepEqual(parseAudioCommand("rewind 15 seconds"), { kind: "music", action: "seekAdjust", value: -15 });
  assert.deepEqual(parseAudioCommand("skip forward 20 seconds"), { kind: "music", action: "seekAdjust", value: 20 });
  assert.equal(parseAudioCommand("set music volume to 101"), null);
});

test("shared audio dispatch verifies actual handler snapshots and rejects unsupported handlers", async () => {
  const original = globalThis.window;
  try {
    globalThis.window = { dispatchEvent(event) {
      event.detail.handled = true;
      event.detail.execute = async () => "Paused the music.";
      event.detail.snapshot = async () => ({ playing: false, asset: "/track.mp3", volume: 65 });
      return true;
    } };
    const paused = await dispatchAudioCommandVerified({ kind: "music", action: "pause" });
    assert.equal(paused.success, true);
    assert.equal(paused.state.playing, false);
    const status = await dispatchAudioCommandVerified({ kind: "music", action: "status" });
    assert.equal(status.success, true);
    globalThis.window = { dispatchEvent(event) {
      event.detail.handled = true;
      event.detail.execute = async () => "Still playing.";
      event.detail.snapshot = async () => ({ playing: true, asset: "/track.mp3", volume: 65 });
      return true;
    } };
    assert.equal((await dispatchAudioCommandVerified({ kind: "music", action: "pause" })).success, false);
    globalThis.window = { dispatchEvent() { return true; } };
    assert.equal((await dispatchAudioCommandVerified({ kind: "music", action: "pause" })).success, false);
  } finally {
    if (original === undefined) delete globalThis.window; else globalThis.window = original;
  }
});

test("shuffle and repeat commands have explicit, predictable modes", () => {
  assert.deepEqual(parseAudioCommand("shuffle music"), { kind: "music", action: "shuffle", enabled: true });
  assert.deepEqual(parseAudioCommand("turn shuffle off"), { kind: "music", action: "shuffle", enabled: false });
  assert.deepEqual(parseAudioCommand("repeat track"), { kind: "music", action: "repeat", mode: "one" });
  assert.deepEqual(parseAudioCommand("loop music"), { kind: "music", action: "repeat", mode: "all" });
  assert.deepEqual(parseAudioCommand("repeat off"), { kind: "music", action: "repeat", mode: "off" });
});

test("a named library track resolves to a deterministic index", () => {
  assert.deepEqual(parseAudioCommand("play Rain Background"), { kind: "music", action: "select", trackIndex: 0, trackName: "Rain Background" });
});

test("playlist search returns canonical names and exact selection does not use fuzzy mutation", async () => {
  assert.deepEqual(parseAudioCommand("search songs for beach"), { kind: "music", action: "search", query: "beach" });
  const search = await dispatchAudioCommandVerified({ kind: "music", action: "search", query: "beach" });
  assert.equal(search.success, true);
  assert.ok(search.state.matches.some(track => track.name === "Beach Waves"));
  assert.equal(parseAudioCommand("play a random song"), null);
  assert.equal(parseAudioCommand("play missing track"), null);
});

test("ambience commands address one independent channel and are idempotent intents", () => {
  assert.deepEqual(parseAudioCommand("play rain sounds"), { kind: "ambience", key: "rain", enabled: true });
  assert.deepEqual(parseAudioCommand("turn off the fireplace"), { kind: "ambience", key: "fire", enabled: false });
  assert.deepEqual(parseAudioCommand("start ocean ambience"), { kind: "ambience", key: "ocean", enabled: true });
  assert.deepEqual(parseAudioCommand("switch on snow wind"), { kind: "ambience", key: "wind", enabled: true });
});

test("ambience volume commands support individual sounds and the master level in English, Hindi, and Hinglish", () => {
  assert.deepEqual(parseAudioCommand("Set rain ambience volume to 30 percent"),
    { kind: "ambience", action: "volume", key: "rain", value: 30 });
  assert.deepEqual(parseAudioCommand("rain ka volume 35 kar do"),
    { kind: "ambience", action: "volume", key: "rain", value: 35 });
  assert.deepEqual(parseAudioCommand("बारिश की आवाज़ 40 प्रतिशत कर दो"),
    { kind: "ambience", action: "volume", key: "rain", value: 40 });
  assert.deepEqual(parseAudioCommand("Set ambience master volume to 72"),
    { kind: "ambience", action: "volume", key: "master", value: 72 });
  for (const phrase of ["set rain volume to 101", "set rain volume to 30 and wind volume to 20", "rain volume 30"]) {
    assert.equal(parseAudioCommand(phrase), null, phrase);
  }
});

test("audio fast path rejects chained, negated, and unsupported commands", () => {
  for (const phrase of ["don't play music", "play music and turn on rain", "turn on rain then pause music", "play a random song"]) {
    assert.equal(parseAudioCommand(phrase), null, phrase);
  }
});
