import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const library = JSON.parse(readFileSync(new URL("../src/lib/audio-library.json", import.meta.url), "utf8"));

test("the default playlist uses the credited local recordings", () => {
  assert.deepEqual(library.tracks.map(track => track.src), Object.values(library.ambience).map(sound => sound.src));
});

test("all four ambiences use bundled recordings with source credits", () => {
  assert.deepEqual(Object.keys(library.ambience).sort(), ["fire", "ocean", "rain", "wind"]);
  for (const sound of Object.values(library.ambience)) {
    assert.ok(sound.src.startsWith("/audio/ambience/"));
    assert.ok(sound.source.startsWith("https://"));
    assert.ok(sound.license);
    assert.ok(readFileSync(new URL(`../public${sound.src}`, import.meta.url)).length > 1000);
  }
});
