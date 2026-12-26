import { dispatchFocusCommandAsync, parseFocusCommand, type FocusCommand, type FocusCommandResult } from "./focusCommands";
import { dispatchAudioCommand, parseAudioCommand, type AudioCommand } from "./audioCommands";
import { parseFocusAudioCommand } from "./compoundCommands";

type FocusTask = { id: string; title: string };
type CandidateTask = FocusTask & { isCompleted: boolean; templateId?: string | null };
export type DeviceControl =
  | { kind: "focus"; focus: FocusCommand }
  | { kind: "audio"; audio: AudioCommand }
  | { kind: "focus-audio"; focus: Extract<FocusCommand, { kind: "start" }>; audio: AudioCommand };

/** Classification is not authorization: the calling runtime must accept the whole utterance. */
export function parseDeviceControl(phrase: string): DeviceControl | null {
  const compound = parseFocusAudioCommand(phrase);
  if (compound) return { kind: "focus-audio", ...compound };
  const focus = parseFocusCommand(phrase);
  if (focus) return { kind: "focus", focus };
  const audio = parseAudioCommand(phrase);
  return audio ? { kind: "audio", audio } : null;
}

/** Deduplicate recurring task instances the same way on web and Android. */
export function collectOpenFocusTasks(tasks: readonly CandidateTask[]): FocusTask[] {
  const result = new Map<string, FocusTask>();
  for (const task of tasks) {
    if (!task.isCompleted && !result.has(task.templateId || task.id)) {
      result.set(task.templateId || task.id, { id: task.id, title: task.title });
    }
  }
  return [...result.values()];
}

interface DevicePorts {
  openTasks: readonly FocusTask[];
  accountId?: string;
  focus?: (command: FocusCommand, task?: FocusTask, clearTask?: boolean) => FocusCommandResult | Promise<FocusCommandResult>;
  audio?: (command: AudioCommand) => Promise<string>;
  onFocusStarted?: () => void;
}

/** Execute an already-authorized typed device command through explicit adapters.
 * No React state or navigation is required. The default adapters still use mounted
 * timer/player handlers; missing handlers return failure, never invented success. */
export async function executeDeviceControl(control: DeviceControl, ports: DevicePorts): Promise<string> {
  const focusAction = ports.focus ?? ((command,task,clear) => dispatchFocusCommandAsync(command,task,clear,ports.accountId));
  const audioAction = ports.audio ?? dispatchAudioCommand;
  if (control.kind === "audio") return audioAction(control.audio);
  const focus = control.focus;
  if (focus.kind !== "start") return (await focusAction(focus)).message;
  let task: FocusTask | undefined;
  if (focus.taskQuery) {
    const normalize = (title: string) => title.toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    const matches = ports.openTasks.filter(candidate => normalize(candidate.title) === normalize(focus.taskQuery!));
    if (matches.length !== 1) return matches.length
      ? `More than one open task is named “${focus.taskQuery}”. Select the task in Tasks and start focus from there.`
      : `I couldn’t find an open task named “${focus.taskQuery}”, so I didn’t start a timer.`;
    task = matches[0];
  }
  const result = await focusAction(focus, task, !task);
  if (!result.success) return result.message;
  ports.onFocusStarted?.();
  if (control.kind === "focus-audio") return `${result.message} ${await audioAction(control.audio)}`;
  return result.message;
}
