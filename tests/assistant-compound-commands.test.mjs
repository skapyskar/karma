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

const { parseFocusAudioCommand } = await import("../src/lib/assistant/compoundCommands.ts");

test("bounded compound focus and recognized audio phrasing parses both actions", () => {
  assert.deepEqual(parseFocusAudioCommand("start 25-minute focus on DBMS and pause the music"), {
    focus: { kind: "start", minutes: 25, taskQuery: "dbms" },
    audio: { kind: "music", action: "pause" },
  });
  assert.deepEqual(parseFocusAudioCommand("start focus for 40 minutes on Data Structures, and then stop music"), {
    focus: { kind: "start", minutes: 40, taskQuery: "data structures" },
    audio: { kind: "music", action: "pause" },
  });
});

test("unsupported or unclear compound clauses fail closed", () => {
  assert.deepEqual(parseFocusAudioCommand("start focus and pause the music"), {
    focus: { kind: "start", minutes: 25 }, audio: { kind: "music", action: "pause" },
  });
  assert.deepEqual(parseFocusAudioCommand("start focus for 50 minutes and play music"), {
    focus: { kind: "start", minutes: 50 }, audio: { kind: "music", action: "play" },
  });
  assert.deepEqual(parseFocusAudioCommand("start focus and turn on rain"), {
    focus: { kind: "start", minutes: 25 }, audio: { kind: "ambience", key: "rain", enabled: true },
  });
  assert.deepEqual(parseFocusAudioCommand("start focus and play Rain Background"), {
    focus: { kind: "start", minutes: 25 }, audio: { kind: "music", action: "select", trackIndex: 0, trackName: "Rain Background" },
  });
  assert.equal(parseFocusAudioCommand("start focus on DBMS and pause ambience"), null);
  assert.equal(parseFocusAudioCommand("start focus on DBMS and pause music and set volume to 20"), null);
});
