import test from "node:test";
import assert from "node:assert/strict";
import { validGoogleServerClientId, verifiedNativeGoogleIdentity } from "../src/lib/nativeGooglePolicy.ts";
const androidGoogleClientId = process.env.KARMA_GOOGLE_ANDROID_CLIENT_ID = "123456-native.apps.googleusercontent.com";
const web = process.env.GOOGLE_CLIENT_ID = "123456-testweb.apps.googleusercontent.com";
const now = 1_700_000_000_000;
const payload = { aud: web, iss: "https://accounts.google.com", azp: androidGoogleClientId, sub: "google-stable-id", exp: now / 1000 + 300, nonce: "A".repeat(43), email: "PERSON@example.com", email_verified: true, name: "Person" };
test("native Google uses the existing Web client in the registered project, not Android client as audience", () => {
  assert.equal(validGoogleServerClientId(web), true);
  for (const bad of [androidGoogleClientId, "123-test.apps.googleusercontent.com", "http://evil.example", undefined]) assert.equal(validGoogleServerClientId(bad), false);
});
test("verified claims retain stable provider identity and normalized verified email", () => {
  assert.deepEqual(verifiedNativeGoogleIdentity(payload, web, now), { sub: payload.sub, nonce: payload.nonce, email: "person@example.com", name: "Person" });
  assert.equal(verifiedNativeGoogleIdentity({ ...payload, email_verified: false }, web, now).email, null);
});
test("wrong audience, issuer, presenter, missing subject, expired token or missing nonce fail closed", () => {
  for (const patch of [{ aud: androidGoogleClientId }, { iss: "evil" }, { azp: "other" }, { sub: "" }, { exp: now / 1000 }, { nonce: undefined }, { nonce: "short" }]) assert.equal(verifiedNativeGoogleIdentity({ ...payload, ...patch }, web, now), null);
});
