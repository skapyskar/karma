import assert from "node:assert/strict";
import test from "node:test";
import { validatePassword, PASSWORD_RULES } from "../src/lib/password.ts";

test("new credentials reject bcrypt truncation at the UTF-8 byte boundary", () => {
  assert.equal(validatePassword("Aa1!" + "x".repeat(68)), null);
  assert.match(validatePassword("Aa1!" + "x".repeat(69)), /72 UTF-8 bytes/i);
  assert.equal(validatePassword("Aa1!" + "é".repeat(34)), null);
  assert.match(validatePassword("Aa1!" + "é".repeat(35)), /72 UTF-8 bytes/i);
  const max = PASSWORD_RULES.find(rule => rule.key === "maxBytes");
  assert.equal(max.test("Aa1!" + "😀".repeat(18)), false);
});

test("ordinary valid passwords and existing strength requirements are preserved", () => {
  assert.equal(validatePassword("Aa1!secure"), null);
  assert.ok(validatePassword("short"));
  assert.ok(validatePassword("lowercase1!"));
});
