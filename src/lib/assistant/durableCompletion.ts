import { describeLocalWorkflow, parseLocalWorkflow, resolveLocalWorkflow, sameWorkflowTargets, type LocalWorkflowPlan } from "./localWorkflow";
import { localTransaction } from "../offline/db";
import { sameCompletionTarget, type CompletionTarget } from "./namedCompletion";
import { namedActionCommand, parseNamedAction, resolveNamedAction, describeNamedAction, type NamedAction } from "./namedAction";

// One resumable draft per account, shared by the two same-origin WebViews.
// This is not a durable permission to execute: the UI/service must present the
// exact target again and obtain an explicit, current-turn confirmation.
export const COMPLETION_DRAFT_KEY = "nova.completion-draft.v1";
const TTL = 120_000;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
export type CompletionProof = { proposalId: string; command: string; target: CompletionTarget; targets?: CompletionTarget[] };
export type CompletionDraft = { proof: CompletionProof; plan: NamedAction | LocalWorkflowPlan; nonce: string; createdAt: number; expires: number };
export type CompletionControl = "resume" | "discard";
export function completionControl(text: string): CompletionControl | null {
  const normalized = text.trim().toLowerCase().replace(/[.!?]+$/, "").replace(/\s+/g, " ");
  return ["resume completion", "resume action"].includes(normalized) ? "resume" : ["discard completion", "discard action"].includes(normalized) ? "discard" : null;
}
export type DraftUpdate<T> = { result: T; next?: CompletionDraft | null };
export type DraftStore = <T>(account: string, update: (previous: unknown) => DraftUpdate<T>) => Promise<T>;
const transact: DraftStore = (account, update) => localTransaction(account, ["meta"], "readwrite", tx => {
  const store = tx.objectStore("meta"), req = store.get(COMPLETION_DRAFT_KEY);
  let result: ReturnType<typeof update>["result"];
  req.onsuccess = () => {
    try {
      const change = update(req.result?.value);
      result = change.result;
      if (change.next === null) store.delete(COMPLETION_DRAFT_KEY);
      else if (change.next !== undefined) store.put({ key: COMPLETION_DRAFT_KEY, value: change.next });
    } catch { tx.abort(); }
  };
  return () => result;
});
function validTarget(t: CompletionTarget | undefined): t is CompletionTarget {
  return !!t && typeof t.taskId === "string" && !!t.taskId && typeof t.title === "string" &&
    Number.isSafeInteger(t.version) && t.version >= 0 && typeof t.label === "string" && typeof t.occurrence === "string" &&
    typeof t.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(t.day);
}
export function decodeCompletionDraft(value: unknown, nonce: string, now: number): CompletionDraft | null {
  if (!value || typeof value !== "object") return null;
  const d = value as CompletionDraft;
  if (!UUID.test(nonce) || d.nonce !== nonce || !Number.isSafeInteger(d.createdAt) || !Number.isSafeInteger(d.expires) ||
      d.expires !== d.createdAt + TTL || now < d.createdAt || now >= d.expires || !d.proof || !UUID.test(d.proof.proposalId) ||
      !validTarget(d.proof.target) || !d.plan || typeof d.proof.command !== "string") return null;
  if (d.plan.kind === "workflow") {
    const parsed = parseLocalWorkflow(d.proof.command), targets = d.proof.targets;
    if (!parsed || JSON.stringify(parsed) !== JSON.stringify(d.plan) || !Array.isArray(targets) || targets.length !== parsed.steps.length ||
        !targets.every(validTarget) || !sameWorkflowTargets([d.proof.target], [targets[0]]) || new Set(targets.map(t=>t.taskId)).size !== targets.length) return null;
  } else if (d.proof.targets !== undefined || !parseNamedAction(d.proof.command) ||
      (d.plan.kind === "edit" ? typeof d.plan.command !== "string" || d.plan.command !== d.proof.command :
        (d.plan.kind !== "task" && d.plan.kind !== "habit") || typeof d.plan.title !== "string" || (d.plan.day !== null && typeof d.plan.day !== "string") ||
        (d.plan.literalTitle !== undefined && typeof d.plan.literalTitle !== "string")) || d.proof.command !== namedActionCommand(d.plan)) return null;
  return JSON.stringify(d.proof).length <= 2000 ? d : null;
}
export function matchesCompletionProof(d: CompletionDraft, proof: CompletionProof): boolean {
  if (!proof || !validTarget(proof.target) || d.proof.proposalId !== proof.proposalId || d.proof.command !== proof.command ||
      !sameCompletionTarget(d.proof.target, proof.target)) return false;
  return d.plan.kind === "workflow" ? Array.isArray(proof.targets) && proof.targets.every(validTarget) &&
    !!d.proof.targets && sameWorkflowTargets(d.proof.targets, proof.targets) && d.proof.target.label === proof.target.label : proof.targets === undefined;
}
export function createCompletionDraftStore(store: DraftStore = transact, clock = Date.now) {
  return {
    async save(account: string, nonce: string, id: string, plan: NamedAction, target: CompletionTarget, current: () => boolean): Promise<CompletionDraft | null> {
      return store(account, () => {
        const now = clock();
        const draft: CompletionDraft = { proof: { proposalId: id, command: namedActionCommand(plan), target }, plan, nonce, createdAt: now, expires: now + TTL };
        if (!current() || !decodeCompletionDraft(draft, nonce, now) || JSON.stringify(draft.proof).length > 2000) return { result: null };
        return { result: draft, next: draft };
      });
    },
    async saveWorkflow(account: string, nonce: string, id: string, plan: LocalWorkflowPlan, targets: CompletionTarget[], current: () => boolean): Promise<CompletionDraft | null> {
      return store(account, () => {
        const now = clock();
        const draft: CompletionDraft = {proof:{proposalId:id,command:plan.command,target:targets[0],targets},plan,nonce,createdAt:now,expires:now+TTL};
        if (!current() || !decodeCompletionDraft(draft,nonce,now)) return {result:null};
        return {result:draft,next:draft};
      });
    },
    async resume(account: string, nonce: string, rows: readonly Record<string, unknown>[], current: () => boolean): Promise<CompletionDraft | null> {
      return store(account, previous => {
        if (!current()) return { result: null };
        const d = decodeCompletionDraft(previous, nonce, clock());
        if (!d) return { result: null, next: null };
        if (d.plan.kind === "workflow") {
          const targets = resolveLocalWorkflow(d.plan, rows);
          if (!targets || !d.proof.targets || !sameWorkflowTargets(d.proof.targets, targets)) return {result:null,next:null};
        } else {
          const resolved = resolveNamedAction(d.plan, rows);
          if (!("target" in resolved) || !sameCompletionTarget(d.proof.target, resolved.target)) return { result: null, next: null };
        }
        return { result: d }; // never extend the original expiry
      });
    },
    async claim(account: string, nonce: string, proof: CompletionProof, current: () => boolean): Promise<CompletionDraft | null> {
      return store(account, previous => {
        if (!current()) return { result: null };
        const d = decodeCompletionDraft(previous, nonce, clock());
        // Workflow confirmation consumes the draft only in its atomic outbox
        // transaction. This claim remains for single effects only.
        if (!d || d.plan.kind === "workflow" || !matchesCompletionProof(d,proof)) return {result:null};
        // Consume in a serializable IDB transaction before invoking any effect.
        // If a crash occurs after consumption, require a NEW proposal. No replay.
        return { result: d, next: null };
      });
    },
    async dropExact(account: string, nonce: string, proof: CompletionProof, current: () => boolean): Promise<boolean> {
      return store(account, previous => {
        if (!current()) return {result:false};
        const d = decodeCompletionDraft(previous, nonce, clock());
        return d && matchesCompletionProof(d,proof) ? {result:true,next:null} : {result:false};
      });
    },
    async discard(account: string, nonce: string, current: () => boolean): Promise<boolean> {
      return store(account, previous => {
        if (!current()) return { result: false };
        const d = decodeCompletionDraft(previous, nonce, clock());
        return d ? { result: true, next: null } : { result: false };
      });
    },
  };
}
export const completionDrafts = createCompletionDraftStore();
export const describeCompletionDraft = (draft: CompletionDraft) => `I propose to ${draft.plan.kind === "workflow" ? describeLocalWorkflow(draft.plan, draft.proof.targets ?? []) + (draft.plan.sequential && (draft.plan.focusAfter || draft.plan.audioAfter || draft.plan.readAfter || draft.plan.inventoryAfter || draft.plan.reminderAfter) ? ". Only the first edit will be queued now; the second requires confirmed server success and an unchanged reviewed target" : "") + (draft.plan.focusAfter ? (draft.plan.automaticFocus ? `. I will automatically start an unlinked ${draft.plan.focusAfter}-minute Focus timer after all prerequisite edits receive server confirmation, ${draft.plan.backgroundAutomaticFocus ? "while Karma is active or during an eligible background Nova sync (without another command)" : "only while the Android app is active"} in this signed-in session and within ten minutes of confirmation. An existing timer will not be replaced` : `. After all prerequisite edits receive server confirmation, a ${draft.plan.focusAfter}-minute unlinked Focus timer can be started only by a fresh explicit command in Karma, or through authorized background Nova. Ask for workflow status first`) : draft.plan.audioAfter ? ". After all prerequisite edits receive server confirmation, pausing music requires typing pause reviewed music in the active Android app, in this signed-in session and within ten minutes of confirmation. No automatic or background playback control is authorized" : draft.plan.reminderAfter ? `. After all prerequisite edits receive server confirmation, type save reviewed reminder in the active Android app within ten minutes of confirmation to save “${draft.plan.reminderAfter.title}” at ${draft.plan.reminderAfter.scheduledAt} (UTC). Only the saved server record is authorized; no device notification scheduling is confirmed` : draft.plan.inventoryAfter ? `. After all prerequisite edits receive server confirmation, type read reviewed ${draft.plan.inventoryAfter} in the active Android app in this session within ten minutes of confirmation. This reads the saved server inventory only; no reminder is scheduled and no routine is run` : draft.plan.readAfter ? ". The reviewed work will be queued; the historical result will be available only after all matching server acknowledgements. Ask for workflow status to read that historical result" : draft.plan.sequential ? ". Only the first edit will be queued now; the second requires confirmed server success and an unchanged reviewed target" : ". Both edits will be queued together locally; server sync may apply them separately") : describeNamedAction(draft.plan, draft.proof.target)}. Nothing has changed. Say confirm action to proceed. If you switch screens or the conversation ends, say resume action to review it again within two minutes of the original proposal, or discard action to cancel it.`;
