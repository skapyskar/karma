import { jsonObject } from "./providerReply";

type ApprovalChange = { kind: string; title: string; input?: Record<string, unknown>; count?: number };

/** Interpret the server's response without executing any tools or touching the UI. */
export function decodeOnlineAssistantReply(ok: boolean, status: number, body: unknown,
  newOperationId: () => string = () => crypto.randomUUID()) {
  const data = jsonObject(body);
  const hasReply = typeof data?.reply === "string" && data.reply.trim().length > 0;
  const reply = hasReply ? String(data.reply) : typeof data?.error === "string" && data.error.trim() ? data.error
    : ok ? "Karma received an empty or unreadable response. Try again." : `Karma couldn’t finish the request (HTTP ${status}).`;
  const issue = typeof data?.issue === "string" ? data.issue :
    !ok || !hasReply ? `http-${status}` : undefined;
  const results = (ok && hasReply && Array.isArray(data.toolResults) ? data.toolResults : []).flatMap(value => {
    const record = jsonObject(value);
    return typeof record?.tool === "string" ? [{ tool: record.tool, ok: record.ok === true, result: jsonObject(record.result) }] : [];
  });
  const approvals = results.flatMap(({ ok, result }) => ok && typeof result?.approvalId === "string" && Array.isArray(result.changes)
    ? [{ approvalId: result.approvalId, changes: result.changes as ApprovalChange[] }] : []);
  const bulkMoveSummary = results.flatMap(({ ok, result }) => {
    const summary = jsonObject(result?.bulkMoveSummary);
    if (!ok || !summary || typeof summary.targetDate !== "string" || !Array.isArray(summary.included) || !Array.isArray(summary.excluded)) return [];
    const included = summary.included.flatMap(value => {
      const row = jsonObject(value);
      return typeof row?.id === "string" && typeof row.title === "string" ? [{ id: row.id, title: row.title }] : [];
    });
    const excluded = summary.excluded.flatMap(value => {
      const row = jsonObject(value);
      return typeof row?.id === "string" && typeof row.title === "string" && typeof row.reason === "string"
        ? [{ id: row.id, title: row.title, reason: row.reason }] : [];
    });
    return [{ included, excluded, targetDate: summary.targetDate }];
  })[0];
  const routineDraft = results.flatMap(({ ok, result }) => {
    const draft = jsonObject(result?.routineDraft);
    if (!ok || typeof draft?.name !== "string" || !Array.isArray(draft.steps) || !Array.isArray(draft.preview)) return [];
    const steps = draft.steps.flatMap(value => {
      const step = jsonObject(value); const input = jsonObject(step?.input);
      return typeof step?.capabilityId === "string" && input ? [{ capabilityId: step.capabilityId, input }] : [];
    });
    const preview = draft.preview.flatMap(value => {
      const row = jsonObject(value); const rowInput = jsonObject(row?.input);
      return Number.isSafeInteger(row?.order) && typeof row?.description === "string" && typeof row?.risk === "string" &&
        typeof row?.policy === "string" && rowInput
        ? [{ order: Number(row.order), description: row.description, risk: row.risk, policy: row.policy, input: rowInput }] : [];
    });
    return steps.length && steps.length === preview.length ? [{ name: draft.name, steps, preview }] : [];
  })[0];
  const routineRun = results.flatMap(({ ok, result }) => {
    const proposal = jsonObject(result?.routineRunProposal);
    if (!ok || typeof proposal?.id !== "string" || typeof proposal.name !== "string" ||
        !Number.isSafeInteger(proposal.version) || !Array.isArray(proposal.preview)) return [];
    const preview = proposal.preview.flatMap(value => {
      const row = jsonObject(value); const input = jsonObject(row?.input);
      return Number.isSafeInteger(row?.order) && typeof row?.description === "string" &&
        typeof row?.risk === "string" && typeof row?.policy === "string" && input
        ? [{ order: Number(row.order), description: row.description, risk: row.risk, policy: row.policy, input }] : [];
    });
    return preview.length ? [{ id: proposal.id, name: proposal.name, version: Number(proposal.version), preview }] : [];
  })[0];
  const famInvite = results.flatMap(({ ok, result }) => {
    const proposal = jsonObject(result?.famInviteProposal);
    return ok && typeof proposal?.famId === "string" && typeof proposal.famName === "string" &&
      typeof proposal.username === "string" && /^[a-z][a-z0-9_]{2,19}$/.test(proposal.username)
      ? [{ famId: proposal.famId, famName: proposal.famName, username: proposal.username }] : [];
  })[0];
  const famGoal = results.flatMap(({ ok, result }) => {
    const proposal = jsonObject(result?.famGoalProposal);
    return ok && typeof proposal?.famId === "string" && typeof proposal.famName === "string" &&
      typeof proposal.description === "string" && Number.isFinite(proposal.targetValue)
      ? [{ famId: proposal.famId, famName: proposal.famName, description: proposal.description, targetValue: Number(proposal.targetValue) }] : [];
  })[0];
  const famGoalVote = results.flatMap(({ ok, result }) => {
    const proposal = jsonObject(result?.famGoalVoteProposal);
    return ok && typeof proposal?.goalId === "string" && typeof proposal.famName === "string" &&
      typeof proposal.description === "string" && Number.isSafeInteger(proposal.targetValue) && typeof proposal.approve === "boolean"
      ? [{ goalId: proposal.goalId, operationId: newOperationId(), famName: proposal.famName, description: proposal.description,
        targetValue: Number(proposal.targetValue), approve: proposal.approve }] : [];
  })[0];
  const famGoalContribution = results.flatMap(({ ok, result }) => {
    const proposal = jsonObject(result?.famGoalContributionProposal);
    return ok && typeof proposal?.goalId === "string" && typeof proposal.famName === "string" &&
      typeof proposal.description === "string" && Number.isFinite(proposal.currentValue) &&
      Number.isFinite(proposal.targetValue) && Number.isFinite(proposal.amount) && Number.isFinite(proposal.projectedValue)
      ? [{ goalId: proposal.goalId, operationId: newOperationId(), famName: proposal.famName, description: proposal.description,
        currentValue: Number(proposal.currentValue), targetValue: Number(proposal.targetValue),
        amount: Number(proposal.amount), projectedValue: Number(proposal.projectedValue) }] : [];
  })[0];
  const famChallenge = results.flatMap(({ ok, result }) => {
    const proposal = jsonObject(result?.famChallengeProposal);
    return ok && typeof proposal?.famId === "string" && typeof proposal.famName === "string" &&
      typeof proposal.opponentId === "string" && typeof proposal.opponentName === "string" &&
      typeof proposal.metric === "string" && Number.isSafeInteger(proposal.target)
      ? [{ famId: proposal.famId, famName: proposal.famName, opponentId: proposal.opponentId,
        opponentName: proposal.opponentName, metric: proposal.metric, target: Number(proposal.target) }] : [];
  })[0];
  const famChallengeResponse = results.flatMap(({ ok, result }) => {
    const proposal = jsonObject(result?.famChallengeResponseProposal);
    return ok && typeof proposal?.challengeId === "string" && typeof proposal.famName === "string" &&
      typeof proposal.challengerName === "string" && typeof proposal.metric === "string" &&
      Number.isSafeInteger(proposal.target) && (proposal.action === "accept" || proposal.action === "decline")
      ? [{ challengeId: proposal.challengeId, famName: proposal.famName, challengerName: proposal.challengerName,
        metric: proposal.metric, target: Number(proposal.target), action: proposal.action as "accept" | "decline" }] : [];
  })[0];
  const famChallengeContribution = results.flatMap(({ ok, result }) => {
    const proposal = jsonObject(result?.famChallengeContributionProposal);
    return ok && typeof proposal?.challengeId === "string" && typeof proposal.famName === "string" &&
      typeof proposal.metric === "string" && typeof proposal.userName === "string" &&
      typeof proposal.userIsChallenger === "boolean" &&
      Number.isSafeInteger(proposal.target) && Number.isFinite(proposal.currentValue) && Number.isFinite(proposal.otherValue) &&
      Number.isFinite(proposal.amount) && Number.isFinite(proposal.projectedValue)
      ? [{ challengeId: proposal.challengeId, operationId: newOperationId(), famName: proposal.famName, metric: proposal.metric,
        target: Number(proposal.target), currentValue: Number(proposal.currentValue), otherValue: Number(proposal.otherValue),
        amount: Number(proposal.amount), projectedValue: Number(proposal.projectedValue), userName: proposal.userName,
        userIsChallenger: proposal.userIsChallenger }] : [];
  })[0];
  const mutations = results.filter(r => r.ok && ["create_task", "update_task", "complete_task"].includes(r.tool));
  const receipts = mutations.map(({ tool, result }) => {
    if (tool === "create_task") return typeof result?.title === "string" ? `Created “${result.title}”.` : "Created a task.";
    return tool === "update_task" ? "Task changes saved." : "Task progress saved.";
  });
  for (const result of results) {
    if (!result.ok && typeof result.result?.error === "string") receipts.push(result.result.error);
  }
  const workflowId = typeof data?.workflowId === "string" ? data.workflowId : undefined;
  const workflowStatus = typeof data?.workflowStatus === "string" ? data.workflowStatus : typeof data?.status === "string" ? data.status : undefined;
  const pendingDeviceAction = results.flatMap(({ ok, result }) => {
    const action = jsonObject(result?.pendingDeviceAction);
    return ok && action ? [action] : [];
  })[0];
  return { reply, issue, results, approvals, bulkMoveSummary, routineDraft, routineRun, famInvite, famGoal, famGoalVote, famGoalContribution, famChallenge, famChallengeResponse, famChallengeContribution, mutations, receipts, workflowId, workflowStatus, pendingDeviceAction };
}
