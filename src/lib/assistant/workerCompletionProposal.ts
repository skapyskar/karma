import { parseLocalWorkflow, resolveLocalWorkflow } from "./localWorkflow";
import { namedActionCommand, parseNamedAction, resolveNamedAction, describeNamedAction } from "./namedAction";
import { bindWorkerSnapshot } from "./workerReadiness";
import { makeBackgroundChat, type BackgroundChat, type SaveBackgroundResult } from "./backgroundChatJournal";
import { completionDrafts, describeCompletionDraft, type CompletionControl, type CompletionDraft } from "./durableCompletion";
import type { LocalTaskPorts } from "./localTaskRuntime";

/** A read-only, account-bound proposal. No task mutation port is available. */
export async function prepareWorkerCompletion(scope: string, transcript: string, command: string, turnId: string,
  storage: Pick<Storage, "getItem">, readSnapshot: LocalTaskPorts["readSnapshot"],
  save: (account: string, current: () => boolean, chat: BackgroundChat) => Promise<SaveBackgroundResult>, drafts?: typeof completionDrafts, authorized?: (account: string) => boolean) {
  try {
    const workflow = parseLocalWorkflow(command);
    const named = parseNamedAction(command);
    const binding = await bindWorkerSnapshot(scope, storage, readSnapshot);
    if (binding.status !== "bound") return binding;
    const current = () => binding.current() && (!authorized || authorized(binding.account));
    if (!current()) return { status: "binding_mismatch" };
    if (drafts) await drafts.discard(binding.account, binding.nonce, current);
    if (!current()) return { status: "binding_mismatch" };
    if (workflow) {
      if (!drafts) return {status:"command_failed"};
      const targets = resolveLocalWorkflow(workflow,binding.snapshot.tasks);
      if (!targets) return {status:"command_failed",text:"Reviewed ordinary tasks must have unique exact titles and unchanged versions. Nothing changed."};
      const draft = await drafts.saveWorkflow(binding.account,binding.nonce,turnId,workflow,targets,current);
      if (!draft) return {status:"command_failed"};
      const drop = async () => { if (binding.current()) await drafts.dropExact(binding.account,binding.nonce,draft.proof,binding.current); };
      if (!current()) { await drop(); return {status:"binding_mismatch"}; }
      const text = describeCompletionDraft(draft), chat = makeBackgroundChat(turnId,transcript,text);
      if (!chat) { await drop(); return {status:"reply_too_large"}; }
      let saved: SaveBackgroundResult;
      try { saved = await save(binding.account,current,chat); }
      catch { await drop(); return {status:"command_failed"}; }
      if (saved !== "saved" || !current()) await drop();
      if (!current()) return {status:"binding_mismatch"};
      return saved === "saved" ? {status:"read_complete",text,completionProposal:JSON.stringify(draft.proof)} : {status:saved};
    }
    if (!named) return { status: "command_failed", text: "Review requires a supported exactly named action, or two or three distinct edits to one task. Nothing changed." };
    const resolved = resolveNamedAction(named, binding.snapshot.tasks);
    if ("text" in resolved) return { status: "command_failed", text: resolved.text };
    let draft: CompletionDraft | null = null;
    // Cleanup may remove only the exact unpresented draft, and only while the
    // original local account is still bound. It never authorizes a task write.
    const dropUnpresented = async () => {
      if (draft && drafts && binding.current()) await drafts.claim(binding.account, binding.nonce, draft.proof, binding.current);
    };
    if (drafts) {
      draft = await drafts.save(binding.account, binding.nonce, turnId, named, resolved.target, current);
      if (!draft || !current()) { await dropUnpresented(); return { status: "binding_mismatch" }; }
    }
    const payload = JSON.stringify(draft?.proof ?? { command: namedActionCommand(named), target: resolved.target });
    if (payload.length > 2000) { await dropUnpresented(); return { status: "command_failed" }; }
    const text = draft ? describeCompletionDraft(draft) : `I propose to ${describeNamedAction(named, resolved.target)}. Nothing has changed. Say confirm action to proceed.`;
    const chat = makeBackgroundChat(turnId, transcript, text);
    if (!chat) { await dropUnpresented(); return { status: "reply_too_large" }; }
    let saved: SaveBackgroundResult;
    try { saved = await save(binding.account, current, chat); }
    catch { await dropUnpresented(); return { status: "command_failed" }; }
    if (saved !== "saved") await dropUnpresented();
    if (!current()) return { status: "binding_mismatch" };
    return saved === "saved" ? { status: "read_complete", text, completionProposal: payload } : { status: saved };
  } catch { return { status: "command_failed" }; }
}

/** Review a saved draft again; this never arms confirmation by itself. Native
 * must speak the exact target, then accept a fresh confirmation turn. */
export async function controlWorkerCompletion(scope: string, transcript: string, control: CompletionControl, turnId: string,
  storage: Pick<Storage, "getItem">, readSnapshot: LocalTaskPorts["readSnapshot"],
  save: (account: string, current: () => boolean, chat: BackgroundChat) => Promise<SaveBackgroundResult>, drafts = completionDrafts) {
  try {
    const binding = await bindWorkerSnapshot(scope, storage, readSnapshot);
    if (binding.status !== "bound") return binding;
    const draft = control === "resume" ? await drafts.resume(binding.account, binding.nonce, binding.snapshot.tasks, binding.current) : null;
    const discarded = control === "discard" && await drafts.discard(binding.account, binding.nonce, binding.current);
    if (!binding.current()) return { status: "binding_mismatch" };
    const text = draft ? describeCompletionDraft(draft) : discarded ? "Discarded the pending action. Nothing changed." : "There is no valid saved action proposal. Ask for a fresh one. Nothing changed.";
    const chat = makeBackgroundChat(turnId, transcript, text);
    if (!chat) return { status: "reply_too_large" };
    const saved = await save(binding.account, binding.current, chat);
    if (!binding.current()) return { status: "binding_mismatch" };
    return saved === "saved" ? { status: "read_complete", text, ...(draft ? { completionProposal: JSON.stringify(draft.proof) } : {}) } : { status: saved };
  } catch { return { status: "storage_failed" }; }
}
