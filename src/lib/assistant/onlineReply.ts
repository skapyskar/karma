import { validateAvailabilityDaysProposal, validateAvailabilityProfileUpdateProposal } from "./availabilityEdit";
import { FAM_CREATION_COST } from "../fam-constants";
import { jsonObject } from "./providerReply";
import type { ReminderCancelPreview } from "./reminderCancelPreview";
import { validateAssistantRule } from "./rulePolicy";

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
    return typeof record?.tool === "string" ? [{ tool: record.tool, ok: record.ok === true &&
      (!["duplicate_task", "set_ai_chat_provider", "set_reply_autoplay"].includes(record.tool) || typeof record.logId === "string"), result: jsonObject(record.result) }] : [];
  });
  const reminderCancel = results.flatMap(({ tool, ok, result }) => {
    const row = jsonObject(result?.reminderCancelPreview);
    if (tool !== "preview_reminder_cancel" || !ok || typeof row?.id !== "string" || !row.id || row.id.length > 100 ||
        typeof row.title !== "string" || !row.title || row.title.length > 200 || typeof row.scheduledAt !== "string" ||
        !Number.isFinite(Date.parse(row.scheduledAt)) || !(row.repeatDays === null || (typeof row.repeatDays === "string" && /^[0-6](?:,[0-6]){0,6}$/.test(row.repeatDays)))) return [];
    return [{ id: row.id, title: row.title, scheduledAt: row.scheduledAt, repeatDays: row.repeatDays } satisfies ReminderCancelPreview];
  })[0];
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
  const routineDelete = results.flatMap(({ tool, ok, result }) => {
    const proposal = jsonObject(result?.routineDeleteProposal);
    return tool === "preview_routine_delete" && ok && typeof proposal?.id === "string" && proposal.id.length > 0 && proposal.id.length <= 100 &&
      typeof proposal.name === "string" && proposal.name.length >= 2 && proposal.name.length <= 50 &&
      Number.isSafeInteger(proposal.version) && Number(proposal.version) >= 1
      ? [{ id: proposal.id, name: proposal.name, version: Number(proposal.version) }]
      : [];
  })[0];
  const proactiveRuleDelete = results.flatMap(({ tool, ok, result }) => {
    const proposal = jsonObject(result?.proactiveRuleDeleteProposal);
    return tool === "preview_proactive_rule_delete" && ok && typeof proposal?.id === "string" && proposal.id.length > 0 && proposal.id.length <= 100 &&
      typeof proposal.name === "string" && proposal.name.length >= 2 && proposal.name.length <= 100 &&
      Number.isSafeInteger(proposal.version) && Number(proposal.version) >= 1
      ? [{ id: proposal.id, name: proposal.name, version: Number(proposal.version) }]
      : [];
  })[0];
  const proactiveRuleUpdate = results.flatMap(({ tool, ok, result }) => {
    const proposal = jsonObject(result?.proactiveRuleUpdateProposal);
    const current = jsonObject(proposal?.current);
    const proposed = jsonObject(proposal?.proposed);
    if (tool !== "preview_proactive_rule_update" || !ok || typeof proposal?.id !== "string" || proposal.id.length < 1 || proposal.id.length > 100 ||
        typeof proposal.name !== "string" || proposal.name.length < 2 || proposal.name.length > 80 ||
        !Number.isSafeInteger(proposal.version) || Number(proposal.version) < 1 || !current || !proposed) return [];
    const fields = ["name", "triggerType", "notificationTitle", "notificationBody", "timeZone", "triggerTime", "weekdays",
      "quietHoursStart", "quietHoursEnd", "maxPerDay", "expiresAt"] as const;
    if (fields.some(field => !(field in current) || !(field in proposed))) return [];
    const validCurrent = validateAssistantRule(current);
    const validProposed = validateAssistantRule(proposed);
    if (!validCurrent.valid || !validProposed.valid) return [];
    return [{ id: proposal.id, name: proposal.name, version: Number(proposal.version),
      current: validCurrent.definition, proposed: validProposed.definition }];
  })[0];
  const proactiveRuleCreate = results.flatMap(({ tool, ok, result }) => {
    const proposal = jsonObject(result?.proactiveRuleCreateProposal);
    if (tool !== "preview_proactive_rule_create" || !ok || !proposal) return [];
    const validated = validateAssistantRule(proposal.definition);
    return validated.valid ? [{ definition: validated.definition }] : [];
  })[0];
  const routineUpdate = results.flatMap(({ tool, ok, result }) => {
    const proposal = jsonObject(result?.routineUpdateProposal);
    if (tool !== "preview_routine_update" || !ok || typeof proposal?.id !== "string" || proposal.id.length < 1 || proposal.id.length > 100 ||
        typeof proposal.currentName !== "string" || proposal.currentName.length < 2 || proposal.currentName.length > 50 ||
        !Number.isSafeInteger(proposal.currentVersion) || Number(proposal.currentVersion) < 1 ||
        typeof proposal.name !== "string" || proposal.name.length < 2 || proposal.name.length > 50 ||
        !Array.isArray(proposal.steps) || !Array.isArray(proposal.preview)) return [];
    const steps = proposal.steps.flatMap(value => {
      const step = jsonObject(value); const input = jsonObject(step?.input);
      return typeof step?.capabilityId === "string" && input ? [{ capabilityId: step.capabilityId, input }] : [];
    });
    const preview = proposal.preview.flatMap(value => {
      const row = jsonObject(value); const input = jsonObject(row?.input);
      return Number.isSafeInteger(row?.order) && typeof row?.description === "string" && typeof row?.risk === "string" &&
        typeof row?.policy === "string" && input
        ? [{ order: Number(row.order), description: row.description, risk: row.risk, policy: row.policy, input }] : [];
    });
    return steps.length > 0 && steps.length === proposal.steps.length && preview.length === steps.length
      ? [{ id: proposal.id, currentName: proposal.currentName, currentVersion: Number(proposal.currentVersion), name: proposal.name, steps, preview }]
      : [];
  })[0];
  const famInvitationResponse = results.flatMap(({ tool, ok, result }) => {
    const row = jsonObject(result?.famInvitationResponseProposal);
    if (tool !== "propose_fam_invitation_response" || !ok || !row ||
        !["inviteId", "famId", "famName"].every(key => typeof row[key] === "string" && String(row[key]).length > 0 && String(row[key]).length <= (key === "famName" ? 200 : 100)) ||
        typeof row.expiresAt !== "string" || !Number.isFinite(Date.parse(row.expiresAt)) || (row.action !== "accept" && row.action !== "decline")) return [];
    return [{ inviteId: String(row.inviteId), famId: String(row.famId), famName: String(row.famName), expiresAt: row.expiresAt, action: row.action as "accept" | "decline" }];
  })[0];
  const famMemberRemoval = results.flatMap(({ tool, ok, result }) => {
    const proposal = jsonObject(result?.famMemberRemovalProposal);
    return tool === "propose_fam_member_removal" && ok && typeof proposal?.famId === "string" && proposal.famId.length > 0 && proposal.famId.length <= 100 &&
      typeof proposal.famName === "string" && proposal.famName.length > 0 && proposal.famName.length <= 200 &&
      typeof proposal.memberId === "string" && proposal.memberId.length > 0 && proposal.memberId.length <= 100 &&
      typeof proposal.memberName === "string" && proposal.memberName.length > 0 && proposal.memberName.length <= 200
      ? [{ famId: proposal.famId, famName: proposal.famName, memberId: proposal.memberId, memberName: proposal.memberName }] : [];
  })[0];
  const famDelete = results.flatMap(({ tool, ok, result }) => {
    const proposal = jsonObject(result?.famDeleteProposal);
    return tool === "propose_fam_delete" && ok && typeof proposal?.famId === "string" && proposal.famId.length > 0 && proposal.famId.length <= 100 &&
      typeof proposal.famName === "string" && proposal.famName.length > 0 && proposal.famName.length <= 200
      ? [{ famId: proposal.famId, famName: proposal.famName }] : [];
  })[0];
  const famCreate = results.flatMap(({ tool, ok, result }) => {
    const row = jsonObject(result?.famCreateProposal);
    if (tool !== "propose_fam_create" || !ok || typeof row?.name !== "string" || !row.name.trim() || row.name.length > 60 ||
        (row.expectedCost !== 0 && row.expectedCost !== FAM_CREATION_COST) ||
        (row.description !== undefined && (typeof row.description !== "string" || row.description.length > 1000)) ||
        (row.icon !== undefined && (typeof row.icon !== "string" || row.icon.length > 100))) return [];
    return [{ name: row.name, expectedCost: Number(row.expectedCost),
      ...(typeof row.description === "string" ? { description: row.description } : {}), ...(typeof row.icon === "string" ? { icon: row.icon } : {}) }];
  })[0];
  const availabilityDays = results.flatMap(({ tool, ok, result }) => {
    const proposal = tool === "propose_availability_days" && ok ? validateAvailabilityDaysProposal(result?.availabilityDaysProposal) : null;
    return proposal ? [proposal] : [];
  })[0];
  const availabilityProfileUpdate = results.flatMap(({ tool, ok, result }) => {
    const proposal = tool === "propose_availability_profile_update" && ok
      ? validateAvailabilityProfileUpdateProposal(result?.availabilityProfileProposal) : null;
    return proposal ? [proposal] : [];
  })[0];
  const famLeave = results.flatMap(({ tool, ok, result }) => {
    const proposal = jsonObject(result?.famLeaveProposal);
    return tool === "propose_fam_leave" && ok && typeof proposal?.famId === "string" && proposal.famId.length > 0 && proposal.famId.length <= 100 &&
      typeof proposal.famName === "string" && proposal.famName.length > 0 && proposal.famName.length <= 200
      ? [{ famId: proposal.famId, famName: proposal.famName }] : [];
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
  const mutations = results.filter(r => r.ok && ["create_task", "duplicate_task", "update_task", "complete_task", "set_ai_chat_provider", "set_reply_autoplay"].includes(r.tool));
  const receipts = mutations.map(({ tool, result }) => {
    if (tool === "set_reply_autoplay") return typeof result?.autoPlayAssistantReplies === "boolean" && result.effectiveOn === "next-assistant-turn"
      ? `Automatic playback of assistant replies is ${result.autoPlayAssistantReplies ? "enabled" : "disabled"} for later turns.`
      : "Reply autoplay change could not be verified.";
    if (tool === "set_ai_chat_provider" && (result?.aiChatProvider === "openrouter" || result?.aiChatProvider === "sarvam")) {
      return `AI chat provider is ${result.aiChatProvider === "sarvam" ? "Sarvam" : "OpenRouter"}; the saved choice takes effect on the next assistant turn.`;
    }
    if (tool === "duplicate_task") {
      const destination = result?.type === "DAILY" ? "Today's Ops" : result?.type === "WEEKLY" ? "Habits" : "Dump";
      return typeof result?.title === "string" ? `Copied “${result.title}” into ${destination}.` : `Copied a task into ${destination}.`;
    }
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
  return { reply, issue, results, approvals, reminderCancel, bulkMoveSummary, routineDraft, routineRun, routineDelete, proactiveRuleDelete, proactiveRuleUpdate, proactiveRuleCreate, routineUpdate, famInvitationResponse, famMemberRemoval, famDelete, famCreate, availabilityDays, availabilityProfileUpdate, famLeave, famInvite, famGoal, famGoalVote, famGoalContribution, famChallenge, famChallengeResponse, famChallengeContribution, mutations, receipts, workflowId, workflowStatus, pendingDeviceAction };
}
