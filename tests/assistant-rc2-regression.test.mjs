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

const { parseLocalCommand, interpretLocalRequest } = await import("../src/lib/assistant/localCommands.ts");
const { parseFocusCommand, dispatchFocusCommand } = await import("../src/lib/assistant/focusCommands.ts");

test("RC2: explicit task creation extracts the actual title", () => {
  const cases = [
    ["Create a new task called DSA", "DSA", "today"],
    ["Add a new task named Revision", "Revision", "today"],
    ["Create a new task called Assignment for tomorrow",
      "Assignment", "tomorrow"],
    ["Create a task called New Horizons", "New Horizons", "today"],
    ["Create DSA", "DSA", "today"]
  ];

  for (const [input, title, list] of cases) {
    const expected = { kind: "create", title, list };
    assert.deepEqual(parseLocalCommand(input), expected);
    assert.deepEqual(
      interpretLocalRequest(input).actions, [expected]
    );
  }

  for (const input of [
    "Create a new task",
    "Create a new task called",
    "Create a new task named"
  ]) {
    assert.equal(parseLocalCommand(input), null);
  }
});

test("RC2: habits remain a distinct read-only intent", () => {
  for (const input of [
    "What are my habits?",
    "What are my habits",
    "Show my habits",
    "List my habits"
  ]) {
    assert.deepEqual(parseLocalCommand(input), {
      kind: "list", list: "habits"
    });
  }
});

test("RC2: polite and mistyped focus requests resolve locally", () => {
  for (const input of [
    "Can you please paise the focus timer",
    "Can you please pause the focus timer",
    "Please pause my focus timer",
    "Pause the focus timer please",
    "Pause the focus timer"
  ]) {
    assert.deepEqual(parseFocusCommand(input), { kind: "pause" });
  }

  for (const input of [
    "Do not pause the focus timer",
    "Pause my music",
    "Paise my tasks",
    "What is a focus timer?"
  ]) {
    assert.equal(parseFocusCommand(input), null);
  }
});

test("RC2: focus success wording requires confirmed device state", () => {
  const previous = globalThis.window;

  try {
    globalThis.window = new EventTarget();

    let returnedState = "running";

    window.addEventListener("karma:focus-control", event => {
      event.detail.handled = true;
      event.detail.state = {
        state: returnedState,
        remainingSeconds: 1200,
        durationSeconds: 1500,
        taskId: null,
        taskTitle: null
      };
    });

    const failed = dispatchFocusCommand({ kind: "pause" });

    assert.equal(failed.success, false);
    assert.match(failed.message, /did not confirm/);

    returnedState = "paused";

    const passed = dispatchFocusCommand({ kind: "pause" });

    assert.equal(passed.success, true);
    assert.equal(passed.message, "Paused the focus timer.");

    globalThis.window = new EventTarget();

    assert.equal(
      dispatchFocusCommand({ kind: "pause" }).success,
      false
    );
  } finally {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  }
});

test("RC2: bare or JSON-wrapped Focus claims require verification", async () => {
  const { isBareFocusSuccessClaim } = await import(
    "../src/lib/assistant/providerReply.ts"
  );

  for (const text of [
    "Paused the focus timer.",
    "Paused the 25-minute focus timer.",
    '{"content":"Paused the 25-minute focus timer."}',
    "Resumed your focus session.",
    "Stopped the focus timer.",
    "Started a 25-minute focus session."
  ]) {
    assert.equal(isBareFocusSuccessClaim(text), true, text);
  }

  for (const text of [
    "How do I pause a focus timer?",
    "Pause the focus timer",
    "The focus timer helps improve concentration.",
    "I cannot pause your timer.",
    '{"content":"Binary search divides the search range."}'
  ]) {
    assert.equal(isBareFocusSuccessClaim(text), false, text);
  }
});

test("RC2: completed recognition never sends a redundant stop", async () => {
  const { createNativeRecognitionGate } = await import(
    "../src/lib/voice/nativeRecognitionGate.ts"
  );

  const gate = createNativeRecognitionGate();
  const turn = gate.createTurn();
  let stops = 0;

  assert.equal(await turn.start(async () => "first"), "first");

  turn.cancel(async () => { stops++; });
  await Promise.resolve();

  assert.equal(stops, 0);

  const next = gate.createTurn();
  assert.equal(await next.start(async () => "second"), "second");
});

test("RC2: follow-up recognition waits for previous cancellation", async () => {
  const { createNativeRecognitionGate } = await import(
    "../src/lib/voice/nativeRecognitionGate.ts"
  );

  const gate = createNativeRecognitionGate();
  const first = gate.createTurn();

  let finishFirst;
  let releaseStop;
  let nextStarted = false;

  const firstResult = first.start(() => new Promise(resolve => {
    finishFirst = resolve;
  }));

  await Promise.resolve();

  first.cancel(() => new Promise(resolve => {
    releaseStop = resolve;
  }));

  const second = gate.createTurn();

  const secondResult = second.start(async () => {
    nextStarted = true;
    return "second";
  });

  await Promise.resolve();

  assert.equal(nextStarted, false);

  finishFirst(undefined);
  releaseStop();

  await firstResult;

  assert.equal(await secondResult, "second");
  assert.equal(nextStarted, true);
});

test("RC2: cancellation before recognition starts never opens the mic", async () => {
  const { createNativeRecognitionGate } = await import(
    "../src/lib/voice/nativeRecognitionGate.ts"
  );

  const turn = createNativeRecognitionGate().createTurn();
  let calls = 0;

  turn.cancel(async () => { calls++; });
  await turn.start(async () => { calls++; });

  assert.equal(calls, 0);
});
