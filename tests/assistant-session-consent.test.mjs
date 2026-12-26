import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { isSessionConsentVersion, matchesSessionConsentVersion } from "../src/lib/assistant/sessionConsent.ts";
test("consent version accepts only null or canonical v4 UUID", () => {
  assert.equal(isSessionConsentVersion(null),true);
  assert.equal(isSessionConsentVersion(randomUUID()),true);
  for (const invalid of [undefined, "", true, 1, {}, "00000000-0000-0000-0000-000000000000"]) assert.equal(isSessionConsentVersion(invalid),false);
});
test("old and missing consent versions cannot authorize a new epoch", () => {
  const first = randomUUID(), next = randomUUID();
  assert.equal(matchesSessionConsentVersion(first,first),true);
  assert.equal(matchesSessionConsentVersion(first,next),false);
  assert.equal(matchesSessionConsentVersion(null,next),false);
  assert.equal(matchesSessionConsentVersion(undefined,null),false);
  assert.equal(matchesSessionConsentVersion(null,null),true);
});
