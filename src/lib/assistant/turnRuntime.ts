import { ASSISTANT_HISTORY_MAX_MESSAGES } from "./chatLimits";
import { parseApprovalFollowUp, routineDraftHistoryContent } from "./contextPolicy";

interface TurnApproval { approvalId: string; applied?: boolean; stale?: boolean }
interface TurnMessage {
  role: "user" | "assistant";
  text: string;
  issue?: string;
  approvals?: TurnApproval[];
  routineDraft?: Parameters<typeof routineDraftHistoryContent>[1];
  choices?: unknown;
  deleteProposal?: unknown;
  offer?: unknown;
}

/** Pure turn preparation, reusable by UI and future compact assistant. No effects. */
export function prepareAssistantTurn<M extends TurnMessage>(messages: readonly M[], trimmed: string) {
  const contextMessages = messages.filter(message => !message.issue);
  if (messages.at(-1)?.issue && contextMessages.at(-1)?.role === "user" && contextMessages.at(-1)?.text === trimmed) {
    contextMessages.pop();
  }
  const history = contextMessages.slice(-ASSISTANT_HISTORY_MAX_MESSAGES).map(m => ({ role: m.role,
    content: routineDraftHistoryContent(m.text, m.routineDraft) }));
  const latestAssistant = [...messages].reverse().find(message => message.role === "assistant");
  const latestPendingApprovals = (latestAssistant?.approvals ?? []).filter(action => !action.applied && !action.stale);
  const approvalFollowUp = parseApprovalFollowUp(trimmed, latestPendingApprovals.length === 1);
  const staleApprovals = messages.flatMap(message =>
    (message.approvals ?? []).filter(action => !action.applied && !action.stale).map(action => action.approvalId));
  return { contextMessages, history, latestAssistant, latestPendingApprovals, approvalFollowUp, staleApprovals };
}

/** Mark previous UI previews superseded, preserving applied approvals and ordinary history.
 * Server-side approval cancellation still belongs to the caller. */
export function supersedeAssistantPreviews<M extends TurnMessage>(messages: readonly M[]): M[] {
  return messages.map(message => ({
    ...message,
    ...(message.approvals ? { approvals: message.approvals.map(action => action.applied ? action : { ...action, stale: true }) } : {}),
    ...(message.choices || message.deleteProposal || message.offer ? { choices: undefined, deleteProposal: undefined, offer: undefined } : {}),
  }));
}
