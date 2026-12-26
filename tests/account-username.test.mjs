import assert from "node:assert/strict";
import test from "node:test";
import { generatedUsername, validateUsername } from "../src/lib/username.ts";

test("OAuth username generation fits the existing username policy and does not use email", () => {
  for (const name of [null, "", "李华", "42 Aayush Dwivedi", "Admin", "A really long profile name", "J. Doe", "___"]) {
    const username = generatedUsername(name, "123456abcd");
    assert.equal(validateUsername(username), null, username);
    assert.ok(username.endsWith("_123456abcd"));
    assert.ok(username.length <= 20);
  }
});
test("OAuth username suffix is validated and allows independent collision retries", () => {
  assert.notEqual(generatedUsername("Same Name", "123456abcd"), generatedUsername("Same Name", "123456abce"));
  assert.throws(() => generatedUsername("Alice", "bad"));
});
