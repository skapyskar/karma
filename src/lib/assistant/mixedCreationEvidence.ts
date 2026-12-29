import { parseFocusCommand } from "./focusCommands";
import { parseAudioCommand } from "./audioCommands";
import type { ValidatedWorkflowPlan } from "./workflowPlan";

type ExpectedAction = { capabilityId: string; input: Record<string, unknown> };

/** Exact, existing single-device commands are safe to compose with a literal
 * creation batch. The model still builds the plan; no new compound tools.
 * Named track/task resolution and unrecognized clauses fail closed. */
function deviceEvidence(clause: string): ExpectedAction | null {
  const focus = parseFocusCommand(clause);
  if (focus?.kind === "start") return focus.taskQuery ? null : {
    capabilityId: "focus.start", input: { minutes: focus.minutes, taskSelection: "none" },
  };
  if (focus) return { capabilityId: "audio.music.control", input: {
    channel: "focus", action: focus.kind, ...(focus.kind === "adjust" && { seconds: focus.seconds }),
  } };
  const audio = parseAudioCommand(clause);
  if (!audio) return null;
  if (audio.kind === "ambience") return { capabilityId: "audio.music.control", input: "action" in audio
    ? { channel: "ambience", action: "status" }
    : { channel: "ambience", action: audio.enabled ? "ambience_on" : "ambience_off", key: audio.key } };
  if (["search", "select", "seekAdjust"].includes(audio.action)) return null;
  if ("trackIndex" in audio && audio.trackIndex !== undefined || "trackName" in audio && audio.trackName !== undefined) return null;
  const input: Record<string, unknown> = { channel: "music", action: audio.action };
  if ("value" in audio && audio.value !== undefined) input.value = audio.value;
  if ("enabled" in audio) input.enabled = audio.enabled;
  if ("mode" in audio) input.mode = audio.mode;
  return { capabilityId: "audio.music.control", input };
}

export function mixedCreationMismatch(clauses: readonly string[], plan: ValidatedWorkflowPlan): string | null {
  const expected = clauses.map(deviceEvidence);
  const steps = plan.steps.filter(step => step.capabilityId !== "tasks.create");
  // This bounded grammar starts with creation clauses. In a mixed plan, no
  // device step may overtake any of those creations (including after resume).
  const creationCount = plan.steps.length - steps.length;
  if (plan.steps.slice(0, creationCount).some(step => step.capabilityId !== "tasks.create")) {
    return "The task creations must precede the requested device actions. Nothing was changed.";
  }
  if (expected.some(item => !item) || steps.length !== expected.length || plan.steps.some(step => step.when)) {
    return "Please clarify the remaining actions. Every requested action must be supported and included before any task is created.";
  }
  const sameInput = (left: Record<string, unknown>, right: Record<string, unknown>) =>
    Object.keys(left).length === Object.keys(right).length && Object.keys(right).every(key => Object.hasOwn(left, key) && left[key] === right[key]);
  if (steps.some((step, index) => step.capabilityId !== expected[index]!.capabilityId || !sameInput(step.input, expected[index]!.input))) {
    return "A proposed device action or its arguments do not match the requested actions. Nothing was changed.";
  }
  return null;
}
