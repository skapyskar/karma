import test from "node:test";
import assert from "node:assert/strict";
import { assistantInlineParts } from "../src/lib/assistant/inlineFormatting.ts";

test("assistant reply displays paired bold and inline code while preserving newlines", () => {
  assert.deepEqual(assistantInlineParts("**open** tasks\nUse `Today`."), [
    { kind: "bold", text: "open" }, { kind: "text", text: " tasks\nUse " },
    { kind: "code", text: "Today" }, { kind: "text", text: "." },
  ]);
});
test("assistant formatting keeps raw HTML, links, incomplete markers and literal code as text", () => {
  assert.deepEqual(assistantInlineParts("<img src=x> [link](javascript:x) **unfinished"), [
    { kind: "text", text: "<img src=x> [link](javascript:x) **unfinished" },
  ]);
  assert.deepEqual(assistantInlineParts("`**literal**`"), [{ kind: "code", text: "**literal**" }]);
});
