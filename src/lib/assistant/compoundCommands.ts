import { parseAudioCommand, type AudioCommand } from "./audioCommands";
import { parseFocusCommand, type FocusCommand } from "./focusCommands";

export type FocusAudioCommand = { focus: Extract<FocusCommand, { kind: "start" }>; audio: AudioCommand };

/** Parse exactly one supported focus start plus one standalone audio command. */
export function parseFocusAudioCommand(input: string): FocusAudioCommand | null {
  const match = input.trim().replace(/[.!?]+$/, "").match(/^(.+?)(?:,)?\s+(?:and then|and also|and)\s+(.+)$/i);
  if (!match) return null;
  const focus = parseFocusCommand(match[1]);
  const audio = parseAudioCommand(match[2]);
  return focus?.kind === "start" && audio ? { focus, audio } : null;
}
