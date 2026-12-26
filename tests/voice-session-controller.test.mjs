import test from "node:test";
import assert from "node:assert/strict";
import { VoiceSessionController } from "../src/lib/voice/voiceSession.ts";
import { shouldRearmWake, wakeFailureMessage } from "../src/lib/voice/wakeDiagnostics.ts";

test("wake rearm retries inactive enabled service but respects active owners and bounded failure", () => {
  assert.equal(shouldRearmWake("off", true), true);
  assert.equal(shouldRearmWake("handoff", true), true, "native policy still blocks a pending payload or mic handoff");
  for (const status of ["starting", "preparing", "listening", "reconnecting", "unavailable", "model_error"]) {
    assert.equal(shouldRearmWake(status, true), false, status);
  }
  assert.equal(shouldRearmWake("off", false), false);
});

test("wake failure guidance uses stable sanitized diagnostics and preserves explicit native errors", () => {
  assert.match(wakeFailureMessage("unavailable", "microphone_recovery_exhausted") ?? "", /stopped retrying/);
  assert.match(wakeFailureMessage("unavailable", "foreground_service_start_rejected") ?? "", /Android could not start/);
  assert.match(wakeFailureMessage("notifications_off") ?? "", /notifications/);
  assert.equal(wakeFailureMessage("listening"), null);
  assert.equal(wakeFailureMessage("unavailable", "unknown", "Native permission error"), "Native permission error");
});

test("voice session rejects stale callbacks and duplicate transcript submissions", () => {
  const session = new VoiceSessionController();
  const id = session.startListening();
  assert.ok(id);
  assert.equal(session.acceptTranscript(id, "start focus", 0.9), true);
  assert.equal(session.acceptTranscript(id, "start focus", 0.9), false);
  assert.equal(session.transition("idle", id), true);
  const next = session.startListening();
  assert.ok(next);
  assert.equal(session.acceptTranscript(id, "old callback", 1), false);
});

test("spoken approval requires a bounded confident transcript; ordinary commands tolerate missing confidence", () => {
  const session = new VoiceSessionController();
  const id = session.startListening();
  assert.equal(session.acceptTranscript(id, "approve"), true, "ordinary speech remains usable even when OS confidence is omitted");
  assert.equal(session.isConfidentForApproval(undefined), false);
  assert.equal(session.isConfidentForApproval(0.6), false);
  assert.equal(session.isConfidentForApproval(0.8), true);
  assert.equal(session.isConfidentForApproval(1.01), false);
  assert.equal(session.isConfidentForApproval(Number.NaN), false);
});

test("session lifecycle permits explicit speaking, follow-up, interruption, cancellation and errors", () => {
  const session = new VoiceSessionController();
  const id = session.startListening();
  assert.equal(session.acceptTranscript(id, "hello", 0.9), true);
  assert.equal(session.transition("speaking", id), true);
  assert.equal(session.startListening(), null, "microphone cannot be claimed during speech output");
  assert.equal(session.interrupt(), true, "the visible mic control can interrupt speech and release the session");
  assert.equal(session.state, "idle");
  const afterInterrupt = session.startListening();
  assert.ok(afterInterrupt);
  assert.equal(session.acceptTranscript(afterInterrupt, "hello again", 0.9), true);
  assert.equal(session.transition("speaking", afterInterrupt), true);
  assert.equal(session.transition("follow-up", afterInterrupt), true);
  assert.equal(session.transition("listening", afterInterrupt), true);
  assert.equal(session.interrupt(), true);
  assert.equal(session.state, "idle");
  const next = session.startListening();
  assert.ok(next);
  assert.equal(session.cancel(), true);
  assert.equal(session.state, "cancelled");
  const retry = session.startListening();
  assert.ok(retry);
  assert.equal(session.transition("error", retry), true);
  assert.equal(session.state, "error");
});


test("local playback can use an admitted final transcript without weakening approval confidence", () => {
  const session = new VoiceSessionController();
  assert.equal(session.hasAcceptedTranscript(), false);
  const id = session.startListening();
  assert.equal(session.hasAcceptedTranscript(), false, "partial or unaccepted recognition cannot recite");
  assert.equal(session.acceptTranscript(id, "recite"), true);
  assert.equal(session.hasAcceptedTranscript(), true);
  assert.equal(session.isConfidentForTranscript(0.2), false);
  assert.equal(session.isConfidentForApproval(0.2), false);
  assert.equal(session.transition("speaking", id), true);
  assert.equal(session.hasAcceptedTranscript(), false, "no duplicate playback admission during speaking");
  assert.equal(session.transition("idle", id), true);
  assert.equal(session.hasAcceptedTranscript(), false);
  const next = session.startListening();
  assert.equal(session.acceptTranscript(id, "recite"), false);
  assert.equal(session.hasAcceptedTranscript(), false);
  assert.equal(session.acceptTranscript(next, "recite"), true);
  assert.equal(session.cancel(), true);
  assert.equal(session.hasAcceptedTranscript(), false);
});
