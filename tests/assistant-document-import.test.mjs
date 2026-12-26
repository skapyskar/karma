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

const { inspectTimetableDocument, extractTimetableDocument } = await import("../src/lib/assistant/documentExtractor.ts");

test("document inspection identifies PDF, PNG, JPEG and WebP from bytes rather than trusting names", async () => {
  assert.equal(await inspectTimetableDocument(new File(["%PDF-1.7"], "calendar.bin")), "pdf");
  assert.equal(await inspectTimetableDocument(new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], "calendar.png")), "image");
  assert.equal(await inspectTimetableDocument(new File([new Uint8Array([255, 216, 255, 0])], "calendar.jpg")), "image");
  assert.equal(await inspectTimetableDocument(new File(["RIFF0000WEBP"], "calendar.webp")), "image");
});

test("document inspection rejects empty, oversized, unsupported and disguised inputs", async () => {
  await assert.rejects(inspectTimetableDocument(new File([], "empty.pdf")), /non-empty/i);
  await assert.rejects(inspectTimetableDocument(new File(["<svg></svg>"], "fake.png", { type: "image/png" })), /not a supported/i);
  await assert.rejects(inspectTimetableDocument(new File([new Uint8Array(15 * 1024 * 1024 + 1)], "large.pdf")), /15 MB/i);
});

test("website clearly refuses screenshot OCR instead of uploading the image", async () => {
  const screenshot = new File([new Uint8Array([255, 216, 255, 0])], "timetable.jpg", { type: "image/jpeg" });
  await assert.rejects(extractTimetableDocument(screenshot), /OCR runs privately on-device/i);
});
