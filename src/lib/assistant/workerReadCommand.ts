import { focusCommandResult, parseFocusCommand } from "./focusCommands";
import type { AccountFocusResult } from "./focusAuthority";
import { reservedFocusHandoff } from "./focusWorkflowHandoff";
import { parseLocalCommand } from "./localCommands";
import { createLocalTaskRuntime, type LocalTaskPorts } from "./localTaskRuntime";
import { makeBackgroundChat, type BackgroundChat, type SaveBackgroundResult } from "./backgroundChatJournal";
import { bindWorkerSnapshot, type WorkerBindingFailure } from "./workerReadiness";

export type WorkerReadResult = WorkerBindingFailure | { status: "unsupported" | "command_failed" | "reply_too_large" | "journal_full" | "journal_invalid" | "duplicate" } |
  { status: "read_complete"; text: string };
type ReadPorts = Pick<LocalTaskPorts, "readSnapshot" | "readSync" | "readOutbox" | "readWorkflowStatus"> & { readFocus?: (account: string, current: () => boolean) => Promise<AccountFocusResult> };
const READ_ONLY = new Set(["list", "search", "details", "progress", "next", "syncStatus", "workflowStatus", "greet", "thanks", "help", "clarifyInventory"]);

/** Same parser and task engine as the UI, but no write, sync, approval or network port. */
export async function executeWorkerRead(scope: string, transcript: string, storage: Pick<Storage, "getItem">,
  ports: ReadPorts, persistence?: { id: string; save: (account: string, current: () => boolean, chat: BackgroundChat) => Promise<SaveBackgroundResult> }): Promise<WorkerReadResult> {
  try {
    if (!transcript.trim() || transcript.length > 4000) return { status: "unsupported" };
    const focus = parseFocusCommand(transcript);
    if (focus && (focus.kind !== "status" || !ports.readFocus)) return { status: "unsupported" };
    const command = focus ? null : parseLocalCommand(reservedFocusHandoff(transcript) ? "workflow status" : transcript);
    if (!focus && (!command || !READ_ONLY.has(command.kind))) return { status: "unsupported" };
    const binding = await bindWorkerSnapshot(scope, storage, ports.readSnapshot);
    if (binding.status !== "bound") return binding;
    let text: string;
    if (focus?.kind === "status" && ports.readFocus) {
      const result = await ports.readFocus(binding.account, binding.current);
      if (!binding.current()) return { status: "binding_mismatch" };
      if (!result.ok) return { status: "command_failed" };
      text = focusCommandResult(focus, result).message;
    } else {
      if (!command) return { status: "unsupported" };
      const deny = async (): Promise<never> => { throw new Error("Worker read-only boundary"); };
      const current = () => binding.current() ? binding.account : null;
      const runtime = createLocalTaskRuntime({
        activeAccount: current, accountEpoch: () => binding.current() ? 0 : 1,
        readSnapshot: async account => {
          if (account !== current()) throw new Error("Account changed");
          return binding.snapshot;
        },
        readSync: ports.readSync, readOutbox: ports.readOutbox, readWorkflowStatus: ports.readWorkflowStatus,
        synchronize: deny, isOnline: () => false, confirmDuration: () => null,
        createTask: deny, createTasks: deny, updateTask: deny, updateTasks: deny,
        createAndUpdateTasks: deny, completeTask: deny, uncompleteTask: deny,
        deleteTask: deny, setHabitOccurrenceSkipped: deny,
      });
      const result = await runtime.runLocalTaskCommand(binding.account, command);
      if (!binding.current()) return { status: "binding_mismatch" };
      if (result.needsOnlineResolution || result.deleteProposal) return { status: "unsupported" };
      text = result.text;
    }
    if (!binding.current()) return { status: "binding_mismatch" };
    if (!text.trim()) return { status: "command_failed" };
    if (text.length > 16000) return { status: "reply_too_large" };
    if (persistence) {
      const chat = makeBackgroundChat(persistence.id, transcript, text);
      if (!chat) return { status: "reply_too_large" };
      const saved = await persistence.save(binding.account, binding.current, chat);
      if (!binding.current()) return { status: "binding_mismatch" };
      if (saved !== "saved") return { status: saved };
    }
    return { status: "read_complete", text };
  } catch { return { status: "command_failed" }; }
}
