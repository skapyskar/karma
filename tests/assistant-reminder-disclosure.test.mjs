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

const { isReminderRequest, parseLocalCommand, parseReminderCancellation } = await import("../src/lib/assistant/localCommands.ts");

test("a reminder request is not silently converted into a task", () => {
  assert.equal(parseLocalCommand("remind me to submit the assignment at 5 pm"), null);
  assert.equal(parseLocalCommand("I need to remember to call home tomorrow"), null);
  assert.equal(isReminderRequest("Skar, please remind me when class ends"), true);
  assert.equal(isReminderRequest("Set a reminder for tomorrow"), true);
  assert.equal(isReminderRequest("Explain how reminders work"), false);
});

test("reminder cancellation requires its domain noun and preserves missing titles for clarification", () => {
  assert.deepEqual(parseReminderCancellation("cancel my reminder for Dentist"), { title: "Dentist" });
  assert.deepEqual(parseReminderCancellation("remove reminder called Take medicine"), { title: "Take medicine" });
  assert.deepEqual(parseReminderCancellation("reminder Dentist ko cancel kar do"), { title: "Dentist" });
  assert.deepEqual(parseReminderCancellation("Read DSA reminder ko cancel kar do"), { title: "Read DSA" });
  assert.deepEqual(parseReminderCancellation("Dentist reminder को रद्द कर दो"), { title: "Dentist" });
  assert.deepEqual(parseReminderCancellation("cancel reminder"), { title: null });
  assert.equal(parseReminderCancellation("delete my task Dentist"), null);
  assert.equal(parseReminderCancellation("cancel task reminder workflow"), null);
  assert.equal(parseReminderCancellation("अगर Dentist reminder को रद्द कर दो"), null);
  assert.equal(parseReminderCancellation("Dentist reminder ko cancel kar do aur DSA reminder ko cancel kar do"), null);
});
