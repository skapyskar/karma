"use client";
import { validateWeeklyAvailabilityProfile, type WeeklyAvailabilityProfile } from "@/lib/assistant/weeklyAvailability";
import { taskGraphCommand, reservedTaskGraph, TASK_GRAPH_GUIDANCE } from "@/lib/assistant/localTaskGraph";
import { inventoryGraphCommand, reservedInventoryGraph, INVENTORY_GRAPH_GUIDANCE } from "@/lib/assistant/localInventoryGraph";
import { reservedReviewedRoutine, reviewedRoutineCommand, REVIEWED_ROUTINE_GUIDANCE } from "@/lib/assistant/reviewedRoutineHandoff";
import { explicitReminderSchedule, explicitReminderScheduleRecovery, scheduleReviewedReminder, reconcileReviewedReminderSchedule } from "@/lib/assistant/reminderScheduleHandoff";
import { explicitReminderHandoff, reservedReminderHandoff, saveReviewedReminder, explicitReminderReconciliation, reconcileReviewedReminder, REMINDER_HANDOFF_GUIDANCE } from "@/lib/assistant/reminderWorkflowHandoff";
import { explicitInventoryHandoff, INVENTORY_HANDOFF_GUIDANCE, readReviewedInventory, reservedInventoryHandoff } from "@/lib/assistant/inventoryWorkflowHandoff";
import { AUDIO_HANDOFF_GUIDANCE, continueReviewedAudio, explicitAudioHandoff, reservedAudioHandoff } from "@/lib/assistant/audioWorkflowHandoff";
import { dispatchAudioCommandVerified } from "@/lib/assistant/audioCommands";
import type { AssistantRuleDefinition } from "@/lib/assistant/rulePolicy";
import type { AvailabilityProfileUpdateProposal } from "@/lib/assistant/availabilityEdit";

import { cancelReviewedContinuation, explicitWorkflowCancellation, reservedWorkflowCancellation, workflowCancellationGuidance } from "@/lib/assistant/workflowCancellation";

import { notificationSnapshot, notificationBridge, supportsAssistantNotification, type NotificationAction, type NativeDiagnosticEvent, type NativeDiagnosticStatus } from "@/lib/assistant/notificationSurface";
import { canDismissCompactSurface } from "@/lib/assistant/compactSurface";
import { assistantInlineParts } from "@/lib/assistant/inlineFormatting";

import { useRouter } from "next/navigation";
import { Capacitor, registerPlugin } from "@capacitor/core";
import { currentDeviceProof } from "@/lib/activeDeviceClient";
import { createPortal } from "react-dom";
import { createTask, queueReviewedWorkflow, notifyReviewedGraphQueued, getActiveOfflineUserId, getOfflineAccountEpoch, setHabitOccurrenceSkipped } from "./taskApi";
import { parseNamedCompletion, explicitAIQuestion, isCompletionConfirmation } from "@/lib/assistant/namedCompletion";
import { parseNamedEdit, parseNamedAction, reviewActionRequest, actionLocalCommand, resolveNamedAction, type NamedAction } from "@/lib/assistant/namedAction";
import { isWorkflowEnvelope, localWorkflowCandidate, parseLocalWorkflow, resolveLocalWorkflow } from "@/lib/assistant/localWorkflow";
import { executeForegroundAlarmFocus } from "@/lib/assistant/focusAlarmForeground";
import { continueReviewedFocus, reservedFocusHandoff, reviewedFocusRequest } from "@/lib/assistant/focusWorkflowHandoff";
import { workflowQueuedReply } from "@/lib/assistant/localWorkflowCommit";
import { completionControl, completionDrafts, describeCompletionDraft, type CompletionDraft } from "@/lib/assistant/durableCompletion";
import { batchCommand, parseReviewedBatch, reviewedBatchCandidate } from "@/lib/assistant/compoundEdit";
import { ACTION_PLAN_PROTOCOL, actionPlannerQuestion, backgroundActionToProposal, compoundActionCandidate } from "@/lib/assistant/backgroundActionPlan";
import { isBackgroundCompletionRequest, parseBackgroundCompletionPlan } from "@/lib/assistant/backgroundCompletionPlan";
import { confirmReminderCancellationDeviceState, enqueueReminderCancellation, getOfflineSnapshot, getSyncStatus, synchronizeNow } from "@/lib/offline/syncEngine";
import { getOutbox } from "@/lib/offline/db";
import React, { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { Star, Trash2, Copy, ClipboardPaste, Share2, Mic, MicOff, Send, Sparkles, Volume2, X, Play, Paperclip } from "lucide-react";
import { taskSyncBlocksOnlinePlanning } from "@/lib/assistant/effectiveState";
import { sendOnlineAssistantRequest } from "@/lib/assistant/onlineRuntime";
import { shouldUseV2SemanticRouting } from "@/lib/assistant/clientPlannerRouting";
import { consumeClientClarification, hasClientScopeConfirmation, readClientClarification, type ClientClarification } from "@/lib/assistant/clarificationClient";
import { decodeOnlineAssistantReply } from "@/lib/assistant/onlineReply";
import { matchesReminderCancelPreview, normalizedReminderTitle, type ReminderCancelPreview } from "@/lib/assistant/reminderCancelPreview";
import { isContextualTaskTitleQuery, parseRoutineDraftFollowUp } from "@/lib/assistant/contextPolicy";
import { learnAutomaticPreference } from "@/lib/assistant/automaticMemory";
import { prepareAssistantTurn, supersedeAssistantPreviews } from "@/lib/assistant/turnRuntime";
import { recoverAssistantDelivery, describeAssistantDelivery } from "@/lib/assistant/deliveryRecovery";
import { fetchActionReceipt, fetchAssistantWorkflow } from "@/lib/assistant/receiptClient";
import { VoiceSessionController } from "@/lib/voice/voiceSession";
import { cleanSpokenText, spokenOutcomeSummary } from "@/lib/voice/spokenSummary";
import { isRecitationCommand, latestRecitableReply } from "@/lib/voice/recitation";
import { reviewablePartialTranscript } from "@/lib/voice/speechEndpoint";
import { speechRecognitionErrorMessage } from "@/lib/voice/speechErrors";
import { isPreferenceManagementMutation, localCommandRoute, mayExecuteLocalAction } from "@/lib/assistant/localRoutingPolicy";
import { creationIntentRequest, explicitCreationIntent, resolveCreationClarification, unresolvedMutationConstraint } from "@/lib/assistant/compositionIntent";
import { parseDeviceControl } from "@/lib/assistant/deviceRuntime";
import { androidWake, isSpeechRecognitionSupported, pauseSpeaking, resumeSpeaking, speakText, playAnswerReadyCue, playVoicePrompt, startListening, stopSpeaking, type VoiceState } from "@/lib/voice/speech";
import type { WakePhrase, WakeSensitivity } from "@/lib/voice/speech";
import { getWakeSessionNonce } from "@/lib/voice/wakeSessionNonce";
import { shouldRearmWake, wakeFailureMessage } from "@/lib/voice/wakeDiagnostics";
import { createVisibleWakePoll } from "@/lib/voice/visibleWakePoll";
import { classifyLocalFollowUp, formatLocalChangeFollowUp, interpretLocalRequest, isContinueSpeakingRequest, isReminderListRequest, isReminderRequest, isRepeatResponseRequest, isStopSpeakingRequest, isWaitRequest, normalizeUtterance, parseAppearanceCommand, parseCurrentTierChoice, parseNavigationCommand, parseReminderCancellation, parseThemeCommand, reservedOfflineTaskCommand, taskReference, type LocalCommand, type NavigationDestination, type TaskCommand } from "@/lib/assistant/localCommands";
import { parseAssistantRuleCommand } from "@/lib/assistant/ruleCommands";
import { parseHabitReminderWorkflow, type HabitReminderWorkflowDraft } from "@/lib/assistant/habitReminderWorkflow";
import { ASSISTANT_MESSAGE_MAX_LENGTH } from "@/lib/assistant/chatLimits";
import { approveLocalDelete, referencesFromTaskSearchResults, runLocalTaskCommand, runLocalTaskTitleFollowUp, type DeleteProposal, type FollowUpOffer, type LocalReferences, type TaskChoice } from "./localAssistant";
import OpenRouterSettings from "./OpenRouterSettings";
import SarvamLanguageTools from "./SarvamLanguageTools";
import WakeCalibrationPanel from "./WakeCalibrationPanel";
import VoicePermissionPanel from "./VoicePermissionPanel";
import QualityReportPanel from "./QualityReportPanel";
import { resumePendingFocusWorkflows, runAssistantWorkflowWithDeviceActions, runRoutineWithDeviceActions } from "@/lib/assistant/routineDeviceClient";
import { habitWeekdayLabel, weekdayOrder } from "@/lib/dates";
import Mascot from "../../components/Mascot";

type AssistantProviderPreferences = { aiChatProvider: "openrouter" | "sarvam"; autoPlayAssistantReplies: boolean };
const DEFAULT_ASSISTANT_PROVIDER_PREFERENCES: AssistantProviderPreferences = { aiChatProvider: "openrouter", autoPlayAssistantReplies: false };
interface NativeCloudVoice { cloudStart(options: { id: string }): Promise<void>; cloudFinish(options: { id: string }): Promise<{ audio: string }>; cloudPlay(options: { id: string; audio: string }): Promise<void>; cloudStop(options: { id: string }): Promise<void>; }
const nativeCloudVoice = registerPlugin<NativeCloudVoice>("KarmaSpeech");
function audioBlobBase64(blob: Blob): Promise<string> { return new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => typeof reader.result === "string" ? resolve(reader.result.split(",", 2)[1]) : reject(new Error("Could not read recording.")); reader.onerror = () => reject(new Error("Could not read recording.")); reader.readAsDataURL(blob); }); }
import { readClipboard, shareChatMarkdown, writeClipboard } from "@/lib/deviceShare";
import { jsonObject } from "@/lib/assistant/providerReply";
import { routineCreationReceipt, routineDeletionStatus, routineUpdateReceipt, sameJsonValue } from "@/lib/assistant/routineUpdateReceipt";
import { DEFAULT_FOLLOW_UP_TIMEOUT, FOLLOW_UP_TIMEOUTS, followUpExpiresAt, isFollowUpSessionActive, normalizeFollowUpTimeout } from "@/lib/voice/followUpSession";
import { normalizeRecognitionTimeout, normalizeSilenceTimeout, RECOGNITION_TIMEOUTS_MS, SILENCE_TIMEOUTS_MS } from "@/lib/voice/speechEndpoint";
import { explicitPreferenceFromUtterance, isContextualPreferenceTarget, parsePreferenceCommand } from "@/lib/assistant/memoryPolicy";
import { unsupportedSensitiveActionReply } from "@/lib/assistant/securityPolicy";
import { parseReminderRequest } from "@/lib/assistant/reminderPolicy";
import { cancelDeviceReminder, reminderDeviceId, scheduleDeviceReminder, supportsDeviceReminders, reviewedReminderSchedulePort } from "@/lib/assistant/reminderDevice";
import { BACKGROUND_CHAT_SIGNAL, markBackgroundChatsImported, planBackgroundImport, readBackgroundInbox } from "@/lib/assistant/backgroundChatJournal";
import { backgroundChatGroups, isVoiceStopCommand, persistPendingChatMessage, startLocalChatSession, updateLocalChatMessages } from "@/lib/assistant/localChatState";
import { normalizeAssistantSessions, type SyncedAssistantSession } from "@/lib/assistant/sessionSync";
import { isSessionConsentVersion } from "@/lib/assistant/sessionConsent";
import { confirmedChatPrefix, browserSessionRevisions, getRevision, parseSessionRevisions, reconcileRevision, chatSyncContentKey, equalSessionRevisions, type SessionRevisions } from "@/lib/assistant/sessionRevisions";
import { THEME_CATALOG, useTheme } from "@/app/components/theme";
import { extractTimetableDocument, type ExtractedTimetableDocument } from "@/lib/assistant/documentExtractor";
import { readCopyCheckpoints, saveCopyCheckpoints, resetCopyCheckpoints, selectDiagnosticCopy } from "@/lib/voice/diagnosticCopy";
import { assistantDiagnosticContext, assistantDiagnosticIssue, createSkarDiagnostics, type SkarDiagnosticCode, type SkarDiagnosticEvent } from "@/lib/voice/diagnostics";
import { approvalChangesForDisplay, approvalPreviewsForDisplay } from "@/lib/assistant/approvalPresentation";

interface Approval {
  approvalId: string;
  changes: Array<{ kind: string; title: string; input?: Record<string, unknown>; count?: number }>;
  applied?: boolean;
  stale?: boolean;
}
interface RoutineDraft {
  name: string;
  steps: Array<{ capabilityId: string; input: Record<string, unknown> }>;
  preview: Array<{ order: number; description: string; risk: string; policy: string; input: Record<string, unknown> }>;
  operationId?: string;
  saved?: boolean;
  cancelled?: boolean;
  outcomeUnknown?: boolean;
}
interface RoutineRunProposal {
  id: string; name: string; version: number;
  preview: Array<{ order: number; description: string; risk: string; policy: string; input: Record<string, unknown> }>;
  requestId?: string; runId?: string; status?: string; error?: string;
}
interface RoutineDeleteProposal { id: string; name: string; version: number; status?: "preview" | "deleted" | "absent" | "unknown" | "stale" | "failed"; error?: string }
interface ProactiveRuleDeleteProposal { id: string; name: string; version: number; status?: "preview" | "deleted" | "absent" | "unknown" | "stale" | "failed"; error?: string }
interface ProactiveRuleUpdateProposal { id: string; name: string; version: number; current: AssistantRuleDefinition; proposed: AssistantRuleDefinition; status?: "preview" | "saved" | "unknown" | "stale" | "failed"; error?: string }
interface ProactiveRuleCreateProposal { definition: AssistantRuleDefinition; operationId?: string; status?: "preview" | "saved" | "unknown" | "failed"; error?: string }
interface HabitReminderWorkflow extends HabitReminderWorkflowDraft {
  taskId: string;
  skipInstanceId: string;
  reminderRequestId: string;
  notificationIds: number[];
  reminderId?: string;
  reminderDeviceId?: string;
  notificationId?: number;
  taskSaved?: boolean;
  reminderScheduled?: boolean;
  occurrenceSkipped?: boolean;
  status: "preview" | "running" | "partial" | "complete" | "cancelled";
  error?: string;
}
interface FamInviteProposal { famId: string; famName: string; username: string; status?: "sent" | "failed" | "unknown" }
interface FamGoalProposal { famId: string; famName: string; description: string; targetValue: number; status?: "submitted" | "failed" | "unknown" }
interface FamGoalVoteProposal { goalId: string; famName: string; description: string; targetValue: number; approve: boolean; status?: "submitted" | "failed" | "unknown"; activated?: boolean }
interface FamGoalContributionProposal { goalId: string; operationId: string; famName: string; description: string; currentValue: number; targetValue: number; amount: number; projectedValue: number; status?: "submitted" | "failed" | "unknown"; completed?: boolean }
interface FamChallengeProposal { famId: string; famName: string; opponentId: string; opponentName: string; metric: string; target: number; status?: "sent" | "failed" | "unknown" }
interface FamChallengeResponseProposal { challengeId: string; famName: string; challengerName: string; metric: string; target: number; action: "accept" | "decline"; status?: "resolved" | "failed" | "unknown" }
interface FamChallengeContributionProposal { challengeId: string; operationId: string; famName: string; metric: string; target: number; currentValue: number; otherValue: number; amount: number; projectedValue: number; userName: string; userIsChallenger: boolean; status?: "submitted" | "failed" | "unknown"; completed?: boolean }
interface ChatSession { id: string; starred: boolean; messages: Message[]; updatedAt: string; backgroundSessionId?: string; backgroundRecordedAt?: string }

interface Message {
  role: "user" | "assistant";
  text: string;
  approvals?: Approval[];
  deleteProposal?: DeleteProposal;
  choices?: TaskChoice[];
  offer?: FollowUpOffer;
  issue?: string;
  requestId?: string;
  workflowId?: string;
  workflowStatus?: string;
  outcomeUnknown?: boolean;
  reminder?: { id: string; title: string; scheduledAt: string; repeatDays?: string | null; deviceId: string; notificationId: number; notificationIds?: number[]; cancelled?: boolean; deviceCancelled?: boolean; cancellationRefreshRequired?: boolean; otherDevicesScheduled?: boolean };
  reminderList?: Array<{ id: string; title: string; scheduledAt: string; repeatDays?: string | null; status: string; deviceId?: string; notificationId?: number; notificationIds?: number[]; lastAction?: string | null; snoozedUntil?: string | null; cancelled?: boolean; deviceCancelled?: boolean; cancellationRefreshRequired?: boolean; otherDevicesScheduled?: boolean }>;
  habitWorkflow?: HabitReminderWorkflow;
  reminderCancel?: ReminderCancelPreview;
  routineDraft?: RoutineDraft;
  routineRun?: RoutineRunProposal;
  routineDelete?: RoutineDeleteProposal;
  proactiveRuleDelete?: ProactiveRuleDeleteProposal;
  proactiveRuleUpdate?: ProactiveRuleUpdateProposal;
  proactiveRuleCreate?: ProactiveRuleCreateProposal;
  routineUpdate?: RoutineDraft & { id: string; currentName: string; currentVersion: number; outcome?: "saved" | "unknown" | "stale"; error?: string };
  famInvitationResponse?: { inviteId: string; famId: string; famName: string; expiresAt: string; action: "accept" | "decline"; status?: "confirmed" | "unknown" | "failed"; error?: string };
  famMemberRemoval?: { famId: string; famName: string; memberId: string; memberName: string; status?: "removed" | "unknown" | "failed"; error?: string };
  famDelete?: { famId: string; famName: string; status?: "deleted" | "unknown" | "failed"; error?: string };
  famCreate?: { name: string; description?: string; icon?: string; expectedCost: number; status?: "created" | "unknown" | "failed"; error?: string };
  availabilityDays?: { profile: WeeklyAvailabilityProfile; previousProfile: WeeklyAvailabilityProfile; days: number[]; windows: Array<{ start: string; end: string }>; status?: "saved" | "unknown" | "failed"; error?: string };
  availabilityProfileUpdate?: AvailabilityProfileUpdateProposal & { status?: "preview" | "saved" | "unknown" | "stale" | "failed"; error?: string };
  famLeave?: { famId: string; famName: string; status?: "left" | "unknown" | "failed"; error?: string };
  famInvite?: FamInviteProposal;
  famGoal?: FamGoalProposal;
  famGoalVote?: FamGoalVoteProposal;
  famGoalContribution?: FamGoalContributionProposal;
  famChallenge?: FamChallengeProposal;
  famChallengeResponse?: FamChallengeResponseProposal;
  famChallengeContribution?: FamChallengeContributionProposal;
  bulkMoveSummary?: { included: Array<{ id: string; title: string }>; excluded: Array<{ id: string; title: string; reason: string }>; targetDate: string };
}

function reminderDaysLabel(value: string | null | undefined) {
  if (!value) return null;
  const names = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const days = value.split(",").map(Number);
  if (!days.length || days.some(day => !Number.isInteger(day) || !names[day])) return null;
  return days.map(day => names[day]).join(", ");
}

function chatMarkdown(messages: Message[]) {
  const sections = messages.map(message => {
    const heading = message.role === "user" ? "You" : "Karma Assistant";
    const previews = message.approvals?.flatMap(approval => approvalPreviewsForDisplay(approval.changes,
      approval.applied ? "applied" : "awaiting approval"));
    const details = previews?.length ? "\n\nApproval preview\n\n````json\n" +
      JSON.stringify(previews, null, 2) + "\n````" : "";
    return `## ${heading}\n\n${message.text}${message.issue ? `\n\nDiagnostic: \`${message.issue}\`` : ""}${details}`;
  });
  return "# Karma assistant chat\n\n" + sections.join("\n\n---\n\n") + "\n";
}

function syncableSessions(sessions: ChatSession[]): SyncedAssistantSession[] {
  return sessions.map(session => ({
    id: session.id,
    starred: session.starred,
    updatedAt: session.updatedAt,
    messages: session.messages.map(message => ({
      role: message.role,
      text: message.text,
      ...(message.requestId ? { requestId: message.requestId } : {}),
      ...(message.issue ? { issue: message.issue } : {}),
      ...(message.workflowId ? { workflowId: message.workflowId } : {}),
      ...(message.workflowStatus ? { workflowStatus: message.workflowStatus } : {}),
      ...(message.outcomeUnknown ? { outcomeUnknown: true } : {}),
      ...(message.approvals ? { approvals: message.approvals } : {}),
      ...(message.routineDraft ? { routineDraft: message.routineDraft } : {}),
      ...(message.routineRun ? { routineRun: message.routineRun } : {}),
      ...(message.routineDelete ? { routineDelete: message.routineDelete } : {}),
      ...(message.proactiveRuleDelete ? { proactiveRuleDelete: message.proactiveRuleDelete } : {}),
      ...(message.proactiveRuleUpdate ? { proactiveRuleUpdate: message.proactiveRuleUpdate } : {}),
      ...(message.proactiveRuleCreate ? { proactiveRuleCreate: message.proactiveRuleCreate } : {}),
      ...(message.routineUpdate ? { routineUpdate: message.routineUpdate } : {}),
      ...(message.famLeave ? { famLeave: message.famLeave } : {}),
      ...(message.famDelete ? { famDelete: message.famDelete } : {}),
      ...(message.famCreate ? { famCreate: message.famCreate } : {}),
      ...(message.availabilityDays ? { availabilityDays: message.availabilityDays } : {}),
      ...(message.availabilityProfileUpdate ? { availabilityProfileUpdate: message.availabilityProfileUpdate } : {}),
      ...(message.famMemberRemoval ? { famMemberRemoval: message.famMemberRemoval } : {}),
      ...(message.famInvitationResponse ? { famInvitationResponse: message.famInvitationResponse } : {}),
    })),
  }));
}

function timetableWeekday(change: Approval["changes"][number]) {
  return new Date(String(change.input?.start).slice(0, 10) + "T00:00:00Z").getUTCDay();
}

function ApprovalChanges({ changes }: { changes: Approval["changes"] }) {
  const weekly = changes.every(change => change.kind === "timetable" && change.input?.type === "WEEKLY");
  if (weekly) return <div>{weekdayOrder.map(day => {
    const sessions = changes.filter(change => timetableWeekday(change) === day)
      .sort((a, b) => String(a.input?.start).slice(11, 16).localeCompare(String(b.input?.start).slice(11, 16)));
    return sessions.length > 0 && <section key={day} className="my-3">
      <h3 className="font-bold">{habitWeekdayLabel(String(day))}</h3>
      <ul>{sessions.map((change, index) => <li key={index} className="my-2">
        <strong>{change.title}</strong>
        <div>{String(change.input?.start).slice(11, 16)} to {String(change.input?.end).slice(11, 16)} · Tier {String(change.input?.tier)}
          {change.input?.venue ? ` · ${change.input.venue}` : ""}</div>
      </li>)}</ul>
    </section>;
  })}</div>;
  const safeChanges = approvalChangesForDisplay(changes);
  return <ul>{safeChanges.map((c, i) => c.kind === "timetable" && changes[i]?.input ? (
    <li key={i} className="my-2"><strong>{c.title}</strong>
      <div>{String(changes[i].input?.type) === "WEEKLY" ? habitWeekdayLabel(String(timetableWeekday(changes[i]))) : String(changes[i].input?.start).slice(0, 10)}
        {" · "}{String(changes[i].input?.start).slice(11, 16)} to {String(changes[i].input?.end).slice(11, 16)}</div>
      <div>{String(changes[i].input?.type) === "WEEKLY" ? "Habit" : String(changes[i].input?.type) === "BACKLOG" ? "Dump" : "Scheduled task"} · Tier {String(changes[i].input?.tier)}{changes[i].input?.venue ? ` · ${String(changes[i].input.venue)}` : ""}</div>
    </li>
  ) : <li key={i} className="my-2"><strong>{c.title ?? c.kind ?? "Change"}</strong>
    {c.kind && c.title && <span className="ml-1 text-ink2">· {c.kind}</span>}
    {c.fields.length > 0 && <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 text-sm">
      {c.fields.map(field => <React.Fragment key={field.field}>
        <dt className="text-ink2">{field.field.replace(/([A-Z])/g, " $1").toLowerCase()}</dt>
        <dd>{String(field.value ?? "—")}</dd>
      </React.Fragment>)}
    </dl>}
    {c.count !== null && ` × ${c.count}`}</li>)}</ul>;
}

export default function VoiceAssistantDock({ activeScreen, userId, embedded = false, selectedTask, visible = true, runLocal, onNavigate, openRequest = 0, onWake, settingsContainer, compact = false, compactDismissRequest = 0, onCompactDismiss, onCompactExpand }: {
  activeScreen: string; userId: string; embedded?: boolean; visible?: boolean;
  selectedTask?: { id: string; title: string } | null; runLocal?: (text: string) => string | null | Promise<string | null>;
  onNavigate?: (destination: NavigationDestination) => string | null; openRequest?: number;
  onWake?: () => void; settingsContainer?: HTMLElement | null;
  compact?: boolean; compactDismissRequest?: number; onCompactDismiss?: () => void; onCompactExpand?: () => void;
}) {
  useEffect(() => {
    const completed = (event: Event) => {
      const detail = (event as CustomEvent<{ sessionId?: unknown; endedAt?: unknown }>).detail;
      if (typeof detail?.sessionId === "string" && Number.isSafeInteger(detail.endedAt)) {
        void resumePendingFocusWorkflows(userId, { sessionId: detail.sessionId, endedAt: Number(detail.endedAt) });
      }
    };
    const online = () => { void resumePendingFocusWorkflows(userId); };
    window.addEventListener("karma:focus-session-completed", completed);
    window.addEventListener("online", online);
    void resumePendingFocusWorkflows(userId);
    return () => {
      window.removeEventListener("karma:focus-session-completed", completed);
      window.removeEventListener("online", online);
    };
  }, [userId]);
  const [wakeSession, setWakeSession] = useState(() => ({ userId, nonce: getWakeSessionNonce() }));
  useEffect(() => {
    if (wakeSession.userId !== userId) setWakeSession({ userId, nonce: getWakeSessionNonce() });
  }, [userId, wakeSession.userId]);
  const wakeSessionNonce = wakeSession.userId === userId ? wakeSession.nonce : "";
  const { update: updateTheme } = useTheme();
  const router = useRouter();
  const [approving, setApproving] = useState<string | null>(null);
  const [savingRoutine, setSavingRoutine] = useState<string | null>(null);
  const routineUpdateRequest = useRef<AbortController | null>(null);
  useEffect(() => {
    setSavingRoutine(null);
    return () => {
      routineUpdateRequest.current?.abort();
      routineUpdateRequest.current = null;
    };
  }, [userId]);
  const [runningRoutine, setRunningRoutine] = useState<string | null>(null);
  const [deletingRoutine, setDeletingRoutine] = useState<string | null>(null);
  const [deletingRule, setDeletingRule] = useState<string | null>(null);
  const [runningHabitWorkflow, setRunningHabitWorkflow] = useState<string | null>(null);
  const [sendingFamInvite, setSendingFamInvite] = useState<string | null>(null);
  const [sendingFamGoal, setSendingFamGoal] = useState<string | null>(null);
  const [sendingFamGoalVote, setSendingFamGoalVote] = useState<string | null>(null);
  const [sendingFamContribution, setSendingFamContribution] = useState<string | null>(null);
  const [sendingFamChallenge, setSendingFamChallenge] = useState<string | null>(null);
  const [respondingFamChallenge, setRespondingFamChallenge] = useState<string | null>(null);
  const reconcile = async () => {
    const uid = getActiveOfflineUserId();
    try {
      if (uid) await synchronizeNow(uid);
    } catch {
      setMessages(prev => [...prev, { role: "assistant", text: "The change was saved on Karma. This device will refresh when it syncs." }]);
    } finally {
      router.refresh();
    }
  };
  const approve = async (approvalId: string) => {
    if (approving) return;
    setApproving(approvalId);
    try {
      const response = await fetch("/api/assistant/approve", { method: "POST",
        headers: { "Content-Type": "application/json", "X-Karma-Approval": "user", "X-Karma-Account": userId },
        body: JSON.stringify({ approvalId }) });
      const data = await response.json().catch(() => null);
      if (!response.ok || typeof data?.appliedCount !== "number") {
        throw new Error(data?.error || "Karma could not confirm the approval. Try Approve changes again.");
      }
      const continuation = jsonObject(data.continuation);
      const routineContinuation = jsonObject(data.routineContinuation);
      const continuationStatus = typeof continuation?.status === "string" ? continuation.status : null;
      const continuationText = routineContinuation ? " The approved routine step is saved. Review and resume the routine card to continue its remaining steps."
        : continuationStatus === "COMMITTED" ? " The remaining dependent steps also completed."
        : continuationStatus === "AWAITING_APPROVAL" ? " The next dependent step needs its own review before it can continue."
          : continuationStatus === "OUTCOME_UNKNOWN" ? " A later action has an uncertain result; check the workflow status before retrying."
            : continuationStatus === "PARTIALLY_COMMITTED" ? " The workflow stopped after a partial result; review the recorded steps before retrying."
              : continuation?.resumed === false && continuation?.reason !== "already-claimed-or-not-authorized" ? " The approval was saved, but continuation could not be verified. Check workflow status before retrying." : "";
      const continuedApprovals = Array.isArray(continuation?.outcomes) ? continuation.outcomes.flatMap(value => {
        const outcome = jsonObject(value); const result = jsonObject(outcome?.result);
        return outcome?.status === "WAITING_APPROVAL" && typeof result?.approvalId === "string" && Array.isArray(result.changes)
          ? [{ approvalId: result.approvalId, changes: result.changes as Approval["changes"] }] : [];
      }) : [];
      const sourceWorkflow = messages.find(message => message.approvals?.some(action => action.approvalId === approvalId))?.workflowId;
      const sourceRequestId = messages.find(message => message.approvals?.some(action => action.approvalId === approvalId))?.requestId;
      setMessages(prev => [...prev.map(m => {
        const routineRun = m.routineRun;
        const approvals = m.approvals?.map(a => a.approvalId === approvalId ? { ...a, applied: true } : a);
        if (routineContinuation && routineRun && routineRun.requestId === routineContinuation.requestId) {
          return { ...m, approvals, routineRun: {
            ...routineRun, status: "PARTIALLY_COMMITTED" as const, runId: String(routineContinuation.runId),
          } };
        }
        return { ...m, approvals };
      }),
        { role: "assistant", text: `${continuedApprovals.length ? "The first approval was saved." : `Applied ${data.appliedCount} approved change(s).`}${continuationText}${messages.some(message => message.bulkMoveSummary && message.approvals?.some(action => action.approvalId === approvalId)) ? " To undo this batch, ask Nova to undo the last action; it will show a separate review before reverting." : ""}`,
          ...(sourceRequestId && { requestId: sourceRequestId }),
          ...(continuedApprovals.length && { approvals: continuedApprovals, workflowId: sourceWorkflow, workflowStatus: "AWAITING_APPROVAL" }) }]);
      await reconcile();
    } catch (error) {
      setMessages(prev => [...prev, { role: "assistant", text: error instanceof Error ? error.message : "Approval failed" }]);
    } finally {
      setApproving(null);
    }
  };
  const saveRoutineUpdate = async (message: Message, checkOnly = false) => {
    const proposal = message.routineUpdate;
    if (!proposal || routineUpdateRequest.current || savingRoutine || proposal.outcome === "saved" || proposal.outcome === "stale") return;
    if (!checkOnly && (proposal.outcome === "unknown" || !window.confirm(`Save changes to “${proposal.currentName}” as a new routine version?`))) return;
    let pending = message;
    if (!checkOnly) {
      pending = { ...message, routineUpdate: { ...proposal, outcome: "unknown", error: "Check status before trying again." } };
      try {
        const next = persistPendingChatMessage(localStorage, storageKey, sessionsRef.current, sessionId, message, pending);
        sessionsRef.current = next; setSessionsState(next);
      } catch {
        setChatNotice("Could not save this action on this device. Nothing was sent.");
        return;
      }
    }
    const controller = new AbortController();
    routineUpdateRequest.current = controller;
    setSavingRoutine(proposal.id);
    const update = (outcome: "saved" | "unknown" | "stale" | undefined, error?: string) =>
      !controller.signal.aborted && setMessages(previous => previous.map(item => item === pending ? { ...item, routineUpdate: { ...proposal, outcome, error } } : item));
    try {
      const response = await fetch(checkOnly ? `/api/assistant/routines?id=${encodeURIComponent(proposal.id)}` : "/api/assistant/routines", {
        method: checkOnly ? "GET" : "PATCH", cache: "no-store", signal: controller.signal,
        headers: { "Content-Type": "application/json", "X-Karma-Account": userId },
        ...(!checkOnly ? { body: JSON.stringify({ id: proposal.id, expectedVersion: proposal.currentVersion, name: proposal.name, steps: proposal.steps, confirmed: true }) } : {}),
      });
      const data = jsonObject(await response.json().catch(() => null));
      if (controller.signal.aborted) return;
      if (!response.ok) {
        update(response.status === 404 || response.status === 409 ? "stale" : checkOnly || response.status >= 500 ? "unknown" : undefined,
          typeof data?.error === "string" ? data.error : "The routine change could not be confirmed.");
        return;
      }
      const receipt = routineUpdateReceipt(proposal, data, checkOnly);
      if (receipt === "saved") {
        update("saved");
        window.dispatchEvent(new CustomEvent("karma:shared-state-invalidated", { detail: { kinds: ["AssistantRoutine"] } }));
      } else if (receipt === "unchanged") {
        update(undefined, "The original version is still active. Review and confirm again to save.");
      } else if (receipt === "unknown") {
        update("unknown", "The saved routine could not be verified. Check status before retrying.");
      } else update("stale", "The routine changed or was removed. Request a fresh preview before saving.");
    } catch {
      update("unknown", "The outcome is unknown. Check status before retrying; the change was not automatically repeated.");
    } finally {
      if (routineUpdateRequest.current === controller) { routineUpdateRequest.current = null; setSavingRoutine(null); }
    }
  };
  const saveRoutineDraft = async (message: Message, checkOnly = false): Promise<boolean> => {
    const draft = message.routineDraft;
    if (!draft || draft.saved || savingRoutine || routineUpdateRequest.current || checkOnly && !draft.operationId || !checkOnly && draft.outcomeUnknown) return false;
    const operationId = draft.operationId ?? crypto.randomUUID();
    let pending = message;
    if (!checkOnly) {
      pending = { ...message, routineDraft: { ...draft, operationId, outcomeUnknown: true } };
      try {
        const next = persistPendingChatMessage(localStorage, storageKey, sessionsRef.current, sessionId, message, pending);
        sessionsRef.current = next; setSessionsState(next);
      } catch {
        setChatNotice("Could not save this action on this device. Nothing was sent.");
        return false;
      }
    }
    const controller = new AbortController();
    routineUpdateRequest.current = controller;
    setSavingRoutine(operationId);
    try {
      const response = await fetch("/api/assistant/routines", { method: "POST", signal: controller.signal,
        headers: { "Content-Type": "application/json", "X-Karma-Account": userId },
        body: JSON.stringify({ name: draft.name, steps: draft.steps, confirmed: true, operationId, requestId: message.requestId ?? operationId }) });
      const data = jsonObject(await response.json().catch(() => null));
      if (controller.signal.aborted) return false;
      if (!response.ok) {
        const definiteFailure = response.status >= 400 && response.status < 500 && response.status !== 429;
        setMessages(previous => previous.map(item => item === pending ? { ...item,
          routineDraft: { ...draft, operationId, outcomeUnknown: !definiteFailure },
          text: definiteFailure ? `${item.text}\n${typeof data?.error === "string" ? data.error : "Routine save was rejected. Request a fresh draft before trying again."}` : item.text,
        } : item));
        return false;
      }
      if (!routineCreationReceipt(draft, data)) {
        setMessages(previous => previous.map(item => item === pending ? { ...item,
          routineDraft: { ...draft, operationId, outcomeUnknown: true },
          text: `${item.text}\nRoutine save status is unknown. Check status before retrying.`,
        } : item));
        return false;
      }
      setMessages(previous => previous.map(item => item === pending
        ? { ...item, routineDraft: { ...draft, operationId, saved: true, outcomeUnknown: false }, text: `${item.text}\nSaved routine “${draft.name}”.` } : item));
      return true;
    } catch (error) {
      if (!controller.signal.aborted) setMessages(previous => previous.map(item => item === pending ? { ...item,
        routineDraft: { ...draft, operationId, outcomeUnknown: true },
        text: `${item.text}\n${error instanceof Error ? error.message : "Routine save outcome is unknown. Check status before retrying."}`,
      } : item));
      return false;
    } finally {
      if (routineUpdateRequest.current === controller) { routineUpdateRequest.current = null; setSavingRoutine(null); }
    }
  };
  const saveAvailabilityFromAssistant = async (message: Message) => {
    const proposal = message.availabilityDays;
    if (!proposal || proposal.status || savingRoutine || routineUpdateRequest.current) return;
    if (!window.confirm("Save the reviewed weekday availability changes? Other weekdays and date overrides will remain as shown in the saved profile.")) return;
    const pending: Message = { ...message, availabilityDays: { ...proposal, status: "unknown", error: "Check Assistant settings before trying again." } };
    let next: ChatSession[];
    try {
      next = persistPendingChatMessage(localStorage, storageKey, sessionsRef.current, sessionId, message, pending);
    } catch {
      setChatNotice("Could not save this action on this device. Availability was not changed.");
      return;
    }
    sessionsRef.current = next;
    setSessionsState(next);
    const controller = new AbortController(); routineUpdateRequest.current = controller; setSavingRoutine("availability");
    const update = (status: "saved" | "unknown" | "failed", error?: string) => {
      if (!controller.signal.aborted) setMessages(previous => previous.map(item => item === pending ? { ...item, availabilityDays: { ...proposal, status, error } } : item));
    };
    try {
      const response = await fetch("/api/assistant/availability", { method: "PUT", signal: controller.signal,
        headers: { "Content-Type": "application/json", "X-Karma-Account": userId },
        body: JSON.stringify({ profile: proposal.profile, expectedProfile: proposal.previousProfile, days: proposal.days, windows: proposal.windows, confirmed: true }) });
      const data = jsonObject(await response.json().catch(() => null));
      if (controller.signal.aborted) return;
      const saved = validateWeeklyAvailabilityProfile(data?.profile);
      if (response.ok && saved && sameJsonValue(saved, proposal.profile)) update("saved");
      else update(response.ok || response.status >= 500 ? "unknown" : "failed", typeof data?.error === "string" ? data.error.slice(0, 500) : "Availability save was not confirmed. Check Assistant settings before further action.");
    } catch { update("unknown", "Save outcome unknown. Check Assistant settings; this request was not repeated."); }
    finally { if (routineUpdateRequest.current === controller) { routineUpdateRequest.current = null; setSavingRoutine(null); } }
  };
  const saveAvailabilityProfileUpdate = async (message: Message, checkOnly = false) => {
    const proposal = message.availabilityProfileUpdate;
    if (!proposal || routineUpdateRequest.current || savingRoutine || proposal.status === "saved" || proposal.status === "stale") return;
    if (!checkOnly && proposal.status === "unknown") return;
    if (!checkOnly && !window.confirm("Save the reviewed timezone or date-override changes? The complete weekly availability profile is shown above.")) return;
    let pending = message;
    if (!checkOnly) {
      pending = { ...message, availabilityProfileUpdate: { ...proposal, status: "unknown", error: "Check Assistant settings before trying again." } };
      try {
        const next = persistPendingChatMessage(localStorage, storageKey, sessionsRef.current, sessionId, message, pending);
        sessionsRef.current = next; setSessionsState(next);
      } catch { setChatNotice("Could not save this action on this device. Availability was not changed."); return; }
    }
    const controller = new AbortController(); routineUpdateRequest.current = controller; setSavingRoutine("availability-profile");
    const update = (status: NonNullable<Message["availabilityProfileUpdate"]>["status"], error?: string) => {
      if (!controller.signal.aborted) setMessages(previous => previous.map(item => item === pending
        ? { ...item, availabilityProfileUpdate: { ...proposal, status, error } } : item));
    };
    try {
      const response = await fetch(checkOnly ? "/api/assistant/availability" : "/api/assistant/availability", {
        method: checkOnly ? "GET" : "PUT", cache: "no-store", signal: controller.signal,
        headers: { "Content-Type": "application/json", "X-Karma-Account": userId },
        ...(!checkOnly ? { body: JSON.stringify({ updateMode: "full-profile", expectedProfile: proposal.expectedProfile,
          profile: proposal.proposedProfile, confirmed: true }) } : {}),
      });
      const data = jsonObject(await response.json().catch(() => null));
      if (controller.signal.aborted) return;
      const saved = data?.profile === null ? null : validateWeeklyAvailabilityProfile(data?.profile);
      if (!response.ok) {
        const status = response.status === 409 ? "stale" : checkOnly || response.status >= 500 ? "unknown" : "failed";
        update(status, typeof data?.error === "string" ? data.error.slice(0, 500) : "Availability update could not be confirmed.");
      } else if (sameJsonValue(saved, proposal.proposedProfile)) {
        update("saved");
        window.dispatchEvent(new CustomEvent("karma:shared-state-invalidated", { detail: { kinds: ["AssistantSettings"] } }));
      } else if (checkOnly && sameJsonValue(saved, proposal.expectedProfile)) {
        update("preview", "The saved profile still matches the original version. Review and confirm again to save.");
      } else update("stale", "Availability changed since this preview. Request a fresh proposal before saving.");
    } catch {
      update("unknown", "Save outcome unknown. Check Assistant settings before retrying; the request was not repeated.");
    } finally { if (routineUpdateRequest.current === controller) { routineUpdateRequest.current = null; setSavingRoutine(null); } }
  };
  const leaveFamFromAssistant = async (message: Message) => {
    const proposal = message.famLeave;
    if (!proposal || proposal.status || savingRoutine || routineUpdateRequest.current) return;
    if (!window.confirm(`Leave “${proposal.famName}”? You will need a new invitation to rejoin.`)) return;
    const pending: Message = { ...message, famLeave: { ...proposal, status: "unknown", error: "Check the Fam screen before trying again." } };
    try {
      const next = persistPendingChatMessage(localStorage, storageKey, sessionsRef.current, sessionId, message, pending);
      sessionsRef.current = next; setSessionsState(next);
    } catch {
      setChatNotice("Could not save this action on this device. Nothing was sent.");
      return;
    }
    const controller = new AbortController();
    routineUpdateRequest.current = controller;
    setSavingRoutine(proposal.famId);
    const update = (status: "left" | "unknown" | "failed", error?: string) => {
      if (!controller.signal.aborted) setMessages(previous => previous.map(item => item === pending ? { ...item, famLeave: { ...proposal, status, error } } : item));
    };
    try {
      const response = await fetch(`/api/fam/${encodeURIComponent(proposal.famId)}/leave`, { method: "POST", signal: controller.signal,
        headers: { "Content-Type": "application/json", "X-Karma-Account": userId }, body: "{}" });
      const data = jsonObject(await response.json().catch(() => null));
      if (controller.signal.aborted) return;
      if (response.ok && data?.success === true) {
        update("left");
        window.dispatchEvent(new CustomEvent("karma:shared-state-invalidated", { detail: { kinds: ["Fam", "FamMembership"] } }));
      } else update(response.status >= 500 || response.ok ? "unknown" : "failed",
        typeof data?.error === "string" ? data.error.slice(0, 500) : "The server did not confirm membership removal.");
    } catch { update("unknown"); }
    finally { if (routineUpdateRequest.current === controller) { routineUpdateRequest.current = null; setSavingRoutine(null); } }
  };
  const createFamFromAssistant = async (message: Message) => {
    const proposal = message.famCreate;
    if (!proposal || proposal.status || savingRoutine || routineUpdateRequest.current) return;
    if (!window.confirm(`Create “${proposal.name}” for ${proposal.expectedCost} coins?`)) return;
    const pending: Message = { ...message, famCreate: { ...proposal, status: "unknown", error: "Check the Fam screen before trying again." } };
    try {
      const next = persistPendingChatMessage(localStorage, storageKey, sessionsRef.current, sessionId, message, pending);
      sessionsRef.current = next; setSessionsState(next);
    } catch {
      setChatNotice("Could not save this action on this device. Nothing was sent.");
      return;
    }
    const controller = new AbortController();
    routineUpdateRequest.current = controller;
    setSavingRoutine(proposal.name);
    const update = (status: "created" | "unknown" | "failed", error?: string) => {
      if (!controller.signal.aborted) setMessages(previous => previous.map(item => item === pending ? { ...item, famCreate: { ...proposal, status, error } } : item));
    };
    try {
      const response = await fetch("/api/fam/create", { method: "POST", signal: controller.signal,
        headers: { "Content-Type": "application/json", "X-Karma-Account": userId }, body: JSON.stringify({ name: proposal.name, description: proposal.description, icon: proposal.icon, expectedCost: proposal.expectedCost }) });
      const data = jsonObject(await response.json().catch(() => null));
      if (controller.signal.aborted) return;
      if (response.ok && data?.success === true && data.costPaid === proposal.expectedCost &&
          typeof jsonObject(data.fam)?.id === "string" && jsonObject(data.fam)?.name === proposal.name) {
        update("created");
        window.dispatchEvent(new CustomEvent("karma:shared-state-invalidated", { detail: { kinds: ["Fam", "FamMembership"] } }));
      } else update(response.status >= 500 || response.ok ? "unknown" : "failed",
        typeof data?.error === "string" ? data.error.slice(0, 500) : "The server did not confirm membership removal.");
    } catch { update("unknown"); }
    finally { if (routineUpdateRequest.current === controller) { routineUpdateRequest.current = null; setSavingRoutine(null); } }
  };
  const deleteFamFromAssistant = async (message: Message) => {
    const proposal = message.famDelete;
    if (!proposal || proposal.status || savingRoutine || routineUpdateRequest.current) return;
    if (!window.confirm(`Permanently delete “${proposal.famName}” and its shared Fam data? This cannot be undone.`)) return;
    const pending: Message = { ...message, famDelete: { ...proposal, status: "unknown", error: "Check the Fam screen before trying again." } };
    try {
      const next = persistPendingChatMessage(localStorage, storageKey, sessionsRef.current, sessionId, message, pending);
      sessionsRef.current = next; setSessionsState(next);
    } catch {
      setChatNotice("Could not save this action on this device. Nothing was sent.");
      return;
    }
    const controller = new AbortController();
    routineUpdateRequest.current = controller;
    setSavingRoutine(proposal.famId);
    const update = (status: "deleted" | "unknown" | "failed", error?: string) => {
      if (!controller.signal.aborted) setMessages(previous => previous.map(item => item === pending ? { ...item, famDelete: { ...proposal, status, error } } : item));
    };
    try {
      const response = await fetch(`/api/fam/${encodeURIComponent(proposal.famId)}/delete`, { method: "DELETE", signal: controller.signal,
        headers: { "Content-Type": "application/json", "X-Karma-Account": userId }, body: "{}" });
      const data = jsonObject(await response.json().catch(() => null));
      if (controller.signal.aborted) return;
      if (response.ok && data?.success === true) {
        update("deleted");
        window.dispatchEvent(new CustomEvent("karma:shared-state-invalidated", { detail: { kinds: ["Fam", "FamMembership"] } }));
      } else update(response.status >= 500 || response.ok ? "unknown" : "failed",
        typeof data?.error === "string" ? data.error.slice(0, 500) : "The server did not confirm membership removal.");
    } catch { update("unknown"); }
    finally { if (routineUpdateRequest.current === controller) { routineUpdateRequest.current = null; setSavingRoutine(null); } }
  };
  const respondFamInvitationFromAssistant = async (message: Message) => {
    const proposal = message.famInvitationResponse;
    if (!proposal || proposal.status || savingRoutine || routineUpdateRequest.current) return;
    if (!window.confirm(`${proposal.action === "accept" ? "Accept" : "Decline"} the invitation to “${proposal.famName}”?`)) return;
    const pending: Message = { ...message, famInvitationResponse: { ...proposal, status: "unknown", error: "Check the Fam screen before trying again." } };
    try {
      const next = persistPendingChatMessage(localStorage, storageKey, sessionsRef.current, sessionId, message, pending);
      sessionsRef.current = next; setSessionsState(next);
    } catch {
      setChatNotice("Could not save this action on this device. Nothing was sent.");
      return;
    }
    const controller = new AbortController();
    routineUpdateRequest.current = controller;
    setSavingRoutine(proposal.famId);
    const update = (status: "confirmed" | "unknown" | "failed", error?: string) => {
      if (!controller.signal.aborted) setMessages(previous => previous.map(item => item === pending ? { ...item, famInvitationResponse: { ...proposal, status, error } } : item));
    };
    try {
      const response = await fetch("/api/fam/invite/respond", { method: "POST", signal: controller.signal,
        headers: { "Content-Type": "application/json", "X-Karma-Account": userId }, body: JSON.stringify({ inviteId: proposal.inviteId, action: proposal.action }) });
      const data = jsonObject(await response.json().catch(() => null));
      if (controller.signal.aborted) return;
      if (response.ok && data?.success === true) {
        update("confirmed");
        window.dispatchEvent(new CustomEvent("karma:shared-state-invalidated", { detail: { kinds: ["Fam", "FamMembership"] } }));
      } else update(response.status >= 500 || response.ok ? "unknown" : "failed",
        typeof data?.error === "string" ? data.error.slice(0, 500) : "The server did not confirm membership removal.");
    } catch { update("unknown"); }
    finally { if (routineUpdateRequest.current === controller) { routineUpdateRequest.current = null; setSavingRoutine(null); } }
  };
  const removeFamMemberFromAssistant = async (message: Message) => {
    const proposal = message.famMemberRemoval;
    if (!proposal || proposal.status || savingRoutine || routineUpdateRequest.current) return;
    if (!window.confirm(`Remove ${proposal.memberName} from “${proposal.famName}”? They will need a new invitation to rejoin.`)) return;
    const pending: Message = { ...message, famMemberRemoval: { ...proposal, status: "unknown", error: "Check the Fam screen before trying again." } };
    try {
      const next = persistPendingChatMessage(localStorage, storageKey, sessionsRef.current, sessionId, message, pending);
      sessionsRef.current = next; setSessionsState(next);
    } catch {
      setChatNotice("Could not save this action on this device. Nothing was sent.");
      return;
    }
    const controller = new AbortController();
    routineUpdateRequest.current = controller;
    setSavingRoutine(proposal.famId);
    const update = (status: "removed" | "unknown" | "failed", error?: string) => {
      if (!controller.signal.aborted) setMessages(previous => previous.map(item => item === pending ? { ...item, famMemberRemoval: { ...proposal, status, error } } : item));
    };
    try {
      const response = await fetch(`/api/fam/${encodeURIComponent(proposal.famId)}/kick`, { method: "POST", signal: controller.signal,
        headers: { "Content-Type": "application/json", "X-Karma-Account": userId }, body: JSON.stringify({ userId: proposal.memberId }) });
      const data = jsonObject(await response.json().catch(() => null));
      if (controller.signal.aborted) return;
      if (response.ok && data?.success === true) {
        update("removed");
        window.dispatchEvent(new CustomEvent("karma:shared-state-invalidated", { detail: { kinds: ["Fam", "FamMembership"] } }));
      } else update(response.status >= 500 || response.ok ? "unknown" : "failed",
        typeof data?.error === "string" ? data.error.slice(0, 500) : "The server did not confirm membership removal.");
    } catch { update("unknown"); }
    finally { if (routineUpdateRequest.current === controller) { routineUpdateRequest.current = null; setSavingRoutine(null); } }
  };
  const sendFamInvite = async (message: Message) => {
    const proposal = message.famInvite;
    if (!proposal || proposal.status || sendingFamInvite) return;
    const key = `${proposal.famId}:${proposal.username}`;
    setSendingFamInvite(key);
    try {
      const response = await fetch("/api/fam/invite", { method: "POST",
        headers: { "Content-Type": "application/json", "X-Karma-Account": userId },
        body: JSON.stringify({ famId: proposal.famId, username: proposal.username }) });
      const data = jsonObject(await response.json().catch(() => null));
      if (!response.ok || data?.success !== true || !jsonObject(data.invite)) {
        const error = typeof data?.error === "string" ? data.error : "The invitation could not be created.";
        setMessages(previous => previous.map(item => item === message ? {
          ...item, famInvite: { ...proposal, status: "failed" }, text: `${item.text}\n${error}`,
        } : item));
        return;
      }
      setMessages(previous => previous.map(item => item === message ? {
        ...item, famInvite: { ...proposal, status: "sent" },
        text: `${item.text}\nInvite sent to @${proposal.username} for ${proposal.famName}. They need to accept it.`,
      } : item));
    } catch {
      setMessages(previous => previous.map(item => item === message ? {
        ...item, famInvite: { ...proposal, status: "unknown" },
        text: `${item.text}\nI couldn’t verify whether Karma created the invite. Check this Fam’s invitations before retrying.`,
      } : item));
    } finally { setSendingFamInvite(null); }
  };
  const submitFamGoal = async (message: Message) => {
    const proposal = message.famGoal;
    if (!proposal || proposal.status || sendingFamGoal) return;
    const key = `${proposal.famId}:${proposal.description}`;
    setSendingFamGoal(key);
    try {
      const response = await fetch(`/api/fam/${encodeURIComponent(proposal.famId)}/goals`, { method: "POST",
        headers: { "Content-Type": "application/json", "X-Karma-Account": userId },
        body: JSON.stringify({ description: proposal.description, targetValue: proposal.targetValue }) });
      const data = jsonObject(await response.json().catch(() => null));
      if (response.status >= 500) {
        setMessages(previous => previous.map(item => item === message ? {
          ...item, famGoal: { ...proposal, status: "unknown" },
          text: `${item.text}\nThe server did not confirm the outcome. Check Fam goals before retrying.`,
        } : item));
        return;
      }
      if (!response.ok || data?.success !== true || !jsonObject(data.goal)) {
        const error = typeof data?.error === "string" ? data.error : "The Fam goal proposal could not be submitted.";
        setMessages(previous => previous.map(item => item === message ? {
          ...item, famGoal: { ...proposal, status: "failed" }, text: `${item.text}\n${error}`,
        } : item));
        return;
      }
      setMessages(previous => previous.map(item => item === message ? {
        ...item, famGoal: { ...proposal, status: "submitted" },
        text: `${item.text}\nProposed “${proposal.description}” to ${proposal.famName}. Fam members still need to vote.`,
      } : item));
    } catch {
      setMessages(previous => previous.map(item => item === message ? {
        ...item, famGoal: { ...proposal, status: "unknown" },
        text: `${item.text}\nI couldn’t verify whether the goal proposal was submitted. Check Fam goals before retrying.`,
      } : item));
    } finally { setSendingFamGoal(null); }
  };
  const submitFamGoalVote = async (message: Message) => {
    const proposal = message.famGoalVote;
    if (!proposal || proposal.status || sendingFamGoalVote) return;
    setSendingFamGoalVote(proposal.goalId);
    try {
      const response = await fetch(`/api/fam/goals/${encodeURIComponent(proposal.goalId)}/vote`, { method: "POST",
        headers: { "Content-Type": "application/json", "X-Karma-Account": userId },
        body: JSON.stringify({ approve: proposal.approve }) });
      const data = jsonObject(await response.json().catch(() => null));
      if (response.status >= 500) {
        setMessages(previous => previous.map(item => item === message ? {
          ...item, famGoalVote: { ...proposal, status: "unknown" },
          text: `${item.text}\nThe server did not confirm the vote outcome. Check Fam goals before retrying.`,
        } : item));
        return;
      }
      if (!response.ok || data?.success !== true || typeof data.activated !== "boolean") {
        const error = typeof data?.error === "string" ? data.error : "The Fam goal vote could not be confirmed.";
        setMessages(previous => previous.map(item => item === message ? {
          ...item, famGoalVote: { ...proposal, status: "failed" }, text: `${item.text}\n${error}`,
        } : item));
        return;
      }
      const activated = data.activated;
      setMessages(previous => previous.map(item => item === message ? {
        ...item, famGoalVote: { ...proposal, status: "submitted", activated },
        text: `${item.text}\nYour ${proposal.approve ? "approval" : "opposition"} vote was recorded${activated ? "; the Fam goal is now active" : ""}.`,
      } : item));
    } catch {
      setMessages(previous => previous.map(item => item === message ? {
        ...item, famGoalVote: { ...proposal, status: "unknown" },
        text: `${item.text}\nI couldn’t verify the vote. Check this goal in Fam before retrying.`,
      } : item));
    } finally { setSendingFamGoalVote(null); }
  };
  const contributeToFamGoal = async (message: Message) => {
    const proposal = message.famGoalContribution;
    if (!proposal || (proposal.status && proposal.status !== "unknown") || sendingFamContribution) return;
    const key = `goal:${proposal.goalId}`;
    setSendingFamContribution(key);
    try {
      const response = await fetch(`/api/fam/goals/${encodeURIComponent(proposal.goalId)}/contribute`, {
        method: "POST", headers: { "Content-Type": "application/json", "X-Karma-Account": userId },
        body: JSON.stringify({ amount: proposal.amount, operationId: proposal.operationId }),
      });
      const data = jsonObject(await response.json().catch(() => null));
      if (response.status >= 500) {
        setMessages(previous => previous.map(item => item === message ? {
          ...item, famGoalContribution: { ...proposal, status: "unknown" },
          text: `${item.text}\nThe server did not confirm the contribution. Check Fam goals before retrying.`,
        } : item));
        return;
      }
      if (!response.ok || data?.success !== true || typeof data.currentValue !== "number" || typeof data.completed !== "boolean") {
        const error = typeof data?.error === "string" ? data.error : "The Fam goal contribution could not be confirmed.";
        setMessages(previous => previous.map(item => item === message ? {
          ...item, famGoalContribution: { ...proposal, status: "failed" }, text: `${item.text}\n${error}`,
        } : item));
        return;
      }
      setMessages(previous => previous.map(item => item === message ? {
        ...item, famGoalContribution: { ...proposal, status: "submitted", completed: data.completed === true },
        text: `${item.text}\nAdded ${proposal.amount} to “${proposal.description}” in ${proposal.famName}; progress is ${data.currentValue}/${proposal.targetValue}${data.completed === true ? " and the goal is complete" : ""}.`,
      } : item));
    } catch {
      setMessages(previous => previous.map(item => item === message ? {
        ...item, famGoalContribution: { ...proposal, status: "unknown" },
        text: `${item.text}\nI couldn’t verify the contribution. Check Fam goals before retrying.`,
      } : item));
    } finally { setSendingFamContribution(null); }
  };
  const contributeToFamChallenge = async (message: Message) => {
    const proposal = message.famChallengeContribution;
    if (!proposal || (proposal.status && proposal.status !== "unknown") || sendingFamContribution) return;
    const key = `challenge:${proposal.challengeId}`;
    setSendingFamContribution(key);
    try {
      const response = await fetch(`/api/fam/challenges/${encodeURIComponent(proposal.challengeId)}/contribute`, {
        method: "POST", headers: { "Content-Type": "application/json", "X-Karma-Account": userId },
        body: JSON.stringify({ amount: proposal.amount, operationId: proposal.operationId }),
      });
      const data = jsonObject(await response.json().catch(() => null));
      if (response.status >= 500) {
        setMessages(previous => previous.map(item => item === message ? {
          ...item, famChallengeContribution: { ...proposal, status: "unknown" },
          text: `${item.text}\nThe server did not confirm the challenge contribution. Check Fam challenges before retrying.`,
        } : item));
        return;
      }
      if (!response.ok || data?.success !== true || typeof data.challengerProgress !== "number" ||
          typeof data.opponentProgress !== "number" || !(typeof data.winnerId === "string" || data.winnerId === null)) {
        const error = typeof data?.error === "string" ? data.error : "The Fam challenge contribution could not be confirmed.";
        setMessages(previous => previous.map(item => item === message ? {
          ...item, famChallengeContribution: { ...proposal, status: "failed" }, text: `${item.text}\n${error}`,
        } : item));
        return;
      }
      const completed = data.winnerId !== null;
      const userProgress = proposal.userIsChallenger ? data.challengerProgress : data.opponentProgress;
      const otherProgress = proposal.userIsChallenger ? data.opponentProgress : data.challengerProgress;
      setMessages(previous => previous.map(item => item === message ? {
        ...item, famChallengeContribution: { ...proposal, status: "submitted", completed },
        text: `${item.text}\nAdded ${proposal.amount} to your ${proposal.metric} progress in ${proposal.famName}.${completed ? " The challenge is complete." : ` Progress: you ${userProgress}/${proposal.target}, other member ${otherProgress}/${proposal.target}.`}`,
      } : item));
    } catch {
      setMessages(previous => previous.map(item => item === message ? {
        ...item, famChallengeContribution: { ...proposal, status: "unknown" },
        text: `${item.text}\nI couldn’t verify the challenge contribution. Check Fam before retrying.`,
      } : item));
    } finally { setSendingFamContribution(null); }
  };
  const sendFamChallenge = async (message: Message) => {
    const proposal = message.famChallenge;
    if (!proposal || proposal.status || sendingFamChallenge) return;
    const key = `${proposal.famId}:${proposal.opponentId}`;
    setSendingFamChallenge(key);
    try {
      const response = await fetch(`/api/fam/${encodeURIComponent(proposal.famId)}/challenges`, { method: "POST",
        headers: { "Content-Type": "application/json", "X-Karma-Account": userId },
        body: JSON.stringify({ opponentId: proposal.opponentId, metric: proposal.metric, target: proposal.target }) });
      const data = jsonObject(await response.json().catch(() => null));
      if (response.status >= 500) {
        setMessages(previous => previous.map(item => item === message ? {
          ...item, famChallenge: { ...proposal, status: "unknown" },
          text: `${item.text}\nThe server did not confirm whether the challenge was sent. Check Fam challenges before retrying.`,
        } : item));
        return;
      }
      if (!response.ok || data?.success !== true || !jsonObject(data.challenge)) {
        const error = typeof data?.error === "string" ? data.error : "The Fam challenge could not be sent.";
        setMessages(previous => previous.map(item => item === message ? {
          ...item, famChallenge: { ...proposal, status: "failed" }, text: `${item.text}\n${error}`,
        } : item));
        return;
      }
      setMessages(previous => previous.map(item => item === message ? {
        ...item, famChallenge: { ...proposal, status: "sent" },
        text: `${item.text}\nChallenge sent to ${proposal.opponentName} in ${proposal.famName}; they can accept or decline it.`,
      } : item));
    } catch {
      setMessages(previous => previous.map(item => item === message ? {
        ...item, famChallenge: { ...proposal, status: "unknown" },
        text: `${item.text}\nI couldn’t verify whether the challenge was sent. Check Fam challenges before retrying.`,
      } : item));
    } finally { setSendingFamChallenge(null); }
  };
  const respondToFamChallenge = async (message: Message) => {
    const proposal = message.famChallengeResponse;
    if (!proposal || proposal.status || respondingFamChallenge) return;
    setRespondingFamChallenge(proposal.challengeId);
    try {
      const response = await fetch(`/api/fam/challenges/${encodeURIComponent(proposal.challengeId)}/respond`, {
        method: "POST", headers: { "Content-Type": "application/json", "X-Karma-Account": userId },
        body: JSON.stringify({ action: proposal.action }),
      });
      const data = jsonObject(await response.json().catch(() => null));
      if (response.status >= 500) {
        setMessages(previous => previous.map(item => item === message ? { ...item,
          famChallengeResponse: { ...proposal, status: "unknown" },
          text: `${item.text}\nThe server did not confirm your response. Check the challenge in Fam before trying again.`,
        } : item));
        return;
      }
      if (!response.ok || data?.success !== true) {
        const error = typeof data?.error === "string" ? data.error : "The challenge response could not be confirmed.";
        setMessages(previous => previous.map(item => item === message ? { ...item,
          famChallengeResponse: { ...proposal, status: "failed" }, text: `${item.text}\n${error}`,
        } : item));
        return;
      }
      setMessages(previous => previous.map(item => item === message ? { ...item,
        famChallengeResponse: { ...proposal, status: "resolved" },
        text: `${item.text}\nYou ${proposal.action === "accept" ? "accepted" : "declined"} ${proposal.challengerName}’s challenge.`,
      } : item));
    } catch {
      setMessages(previous => previous.map(item => item === message ? { ...item,
        famChallengeResponse: { ...proposal, status: "unknown" },
        text: `${item.text}\nI couldn’t verify your response. Check the challenge in Fam before trying again.`,
      } : item));
    } finally { setRespondingFamChallenge(null); }
  };
  const runRoutine = async (message: Message) => {
    const proposal = message.routineRun;
    if (!proposal || proposal.status === "COMPLETED" || runningRoutine) return;
    if (proposal.status === "WAITING_DEVICE" && proposal.runId &&
        !window.confirm("Continue the pending device action for this routine?")) return;
    const requestId = proposal.requestId ?? crypto.randomUUID();
    const runKey = `${proposal.id}:${requestId}`;
    const pending: Message = { ...message, routineRun: { ...proposal, requestId, error: "Check this run before starting another." } };
    try {
      const next = persistPendingChatMessage(localStorage, storageKey, sessionsRef.current, sessionId, message, pending);
      sessionsRef.current = next; setSessionsState(next);
    } catch {
      setChatNotice("Could not save this run on this device. Nothing was sent.");
      return;
    }
    setRunningRoutine(runKey);
    try {
      const data = await runRoutineWithDeviceActions(userId, proposal.id, { confirmed: true, expectedVersion: proposal.version, requestId,
          ...(proposal.requestId && !proposal.runId ? { checkOnly: true } : {}),
          ...(proposal.runId && ["FAILED", "PARTIALLY_COMMITTED", "AWAITING_APPROVAL"].includes(proposal.status ?? "")
            ? { resumeRunId: proposal.runId, resumeConfirmed: true } : {}) });
      const status = data.status;
      const pendingApprovals = Array.isArray(data.results) ? data.results.flatMap((value: unknown) => {
        const row = jsonObject(value); const result = jsonObject(row?.result);
        return typeof result?.approvalId === "string" && Array.isArray(result.changes)
          ? [{ approvalId: result.approvalId, changes: result.changes as Approval["changes"] }] : [];
      }) : [];
      setMessages(previous => previous.map(item => item === message || (item.routineRun?.id === proposal.id && item.routineRun.requestId === requestId)
        ? { ...item, workflowId: typeof data.workflowId === "string" ? data.workflowId : item.workflowId,
          workflowStatus: status, approvals: pendingApprovals.length ? [ ...(item.approvals ?? []), ...pendingApprovals ] : item.approvals,
          routineRun: { ...proposal, requestId, runId: typeof data.runId === "string" ? data.runId : proposal.runId, status, error: typeof data.error === "string" ? data.error : undefined } } : item));
      if (status === "COMPLETED") await reconcile();
    } catch (error) {
      setMessages(previous => previous.map(item => item === message || (item.routineRun?.id === proposal.id && item.routineRun.requestId === requestId)
        ? { ...item, routineRun: { ...proposal, requestId, error: error instanceof Error ? error.message : "Routine run status is unknown. Retry to reconcile." } } : item));
    } finally { setRunningRoutine(null); }
  };
  const deleteRoutineFromAssistant = async (message: Message, checkOnly = false) => {
    const proposal = message.routineDelete;
    if (!proposal || routineUpdateRequest.current || deletingRoutine || proposal.status === "deleted" || proposal.status === "stale") return;
    if (!checkOnly && !window.confirm(`Delete “${proposal.name}”? Its saved run history will remain.`)) return;
    let pending = message;
    if (!checkOnly) {
      pending = { ...message, routineDelete: { ...proposal, status: "unknown", error: "Check status before trying again." } };
      try {
        const next = persistPendingChatMessage(localStorage, storageKey, sessionsRef.current, sessionId, message, pending);
        sessionsRef.current = next; setSessionsState(next);
      } catch {
        setChatNotice("Could not save this action on this device. Nothing was sent.");
        return;
      }
    }
    const controller = new AbortController(); routineUpdateRequest.current = controller;
    setDeletingRoutine(proposal.id);
    try {
      const response = await fetch(checkOnly ? `/api/assistant/routines?id=${encodeURIComponent(proposal.id)}` : "/api/assistant/routines", { method: checkOnly ? "GET" : "DELETE", cache: "no-store", signal: controller.signal,
        headers: { "Content-Type": "application/json", "X-Karma-Account": userId },
        ...(!checkOnly ? { body: JSON.stringify({ id: proposal.id, expectedVersion: proposal.version, confirmed: true }) } : {}) });
      const data = await response.json().catch(() => null);
      if (controller.signal.aborted) return;
      if (!response.ok) {
        const error = typeof data?.error === "string" ? data.error : "The routine deletion could not be confirmed.";
        const deleteStatus = response.status === 409 || response.status === 404 ? "stale" : response.status >= 500 ? "unknown" : "failed";
        setMessages(previous => previous.map(item => item === pending ? { ...item,
          routineDelete: { ...proposal, status: deleteStatus, error },
          text: `${item.text}\n${deleteStatus === "unknown" ? "The server could not confirm whether deletion applied. Check the routine status before retrying." : error}` } : item));
        return;
      }
      const payload = jsonObject(data);
      if (!checkOnly) {
        if (payload?.deleted !== true) throw new Error("The server did not return a deletion receipt. Check status before retrying.");
        setMessages(previous => previous.map(item => item === pending ? { ...item,
          routineDelete: { ...proposal, status: "deleted", error: undefined },
          text: `${item.text}\nRemoved “${proposal.name}”. Its saved run history was retained.` } : item));
        window.dispatchEvent(new CustomEvent("karma:shared-state-invalidated", { detail: { kinds: ["AssistantRoutine"] } }));
        return;
      }
      const status = routineDeletionStatus(payload, proposal);
      if (status === "unknown") throw new Error("The routine status could not be verified. Check again before retrying.");
      if (status === "absent") {
        setMessages(previous => previous.map(item => item === pending ? { ...item,
          routineDelete: { ...proposal, status: "absent", error: undefined },
          text: `${item.text}\nThe routine is no longer active in this account; this request did not confirm its deletion.` } : item));
      } else if (status === "unchanged") {
        setMessages(previous => previous.map(item => item === pending ? { ...item,
          routineDelete: { ...proposal, status: "preview", error: undefined },
          text: `${item.text}\nThe routine is still active. Review the current version and confirm deletion again if you still want to remove it.` } : item));
      } else {
        setMessages(previous => previous.map(item => item === pending ? { ...item,
          routineDelete: { ...proposal, status: "stale", error: "The routine changed since this preview. Ask me to prepare a fresh deletion preview." },
          text: `${item.text}\nThe routine changed since this preview. Ask me to prepare a fresh deletion preview.` } : item));
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      setMessages(previous => previous.map(item => item === pending ? { ...item,
        routineDelete: { ...proposal, status: checkOnly ? "unknown" : "unknown", error: error instanceof Error ? error.message : "Deletion outcome is unknown. Check status before retrying." },
        text: `${item.text}\nDeletion outcome is unknown. Check status before retrying; it was not automatically repeated.` } : item));
    } finally { if (routineUpdateRequest.current === controller) { routineUpdateRequest.current = null; setDeletingRoutine(null); } }
  };
  const deleteProactiveRuleFromAssistant = async (message: Message, checkOnly = false) => {
    const proposal = message.proactiveRuleDelete;
    if (!proposal || routineUpdateRequest.current || deletingRule || proposal.status === "deleted" || proposal.status === "stale") return;
    if (!checkOnly && !window.confirm(`Delete notification rule “${proposal.name}”? Its event history will remain.`)) return;
    let pending = message;
    if (!checkOnly) {
      pending = { ...message, proactiveRuleDelete: { ...proposal, status: "unknown", error: "Check status before trying again." } };
      try {
        const next = persistPendingChatMessage(localStorage, storageKey, sessionsRef.current, sessionId, message, pending);
        sessionsRef.current = next; setSessionsState(next);
      } catch {
        setChatNotice("Could not save this action on this device. Nothing was sent.");
        return;
      }
    }
    const controller = new AbortController(); routineUpdateRequest.current = controller;
    setDeletingRule(proposal.id);
    try {
      const response = await fetch("/api/assistant/rules", { method: checkOnly ? "GET" : "DELETE", cache: "no-store", signal: controller.signal,
        headers: { "Content-Type": "application/json", "X-Karma-Account": userId },
        ...(!checkOnly ? { body: JSON.stringify({ id: proposal.id, expectedVersion: proposal.version, confirmed: true }) } : {}) });
      const data = await response.json().catch(() => null);
      if (controller.signal.aborted) return;
      if (!response.ok) {
        const error = typeof data?.error === "string" ? data.error : "Notification rule deletion could not be confirmed.";
        const status = response.status === 409 || response.status === 404 ? "stale" : response.status >= 500 ? "unknown" : "failed";
        setMessages(previous => previous.map(item => item === pending ? { ...item,
          proactiveRuleDelete: { ...proposal, status, error },
          text: `${item.text}\n${status === "unknown" ? "The server could not confirm whether removal applied. Check rule status before retrying." : error}` } : item));
        return;
      }
      if (!checkOnly) {
        if (jsonObject(data)?.deleted !== true) throw new Error("The server did not return a deletion receipt. Check status before retrying.");
        setMessages(previous => previous.map(item => item === pending ? { ...item,
          proactiveRuleDelete: { ...proposal, status: "deleted", error: undefined },
          text: `${item.text}\nRemoved notification rule “${proposal.name}”. Its event history was retained.` } : item));
        window.dispatchEvent(new CustomEvent("karma:shared-state-invalidated", { detail: { kinds: ["AssistantRule"] } }));
        return;
      }
      const rules = jsonObject(data)?.rules;
      if (!Array.isArray(rules)) throw new Error("Notification rule status could not be verified.");
      const current = rules.map(jsonObject).find(row => row?.id === proposal.id);
      const status = !current ? "absent" : current.version === proposal.version ? "preview" : "stale";
      const text = status === "absent" ? "The notification rule is no longer active in this account; this request did not confirm its deletion."
        : status === "preview" ? "The notification rule is still active. Review and confirm removal again if you still want to delete it."
          : "The notification rule changed since this preview. Ask me to prepare a fresh deletion preview.";
      setMessages(previous => previous.map(item => item === pending ? { ...item,
        proactiveRuleDelete: { ...proposal, status, error: status === "stale" ? text : undefined }, text: `${item.text}\n${text}` } : item));
    } catch (error) {
      if (controller.signal.aborted) return;
      setMessages(previous => previous.map(item => item === pending ? { ...item,
        proactiveRuleDelete: { ...proposal, status: "unknown", error: error instanceof Error ? error.message : "Deletion outcome is unknown. Check status before retrying." },
        text: `${item.text}\nDeletion outcome is unknown. Check status before retrying; it was not automatically repeated.` } : item));
    } finally { if (routineUpdateRequest.current === controller) { routineUpdateRequest.current = null; setDeletingRule(null); } }
  };
  const saveProactiveRuleUpdate = async (message: Message, checkOnly = false) => {
    const proposal = message.proactiveRuleUpdate;
    if (!proposal || routineUpdateRequest.current || savingRoutine || proposal.status === "saved" || proposal.status === "stale") return;
    if (!checkOnly && (proposal.status === "unknown" || !window.confirm(`Save the reviewed changes to “${proposal.name}”?`))) return;
    let pending = message;
    if (!checkOnly) {
      pending = { ...message, proactiveRuleUpdate: { ...proposal, status: "unknown", error: "Check status before trying again." } };
      try {
        const next = persistPendingChatMessage(localStorage, storageKey, sessionsRef.current, sessionId, message, pending);
        sessionsRef.current = next; setSessionsState(next);
      } catch { setChatNotice("Could not save this action on this device. Nothing was sent."); return; }
    }
    const controller = new AbortController(); routineUpdateRequest.current = controller;
    setSavingRoutine(proposal.id);
    const update = (status: ProactiveRuleUpdateProposal["status"], error?: string) => {
      if (!controller.signal.aborted) setMessages(previous => previous.map(item => item === pending
        ? { ...item, proactiveRuleUpdate: { ...proposal, status, error } } : item));
    };
    try {
      const response = await fetch(checkOnly ? `/api/assistant/rules?id=${encodeURIComponent(proposal.id)}` : "/api/assistant/rules", {
        method: checkOnly ? "GET" : "PUT", cache: "no-store", signal: controller.signal,
        headers: { "Content-Type": "application/json", "X-Karma-Account": userId },
        ...(!checkOnly ? { body: JSON.stringify({ id: proposal.id, expectedVersion: proposal.version,
          definition: proposal.proposed, confirmed: true }) } : {}),
      });
      const data = jsonObject(await response.json().catch(() => null));
      if (controller.signal.aborted) return;
      if (!response.ok) {
        const status = response.status === 404 || response.status === 409 ? "stale" : response.status >= 500 || checkOnly ? "unknown" : "failed";
        update(status, typeof data?.error === "string" ? data.error : "The rule change could not be confirmed.");
        return;
      }
      if (checkOnly && data?.rule === null) {
        update("stale", "The notification rule is no longer active. Request a fresh preview before saving.");
        return;
      }
      const row = jsonObject(data?.rule);
      if (!row) { update(checkOnly ? "unknown" : "unknown", "The saved rule could not be verified. Check status before retrying."); return; }
      const actual: AssistantRuleDefinition = { name: String(row.name ?? ""), triggerType: row.triggerType as AssistantRuleDefinition["triggerType"],
        notificationTitle: String(row.notificationTitle ?? ""), notificationBody: String(row.notificationBody ?? ""), timeZone: String(row.timeZone ?? ""),
        triggerTime: typeof row.triggerTime === "string" ? row.triggerTime : null,
        weekdays: Array.isArray(row.weekdays) ? row.weekdays.map(Number) : [],
        quietHoursStart: typeof row.quietHoursStart === "string" ? row.quietHoursStart : null,
        quietHoursEnd: typeof row.quietHoursEnd === "string" ? row.quietHoursEnd : null,
        maxPerDay: Number(row.maxPerDay), expiresAt: typeof row.expiresAt === "string" ? new Date(row.expiresAt).toISOString() : null };
      const same = JSON.stringify(actual) === JSON.stringify(proposal.proposed);
      if (Number(row.version) === proposal.version + 1 && same) {
        update("saved");
        window.dispatchEvent(new CustomEvent("karma:shared-state-invalidated", { detail: { kinds: ["AssistantRule"] } }));
      } else if (Number(row.version) === proposal.version && !checkOnly) {
        update("unknown", "The server returned the old rule version. Check status before retrying.");
      } else if (Number(row.version) === proposal.version && checkOnly) {
        update("preview", "The original rule is still active. Review and confirm again to save.");
      } else update("stale", "The rule changed since this preview. Request a fresh preview before saving.");
    } catch {
      update("unknown", "The outcome is unknown. Check status before retrying; the change was not automatically repeated.");
    } finally { if (routineUpdateRequest.current === controller) { routineUpdateRequest.current = null; setSavingRoutine(null); } }
  };
  const saveProactiveRuleCreate = async (message: Message, checkOnly = false) => {
    const proposal = message.proactiveRuleCreate;
    if (!proposal || routineUpdateRequest.current || savingRoutine || proposal.status === "saved" || proposal.status === "failed") return;
    if (checkOnly && !proposal.operationId) return;
    if (!checkOnly && (proposal.status === "unknown" || !window.confirm(`Save notification rule “${proposal.definition.name}”?`))) return;
    const operationId = proposal.operationId ?? crypto.randomUUID();
    let pending = message;
    if (!checkOnly) {
      pending = { ...message, proactiveRuleCreate: { ...proposal, operationId, status: "unknown", error: "Check save status before trying again." } };
      try {
        const next = persistPendingChatMessage(localStorage, storageKey, sessionsRef.current, sessionId, message, pending);
        sessionsRef.current = next; setSessionsState(next);
      } catch { setChatNotice("Could not save this action on this device. Nothing was sent."); return; }
    }
    const controller = new AbortController(); routineUpdateRequest.current = controller;
    setSavingRoutine(operationId);
    const update = (status: ProactiveRuleCreateProposal["status"], error?: string, savedName?: string) => {
      if (!controller.signal.aborted) setMessages(previous => previous.map(item => item === pending ? { ...item,
        proactiveRuleCreate: { ...proposal, operationId, status, error },
        ...(savedName ? { text: `${item.text}\nSaved notification rule “${savedName}”. Android scheduling and notification delivery are not confirmed.` } : {}),
      } : item));
    };
    try {
      const response = await fetch("/api/assistant/rules", { method: "POST", cache: "no-store", signal: controller.signal,
        headers: { "Content-Type": "application/json", "X-Karma-Account": userId },
        body: JSON.stringify({ definition: proposal.definition, confirmed: true, operationId, requestId: message.requestId ?? operationId }),
      });
      const data = jsonObject(await response.json().catch(() => null));
      if (controller.signal.aborted) return;
      if (!response.ok) {
        update(response.status >= 500 ? "unknown" : "failed", typeof data?.error === "string" ? data.error : "The rule save could not be confirmed.");
        return;
      }
      const row = jsonObject(data?.rule);
      if (!row || typeof row.id !== "string" || !row.id || !Number.isSafeInteger(row.version) || Number(row.version) < 1) {
        update("unknown", "The saved rule receipt was incomplete. Check save status before retrying.");
        return;
      }
      const actual: AssistantRuleDefinition = { name: String(row.name ?? ""), triggerType: row.triggerType as AssistantRuleDefinition["triggerType"],
        notificationTitle: String(row.notificationTitle ?? ""), notificationBody: String(row.notificationBody ?? ""), timeZone: String(row.timeZone ?? ""),
        triggerTime: typeof row.triggerTime === "string" ? row.triggerTime : null,
        weekdays: Array.isArray(row.weekdays) ? row.weekdays.map(Number) : [],
        quietHoursStart: typeof row.quietHoursStart === "string" ? row.quietHoursStart : null,
        quietHoursEnd: typeof row.quietHoursEnd === "string" ? row.quietHoursEnd : null,
        maxPerDay: Number(row.maxPerDay),
        expiresAt: typeof row.expiresAt === "string" && Number.isFinite(Date.parse(row.expiresAt)) ? new Date(row.expiresAt).toISOString() : null };
      if (JSON.stringify(actual) !== JSON.stringify(proposal.definition)) {
        update("unknown", "The server receipt did not match the proposed rule. Check save status before retrying.");
        return;
      }
      update("saved", undefined, proposal.definition.name);
      window.dispatchEvent(new CustomEvent("karma:shared-state-invalidated", { detail: { kinds: ["AssistantRule"] } }));
    } catch {
      update("unknown", "The outcome is unknown. Check save status before retrying; Karma will reuse the same idempotency key.");
    } finally { if (routineUpdateRequest.current === controller) { routineUpdateRequest.current = null; setSavingRoutine(null); } }
  };
  const checkWorkflowStatus = async (message: Message) => {
    if (!message.requestId) return;
    const workflow = await fetchAssistantWorkflow(userId, message.requestId);
    if (!workflow || typeof workflow.status !== "string") {
      setMessages(previous => previous.map(item => item === message ? { ...item, text: `${item.text}\nI could not retrieve the saved action status. Check your connection and try again.` } : item));
      return;
    }
    const steps = Array.isArray(workflow.steps) ? workflow.steps.flatMap(value => {
      const step = jsonObject(value);
      return typeof step?.capabilityId === "string" && typeof step.state === "string"
        ? [`${step.capabilityId.replace(/^assistant\.tool\./, "").replaceAll("_", " ")} (${step.state.toLowerCase().replaceAll("_", " ")})`] : [];
    }) : [];
    const names = Array.isArray(workflow.operations) ? workflow.operations.flatMap(operation => {
      const row = jsonObject(operation);
      return typeof row?.tool === "string" ? [row.tool.replaceAll("_", " ")] : [];
    }) : [];
    const recorded = steps.length ? steps : names;
    const detail = recorded.length ? ` Recorded steps: ${recorded.join(", ")}.` : " No task action receipt is recorded.";
    const approvals = Array.isArray(workflow.approvals) ? workflow.approvals.flatMap(value => {
      const row = jsonObject(value);
      return typeof row?.approvalId === "string" && Array.isArray(row.changes)
        ? [{ approvalId: row.approvalId, changes: row.changes as Approval["changes"] }] : [];
    }) : [];
    setMessages(previous => previous.map(item => item === message ? { ...item, workflowId: typeof workflow.workflowId === "string" ? workflow.workflowId : item.workflowId,
      workflowStatus: workflow.status as string, outcomeUnknown: describeAssistantDelivery({workflowId: "", status: workflow.status as string, issue: null}).uncertain,
      approvals: ["AWAITING_APPROVAL", "PARTIALLY_COMMITTED"].includes(String(workflow.status)) && approvals.length ? approvals : item.approvals?.map(approval => approval.applied ? approval : { ...approval, stale: true }),
      text: `${item.text}\nSaved workflow status: ${String(workflow.status).toLowerCase().replaceAll("_", " ")}.${detail}` } : item));
  };
  const [open, setOpen] = useState(false);
  const [compactClosing, setCompactClosing] = useState(false);
  const compactClosingRef = useRef(false);
  useEffect(() => { if (openRequest > 0) setOpen(true); }, [openRequest]);
  const [voiceState, setVoiceState] = useState<VoiceState>("idle");
  const [liveTranscript, setLiveTranscript] = useState("");
  const liveTranscriptRef = useRef("");
  const [speechPaused, setSpeechPaused] = useState(false);
  const [onlineAI, setOnlineAI] = useState(false);
  const plannerMode = useRef<{accountId: string; v2: boolean} | null>(null);
  const pendingClarification = useRef<ClientClarification | null>(null);
  useEffect(() => {
    plannerMode.current = null;
    pendingClarification.current = null;
    return () => { plannerMode.current = null; pendingClarification.current = null; };
  }, [userId]);
  const receiveConnectionState = useCallback((enabled: boolean, v2PlannerEnabled?: boolean) => {
    setOnlineAI(enabled);
    if (!enabled) pendingClarification.current = null;
    plannerMode.current = typeof v2PlannerEnabled === "boolean" ? {accountId: userId, v2: v2PlannerEnabled} : null;
  }, [userId]);
  const [onlineAIError, setOnlineAIError] = useState("");
  const [diagnosticsEnabled, setDiagnosticsEnabled] = useState(false);
  const [diagnosticsAccountId, setDiagnosticsAccountId] = useState(userId);
  const [diagnosticEvents, setDiagnosticEvents] = useState<SkarDiagnosticEvent[]>([]);
  const [nativeDiagnosticEvents, setNativeDiagnosticEvents] = useState<NativeDiagnosticEvent[]>([]);
  const [nativeDiagnosticStatus, setNativeDiagnosticStatus] = useState<NativeDiagnosticStatus | null>(null);
  const [diagnosticConsentChanging, setDiagnosticConsentChanging] = useState(false);
  const [diagnosticSyncState, setDiagnosticSyncState] = useState<string | null>(null);
  const [diagnosticExportNotice, setDiagnosticExportNotice] = useState("");
  const diagnosticCopyBusy = useRef(false);
  const [diagnosticCopyPending, setDiagnosticCopyPending] = useState(false);
  const [lastWakeOutcome, setLastWakeOutcome] = useState("not observed");
  const [lastRecognitionFailure, setLastRecognitionFailure] = useState<string | null>(null);
  const pendingWakeCorrelationId = useRef<string | null>(null);
  const diagnostics = (() => {
    try { return typeof window !== "undefined" && userId ? createSkarDiagnostics(window.localStorage, userId) : null; }
    catch { return null; }
  })();
  const logDiagnostic = (event: Omit<SkarDiagnosticEvent, "at">) => {
    if (!diagnosticsEnabled || diagnosticsAccountId !== userId || !diagnostics ||
      (embedded && supportsAssistantNotification() && getActiveOfflineUserId() !== userId)) return;
    try {
      diagnostics.record(event);
      setDiagnosticEvents(diagnostics.read());
    } catch { /* Diagnostic storage failure must not interrupt assistant behavior. */ }
  };
  useEffect(() => {
    setDiagnosticsEnabled(false);
    setDiagnosticEvents([]);
    setNativeDiagnosticEvents([]);
    setNativeDiagnosticStatus(null);
    setDiagnosticsAccountId(userId);
    setDiagnosticSyncState(null);
    setDiagnosticExportNotice("");
    setLastWakeOutcome("not observed");
    setLastRecognitionFailure(null);
    pendingWakeCorrelationId.current = null;
    try {
      const scoped = createSkarDiagnostics(window.localStorage, userId);
      setDiagnosticsEnabled(scoped.enabled());
      setDiagnosticEvents(scoped.read());
    } catch { /* Diagnostics are optional and must not affect app startup. */ }
  }, [userId]);
  const readNativeDiagnostics = async (operation: "read" | "consent" | "clear" = "read", enabled?: boolean) => {
    if (!embedded || !supportsAssistantNotification()) return { events: [], status: null, journal: null };
    const owner = { accountId: userId, sessionNonce: wakeSessionNonce };
    const result = await notificationBridge.diagnostics(owner, operation, enabled);
    if (getActiveOfflineUserId() !== userId || getWakeSessionNonce() !== wakeSessionNonce) return { events: [], status: null, journal: null };
    setNativeDiagnosticEvents(result.events);
    setNativeDiagnosticStatus(result.status);
    setNotificationVisible(result.status.conversationVisible);
    return result;
  };
  const setDiagnosticConsent = async (enabled: boolean) => {
    setDiagnosticConsentChanging(true);
    try {
      const scoped = createSkarDiagnostics(window.localStorage, userId);
      // Enable/disable the native journal first; never silently claim that native consent changed.
      await readNativeDiagnostics("consent", enabled);
      if (embedded && supportsAssistantNotification() && (getActiveOfflineUserId() !== userId || getWakeSessionNonce() !== wakeSessionNonce)) return;
      scoped.setEnabled(enabled);
      setDiagnosticsAccountId(userId);
      setDiagnosticsEnabled(enabled);
      setDiagnosticEvents(scoped.read());
    } catch { setDiagnosticExportNotice("Could not change diagnostic consent. Reopen Karma and retry."); }
    finally { setDiagnosticConsentChanging(false); }
  };
  const refreshDiagnosticStatus = async () => {
    try {
      const status = await getSyncStatus(userId);
      const lastSuccess = status.lastSyncAt ? new Date(status.lastSyncAt).toLocaleString() : "never";
      setDiagnosticSyncState(`${status.state}; ${status.pendingCount} pending; ${status.conflicts.length} conflicts; last success ${lastSuccess}; last failure ${status.lastFailureCode ?? "none"}`);
      const diagnosticCode: SkarDiagnosticCode | undefined = status.lastFailureCode === "NETWORK" ? "network" :
        status.lastFailureCode === "AUTHENTICATION" || status.lastFailureCode === "ACCESS_DENIED" ? "permission" :
          status.lastFailureCode === "TEMPORARY_SERVER" || status.lastFailureCode === "SERVER_REJECTED" ? "provider" :
            status.lastFailureCode ? "other" : undefined;
      logDiagnostic({ kind: "sync", outcome: status.lastFailureCode ? "failed" : status.state === "synced" ? "succeeded" : "pending",
        ...(diagnosticCode && { code: diagnosticCode }) });
    } catch { setDiagnosticSyncState("unavailable"); logDiagnostic({ kind: "sync", outcome: "unknown" }); }
  };
  const exportDiagnostics = async (copy = false, incremental = false) => {
    if (diagnosticCopyBusy.current || !diagnosticsEnabled || diagnosticsAccountId !== userId || !diagnostics) return;
    diagnosticCopyBusy.current = true;
    setDiagnosticCopyPending(true);
    setDiagnosticExportNotice("");
    const sameOwner = () => !embedded || !supportsAssistantNotification() || (getActiveOfflineUserId() === userId && getWakeSessionNonce() === wakeSessionNonce);
    try {
      if (!diagnostics.enabled()) return;
      const native = await readNativeDiagnostics().catch(() => ({ events: [], status: null, journal: null }));
      if (!sameOwner() || !diagnostics.enabled()) return;
      const checkpoints = readCopyCheckpoints(window.localStorage, userId);
      const app = selectDiagnosticCopy(diagnostics.snapshot(), checkpoints.application, incremental);
      const nat = native.journal ? selectDiagnosticCopy({ ...native.journal, events: native.events }, checkpoints.native, incremental) : null;
      const nativeUnavailable = embedded && supportsAssistantNotification() && !nat;
      const payload = JSON.stringify({ version: 3, exportedAt: new Date().toISOString(), mode: incremental ? "incremental" : "full",
        events: app.events, nativeEvents: nat?.events ?? [], nativeStatus: native.status,
        copy: { application: { ...app.cursor, after: app.after, missing: app.missing, reset: app.reset },
          native: nat ? { ...nat.cursor, after: nat.after, missing: nat.missing, reset: nat.reset } : null, nativeUnavailable } }, null, 2);
      if (copy) {
        await writeClipboard(payload);
        if (!sameOwner() || !diagnostics.enabled()) return;
        try {
          saveCopyCheckpoints(window.localStorage, userId, { ...checkpoints, application: app.cursor, ...(nat ? { native: nat.cursor } : {}) });
        } catch { setDiagnosticExportNotice("Log copied, but the copy checkpoint could not be saved. The next copy may repeat events."); return; }
        const warning = app.missing || nat?.missing || app.reset || nat?.reset ? " Some earlier events expired or the journal changed; see copy metadata." : "";
        setDiagnosticExportNotice(`${app.events.length} application and ${nat?.events.length ?? 0} native events copied.${nativeUnavailable ? " Native journal unavailable; its checkpoint was not advanced." : ""}${warning}`);
      } else {
        await shareChatMarkdown("# Karma safe diagnostics\n\n```json\n" + payload + "\n```\n");
        setDiagnosticExportNotice("Export opened. Choose where to share or save the log.");
      }
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") return;
      setDiagnosticExportNotice(copy ? "Could not copy the safe log." : "Could not export the safe log. Try Copy full log instead.");
    } finally { diagnosticCopyBusy.current = false; setDiagnosticCopyPending(false); }
  };
  const [followUp, setFollowUp] = useState(true);
  const [alwaysRecite, setAlwaysRecite] = useState(false);
  const [voicePreferenceChanging, setVoicePreferenceChanging] = useState(false);
  const [followUpTimeout, setFollowUpTimeout] = useState(DEFAULT_FOLLOW_UP_TIMEOUT);
  const [recognitionTimeoutMs, setRecognitionTimeoutMs] = useState(30_000);
  const [silenceTimeoutMs, setSilenceTimeoutMs] = useState(2_000);
  const [wakeState, setWakeState] = useState("off");
  const [wakeFailureReason, setWakeFailureReason] = useState("");
  const [wakeEnabled, setWakeEnabled] = useState(false);
  const [wakePhrase, setWakePhrase] = useState<WakePhrase | null>(null);
  const [wakeSensitivity, setWakeSensitivity] = useState<WakeSensitivity>("balanced");
  const [sherpaAvailable, setSherpaAvailable] = useState(false);
  const [wakeProfileSaving, setWakeProfileSaving] = useState(false);
  const wakeProfileBusy = useRef(false);
  const wakePhraseLabel = wakePhrase ? `Hey ${wakePhrase[0].toUpperCase()}${wakePhrase.slice(1)}` : "Wake phrase";
  const [wakeError, setWakeError] = useState("");
  const [wakeRequested, setWakeRequested] = useState(false);
  const [wakeCommand, setWakeCommand] = useState("");
  const [wakeConfidence, setWakeConfidence] = useState<number | undefined>();
  const acceptedWakeCorrelation = useRef<string | null>(null);
  const wakeAdmission = useRef<string | null>(null);
  const [availableFrom, setAvailableFrom] = useState("09:00");
  const [availableUntil, setAvailableUntil] = useState("18:00");
  const [input, setInput] = useState("");
  const [providerPreferences, setProviderPreferences] = useState<AssistantProviderPreferences>(DEFAULT_ASSISTANT_PROVIDER_PREFERENCES);
  const [saarasRecording, setSaarasRecording] = useState(false);
  const saarasNativeId = useRef<string | null>(null);
  const saarasCaptureId = useRef<string | null>(null);
  const saarasRecorder = useRef<MediaRecorder | null>(null);
  const saarasStream = useRef<MediaStream | null>(null);
  const saarasChunks = useRef<Blob[]>([]);
  const saarasSession = useRef<number | null>(null);
  const saarasController = useRef<AbortController | null>(null);
  const saarasTimer = useRef<number | null>(null);
  const [sarvamFallback, setSarvamFallback] = useState<"mic" | "speech" | null>(null);
  const sarvamAudio = useRef<{ audio?: HTMLAudioElement; url?: string; nativeId?: string; controller?: AbortController }>({});
  const cancelCloudLanguageRef = useRef<(() => void) | null>(null);
  const [timetableDocument, setTimetableDocument] = useState<ExtractedTimetableDocument | null>(null);
  const [extractingDocument, setExtractingDocument] = useState(false);
  const documentInput = useRef<HTMLInputElement>(null);
  const [chatNotice, setChatNotice] = useState("");

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const response = await fetch("/api/assistant/providers", { headers: { "X-Karma-Account": userId }, cache: "no-store" });
        const data = await response.json();
        if (!active || !response.ok) return;
        setProviderPreferences({
          aiChatProvider: data.aiChatProvider === "sarvam" ? "sarvam" : "openrouter",
          autoPlayAssistantReplies: data.autoPlayAssistantReplies === true,
        });
      } catch { /* Native controls remain available when provider settings cannot load. */ }
    };
    const update = (event: Event) => {
      const detail = (event as CustomEvent<AssistantProviderPreferences>).detail;
      // Provider selection can change the server rollout mode. Do not reuse a
      // cached false flag or clarification from the previous provider.
      plannerMode.current = null;
      pendingClarification.current = null;
      if (detail) setProviderPreferences(detail);
      else void load();
    };
    void load();
    window.addEventListener("karma:assistant-providers", update);
    return () => { active = false; window.removeEventListener("karma:assistant-providers", update); };
  }, [userId]);

  const [backgroundChatIds, setBackgroundChatIds] = useState<string[]>([]);
  const [exporting, setExporting] = useState(false);
  const [sessionSyncEnabled, setSessionSyncEnabled] = useState(false);
  const [sessionSyncLoaded, setSessionSyncLoaded] = useState(false);
  const [confirmedChats, setConfirmedChats] = useState<{ accountId: string; sessions: SyncedAssistantSession[] } | null>(null);
  const [chatConflictIds, setChatConflictIds] = useState<string[]>([]);
  const [syncRefresh, setSyncRefresh] = useState(0);
  const refreshCounter = useRef(0);
  const lastFollowUpKey = useRef<string | null>(null);
  const bumpChatRefresh = useCallback((external = true) => {
    if (external) lastFollowUpKey.current = null;
    setSyncRefresh(++refreshCounter.current);
  }, []);
  const syncGeneration = useRef(0);
  const syncInFlight = useRef(false);
  const syncQueued = useRef(false);
  const syncConsentChanging = useRef(false);
  const knownSyncConsent = useRef<{ userId: string; version: string | null } | null>(null);
  const lastSyncRefresh = useRef(0);
  const lastChatReconciled = useRef<{ userId: string; key: string; refresh: number } | null>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const followUpExpiry = useRef<number | null>(null);
  const followUpTimer = useRef<number | null>(null);
  const followUpStorageKey = `karma-assistant-follow-up-${userId}`;
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(followUpStorageKey) || "null");
      if (saved && typeof saved === "object") {
        setFollowUp(saved.enabled !== false);
        setFollowUpTimeout(normalizeFollowUpTimeout(saved.timeoutMs));
        setRecognitionTimeoutMs(normalizeRecognitionTimeout(saved.recognitionTimeoutMs));
        setSilenceTimeoutMs(normalizeSilenceTimeout(saved.silenceTimeoutMs));
      }
    } catch { /* Keep the safe defaults for this app session. */ }
  }, [followUpStorageKey]);
  useEffect(() => {
    try { localStorage.setItem(followUpStorageKey, JSON.stringify({ enabled: followUp, timeoutMs: followUpTimeout, recognitionTimeoutMs, silenceTimeoutMs })); }
    catch { /* Voice remains usable for this app session. */ }
  }, [followUp, followUpTimeout, recognitionTimeoutMs, silenceTimeoutMs, followUpStorageKey]);
  async function copyText(text: string) {
    try {
      await writeClipboard(text);
      setChatNotice("Copied to clipboard.");
    } catch { setChatNotice("This device couldn’t write to the clipboard."); }
  }
  async function pasteDraft() {
    try {
      const pasted = await readClipboard();
      if (!pasted) { setChatNotice("There’s no text on the clipboard."); return; }
      const start = composer.current?.selectionStart ?? input.length;
      const end = composer.current?.selectionEnd ?? input.length;
      const remaining = ASSISTANT_MESSAGE_MAX_LENGTH - (input.length - (end - start));
      const text = pasted.slice(0, remaining);
      setInput(input.slice(0, start) + text + input.slice(end));
      setChatNotice(text.length < pasted.length ? "Pasted up to the 5,000 character limit." : "Pasted into draft.");
      requestAnimationFrame(() => composer.current?.setSelectionRange(start + text.length, start + text.length));
    } catch { setChatNotice("Use your keyboard’s Paste command to insert text."); }
  }
  async function selectTimetableDocument(file?: File) {
    if (!file || extractingDocument) return;
    setExtractingDocument(true);
    setChatNotice("Reading the timetable on this device…");
    try {
      const extracted = await extractTimetableDocument(file);
      setTimetableDocument(extracted);
      setChatNotice(`Read ${extracted.pages} page${extracted.pages === 1 ? "" : "s"} locally. Extracted text is sent only when you choose to use online AI.`);
    } catch (error) {
      setTimetableDocument(null);
      setChatNotice(error instanceof Error ? error.message : "Could not read this timetable file.");
    } finally {
      setExtractingDocument(false);
      if (documentInput.current) documentInput.current.value = "";
    }
  }
  async function exportChat() {
    if (exporting || !messages.length) return;
    setExporting(true);
    setChatNotice("");
    try { await shareChatMarkdown(viewingBackground ? backgroundGroups.map(group => `# Background voice session · ${new Date(group[0].backgroundRecordedAt ?? group[0].updatedAt).toLocaleString()}\n\n${chatMarkdown(group.flatMap(chat => chat.messages))}`).join("\n\n---\n\n") : chatMarkdown(messages)); }
    catch (error) {
      if (!(error instanceof Error && error.name === "AbortError")) setChatNotice("Couldn’t share the chat. Try exporting again.");
    } finally { setExporting(false); }
  }
  const storageKey = `karma-assistant-sessions-${userId}`;
  const [sessions, setSessionsState] = useState<ChatSession[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) || "[]");
      const valid: ChatSession[] = Array.isArray(saved) ? saved.filter(session => session && typeof session.id === "string" && Array.isArray(session.messages))
        .map(session => ({ ...session, starred: session.starred === true, updatedAt: typeof session.updatedAt === "string" && Number.isFinite(Date.parse(session.updatedAt)) ? session.updatedAt : new Date().toISOString() })) : [];
      if (valid.length) return valid;
    } catch { /* Start a new session if saved state cannot be read. */ }
    return [{ id: crypto.randomUUID(), starred: false, messages: [], updatedAt: new Date().toISOString() }];
  });
  const sessionsRef = useRef(sessions);
  const [sessionId, setSessionIdState] = useState(() => {
    try {
      const saved = localStorage.getItem(`${storageKey}:active`);
      if (saved && sessions.some(session => session.id === saved)) return saved;
    } catch { /* Use the first valid session. */ }
    return sessions[0].id;
  });
  const activeSessionRef = useRef(sessionId);
  const reminderCancelBusy = useRef(false);
  const setSessionId = useCallback((id: string) => {
    if (activeSessionRef.current !== id) pendingClarification.current = null;
    activeSessionRef.current = id;
    setSessionIdState(id);
    try { localStorage.setItem(`${storageKey}:active`, id); } catch { /* Selection is still available in memory. */ }
  }, [storageKey]);
  const setSessions = useCallback((update: ChatSession[] | ((previous: ChatSession[]) => ChatSession[])) => {
    const next = typeof update === "function" ? update(sessionsRef.current) : update;
    if (next === sessionsRef.current || JSON.stringify(next) === JSON.stringify(sessionsRef.current)) return;
    const pending = pendingClarification.current;
    if (pending) {
      const latest = next.find(session => session.id === pending.conversationId)?.messages.at(-1);
      if (pending.conversationId !== activeSessionRef.current || latest?.role !== "assistant" ||
          latest.requestId !== pending.requestId || latest.issue || getOfflineAccountEpoch() !== pending.epoch) {
        pendingClarification.current = null;
      }
    }
    sessionsRef.current = next;
    // Write outside React state updaters, before scheduling a render. A wake turn
    // and a typed turn now use exactly the same durable local write path.
    try { localStorage.setItem(storageKey, JSON.stringify(next)); }
    catch { setChatNotice("Could not save this chat on this device. Export it before closing the app."); }
    setSessionsState(next);
  }, [storageKey]);
  const messages = useMemo(() => sessions.find(session => session.id === sessionId)?.messages ?? [], [sessions, sessionId]);
  const backgroundGroups = useMemo(() => backgroundChatGroups<Message, ChatSession>(sessions, backgroundChatIds), [sessions, backgroundChatIds]);
  const backgroundIds = useMemo(() => new Set(backgroundGroups.flat().map(chat => chat.id)), [backgroundGroups]);
  const latestBackgroundChat = backgroundGroups.flat().at(-1);
  const viewingBackground = backgroundIds.has(sessionId);
  const displayedMessages = useMemo(() => viewingBackground ? backgroundGroups.flatMap(group => group.flatMap((chat, chatIndex) =>
    chat.messages.map((message, index) => ({ message, index, chatId: chat.id, archived: chat.id !== sessionId,
      divider: chatIndex === 0 && index === 0 ? new Date(chat.backgroundRecordedAt ?? chat.updatedAt).toLocaleString() : null })))) :
    messages.map((message, index) => ({ message, index, chatId: sessionId, archived: false, divider: null })), [viewingBackground, backgroundGroups, messages, sessionId]);
  const setMessages = useCallback((update: Message[] | ((previous: Message[]) => Message[])) => {
    setSessions(previous => updateLocalChatMessages(previous, sessionId, update));
  }, [sessionId, setSessions]);
  useEffect(() => {
    const resumed = (event: Event) => {
      const detail = (event as CustomEvent<{ requestId?: unknown; status?: unknown; text?: unknown }>).detail;
      const requestId = detail?.requestId;
      const status = detail?.status;
      const text = detail?.text;
      if (typeof requestId !== "string" || typeof status !== "string" || typeof text !== "string") return;
      setSessions(previous => previous.map(session => {
        let changed = false;
        const nextMessages = session.messages.map(message => {
          if (message.requestId !== requestId) return message;
          const marker = "\n\nFocus workflow result: ";
          const base = message.text.includes(marker) ? message.text.slice(0, message.text.indexOf(marker)) : message.text;
          changed = true;
          return { ...message, workflowStatus: status, text: `${base}${marker}${text}` };
        });
        return changed ? { ...session, messages: nextMessages, updatedAt: new Date().toISOString() } : session;
      }));
    };
    window.addEventListener("karma:assistant-focus-workflow-resumed", resumed);
    return () => window.removeEventListener("karma:assistant-focus-workflow-resumed", resumed);
  }, [setSessions]);
  const previousSessionId = useRef(sessionId);
  useEffect(() => {
    if (previousSessionId.current === sessionId) return;
    previousSessionId.current = sessionId;
    setTimetableDocument(null);
    setChatNotice("");
  }, [sessionId]);
  const confirmedPrefix = useMemo(() => {
    if (!sessionSyncEnabled || confirmedChats?.accountId !== userId) return 0;
    const remote = confirmedChats.sessions.find(session => session.id === sessionId);
    const local = sessions.find(session => session.id === sessionId);
    if (!remote || !local) return 0;
    const normalized = normalizeAssistantSessions(syncableSessions([local]));
    return normalized.error ? 0 : confirmedChatPrefix(normalized.sessions[0].messages, remote.messages);
  }, [confirmedChats, sessionSyncEnabled, sessions, sessionId, userId]);
  const revisionKey = `${storageKey}:remote-revisions-v3`;
  const synchronizeChats = useEffectEvent(async () => {
    if (syncConsentChanging.current || busy.current || approving || savingRoutine || runningRoutine || runningHabitWorkflow) return;
    if (syncInFlight.current) { syncQueued.current = true; return; }
    syncInFlight.current = true;
    const generation = syncGeneration.current;
    const refreshAtStart = syncRefresh;
    const markReconciled = (key: string) => { lastChatReconciled.current = { userId, key, refresh: refreshAtStart }; };
    const valid = () => generation === syncGeneration.current;
    const headers = { "X-Karma-Account": userId, "Content-Type": "application/json" };
    const readBase = (version: string): SessionRevisions => {
      try {
        const stored = JSON.parse(localStorage.getItem(revisionKey) || "null");
        if (stored?.version === version) return parseSessionRevisions(stored.revisions) ?? {};
        // Never carry an unversioned revision base into a different consent period.
        return {};
      } catch { return {}; }
    };
    const saveBase = (version: string | null, revisions: SessionRevisions) => {
      try {
        localStorage.setItem(revisionKey, JSON.stringify({ version, revisions }));
        localStorage.removeItem(`${storageKey}:remote-revisions-v2`);
      } catch { /* A later conflict will fail closed. */ }
    };
    try {
      const response = await fetch("/api/assistant/sessions", { headers, cache: "no-store" });
      const data = jsonObject(await response.json().catch(() => null));
      if (!valid()) return;
      if (!response.ok || typeof data?.enabled !== "boolean" || !isSessionConsentVersion(data.consentVersion)) throw new Error();
      const version = data.consentVersion;
      knownSyncConsent.current = { userId, version };
      setSessionSyncEnabled(data.enabled);
      if (!data.enabled) { setConfirmedChats(null); saveBase(version, {}); setChatConflictIds([]); markReconciled(chatSyncContentKey(syncableSessions(sessionsRef.current))); return; }
      if (version === null) throw new Error();
      const remote = normalizeAssistantSessions(data.sessions);
      const remoteRevisions = parseSessionRevisions(data.revisions);
      const latest = sessionsRef.current;
      const local = normalizeAssistantSessions(syncableSessions(latest));
      if (local.error || remote.error || !remoteRevisions) throw new Error();
      setConfirmedChats({ accountId: userId, sessions: remote.sessions });
      const localRevisions = await browserSessionRevisions(local.sessions);
      if (!valid()) return;
      if (busy.current) return;
      if (latest !== sessionsRef.current) { syncQueued.current = true; return; }
      const base = readBase(version);
      const localById = new Map(latest.map(session => [session.id, session]));
      const remoteById = new Map(remote.sessions.map(session => [session.id, session]));
      const ids = new Set([...localById.keys(), ...remoteById.keys()]);
      const next: ChatSession[] = [];
      const conflicts: string[] = [];
      for (const id of ids) {
        const decision = reconcileRevision(getRevision(localRevisions, id), getRevision(remoteRevisions, id), getRevision(base, id));
        if (decision === "conflict") conflicts.push(id);
        else if (decision === "local" && localById.has(id)) next.push(localById.get(id)!);
        else if (decision === "remote" && remoteById.has(id)) {
          const localChat = localById.get(id);
          next.push({ ...remoteById.get(id)!, ...(localChat?.backgroundSessionId && { backgroundSessionId: localChat.backgroundSessionId, backgroundRecordedAt: localChat.backgroundRecordedAt }) });
        }
      }
      if (conflicts.length) {
        setChatConflictIds(conflicts);
        setChatNotice("Chat sync paused: another device changed a conversation. Both copies are safe. Keep a separate local transcript to resolve.");
        return;
      }
      setChatConflictIds([]);
      saveBase(version, remoteRevisions);
      next.sort((a,b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
      if (!next.length) next.push({ id: crypto.randomUUID(), starred: false, messages: [], updatedAt: new Date().toISOString() });
      setSessions(next);
      if (!next.some(session => session.id === activeSessionRef.current)) setSessionId(next[0].id);
      const outgoing = normalizeAssistantSessions(syncableSessions(next));
      if (outgoing.error) throw new Error();
      const outgoingRevisions = await browserSessionRevisions(outgoing.sessions);
      if (!valid() || busy.current) return;
      // The snapshot must still be current before upload; never upload a stale local snapshot.
      if (JSON.stringify(sessionsRef.current) !== JSON.stringify(next)) { syncQueued.current = true; return; }
      const dirty = outgoing.sessions.filter(session => getRevision(outgoingRevisions, session.id) !== getRevision(remoteRevisions, session.id));
      if (!dirty.length) { markReconciled(chatSyncContentKey(outgoing.sessions)); setChatNotice(previous => previous.startsWith("Saved chats could not sync") ? "" : previous); return; }
      if (data.retention !== "all-v1") {
        // Legacy servers silently prune all but two working chats. Preserve local
        // edits and defer uploads until the compatible backend is available.
        markReconciled(chatSyncContentKey(outgoing.sessions));
        setChatNotice("Chats saved locally. Uploads paused until the server supports full history.");
        return;
      }
      const put = await fetch("/api/assistant/sessions", { method: "PUT", headers,
        body: JSON.stringify({ sessions: dirty, baseRevisions: remoteRevisions, consentVersion: version }) });
      const result = jsonObject(await put.json().catch(() => null));
      if (!valid()) return;
      if (put.status === 409) { syncQueued.current = true; return; }
      const acknowledged = parseSessionRevisions(result?.revisions);
      if (!put.ok || !acknowledged || result?.consentVersion !== version) throw new Error();
      setConfirmedChats({ accountId: userId, sessions: outgoing.sessions.filter(session =>
        getRevision(acknowledged, session.id) === getRevision(outgoingRevisions, session.id)) });
      // Advance only revisions of acknowledged writes. Local edits made during PUT are descendants
      // of the uploaded snapshot; unrelated remote writes must be reconciled on the next GET.
      const accepted = { ...remoteRevisions };
      for (const session of dirty) {
        const revision = getRevision(outgoingRevisions, session.id);
        if (revision && getRevision(acknowledged, session.id) === revision) accepted[session.id] = revision;
        else delete accepted[session.id];
      }
      saveBase(version, accepted);
      // The server returns the whole acknowledged revision map. When every
      // revision matches our exact snapshot there is nothing to fetch again.
      if (equalSessionRevisions(acknowledged, outgoingRevisions) &&
          chatSyncContentKey(syncableSessions(sessionsRef.current)) === chatSyncContentKey(outgoing.sessions)) {
        saveBase(version, acknowledged);
        markReconciled(chatSyncContentKey(outgoing.sessions));
        setChatNotice(previous => previous.startsWith("Saved chats could not sync") ? "" : previous);
      } else if (outgoing.sessions.some(session => !getRevision(acknowledged, session.id))) {
        // Legacy backend retention removed a just-uploaded chat. Do not retry-loop
        // or erase the local history. Reconcile on a later external refresh.
        markReconciled(chatSyncContentKey(outgoing.sessions));
        setChatNotice("Some chats are saved only on this device until the server supports full history.");
      } else syncQueued.current = true;
    } catch {
      if (valid()) setChatNotice("Saved chats could not sync. This device still has its local copy.");
    } finally {
      syncInFlight.current = false;
      if (valid()) setSessionSyncLoaded(true);
      if (syncQueued.current && !syncConsentChanging.current) {
        syncQueued.current = false;
        const latest = lastChatReconciled.current;
        const key = chatSyncContentKey(syncableSessions(sessionsRef.current));
        if (valid() && (!latest || latest.userId !== userId || latest.refresh !== refreshCounter.current || latest.key !== key)) {
          if (refreshAtStart !== refreshCounter.current || lastFollowUpKey.current !== key) {
            lastFollowUpKey.current = key; bumpChatRefresh(false);
          }
        }
      }
    }
  });
  useEffect(() => {
    return () => { syncGeneration.current += 1; };
  }, [userId]);
  useEffect(() => {
    const refreshRequested = lastSyncRefresh.current !== syncRefresh;
    const previous = lastChatReconciled.current;
    if (previous?.userId === userId && previous.refresh === syncRefresh &&
        previous.key === chatSyncContentKey(syncableSessions(sessions))) return;
    if (sessionSyncLoaded && !sessionSyncEnabled && !refreshRequested) return;
    if (voiceState === "thinking" || approving || savingRoutine || runningRoutine || runningHabitWorkflow) return;
    const timer = window.setTimeout(() => {
      lastSyncRefresh.current = syncRefresh;
      void synchronizeChats();
    }, 700);
    return () => window.clearTimeout(timer);
  }, [sessions, sessionSyncEnabled, sessionSyncLoaded, syncRefresh, userId, voiceState, approving, savingRoutine, runningRoutine, runningHabitWorkflow]);
  useEffect(() => {
    const onInvalidated = (event: Event) => {
      const kinds = (event as CustomEvent<{ kinds?: unknown }>).detail?.kinds;
      if (!Array.isArray(kinds) || kinds.some(kind => kind === "*" || kind === "AssistantSession" || kind === "AssistantSettings")) bumpChatRefresh();
    };
    const onOnline = () => bumpChatRefresh();
    window.addEventListener("karma:shared-state-invalidated", onInvalidated);
    window.addEventListener("online", onOnline);
    return () => { window.removeEventListener("karma:shared-state-invalidated", onInvalidated); window.removeEventListener("online", onOnline); };
  }, [userId, bumpChatRefresh]);
  async function changeSessionSync(enabled: boolean) {
    if (syncConsentChanging.current) return;
    const known = knownSyncConsent.current;
    if (!known || known.userId !== userId) {
      setChatNotice("Refresh chat sync before changing this setting.");
      bumpChatRefresh();
      return;
    }
    syncConsentChanging.current = true;
    const generation = ++syncGeneration.current;
    setSessionSyncLoaded(false);
    try {
      const response = await fetch("/api/assistant/sessions", { method: "PATCH", headers: { "Content-Type": "application/json", "X-Karma-Account": userId },
        body: JSON.stringify({ enabled, consentVersion: known.version }) });
      const data = jsonObject(await response.json().catch(() => null));
      if (generation !== syncGeneration.current) return;
      if (!response.ok || data?.enabled !== enabled || !isSessionConsentVersion(data.consentVersion) || data.consentVersion === null) throw new Error(typeof data?.error === "string" ? data.error : "Could not change chat sync.");
      knownSyncConsent.current = { userId, version: data.consentVersion };
      if (!enabled) { try {
        localStorage.setItem(revisionKey, JSON.stringify({ version: data.consentVersion, revisions: {} }));
        localStorage.removeItem(`${storageKey}:remote-revisions-v2`);
      } catch { /* ignore */ } }
      setChatConflictIds([]);
      setConfirmedChats(null);
      setSessionSyncEnabled(enabled);
      setChatNotice(enabled ? "Chat sync is on. Saved conversations will sync across your signed-in devices." : "Chat sync is off. Server copies were deleted; this device keeps its local chats.");
    } catch (error) { setChatNotice(error instanceof Error ? error.message : "Could not change chat sync."); }
    finally { syncConsentChanging.current = false; setSessionSyncLoaded(true); bumpChatRefresh(); }
  }
  function preserveConflictingChats() {
    if (busy.current || approving || syncConsentChanging.current || !chatConflictIds.length) return;
    const conflicts = new Set(chatConflictIds);
    const latest = sessionsRef.current;
    const archives = latest.filter(session => conflicts.has(session.id)).map(session => ({
      id: crypto.randomUUID(), starred: true, updatedAt: new Date().toISOString(),
      messages: session.messages.map(message => ({ role: message.role, text: message.text })),
    }));
    if (!archives.length) return;
    const next = [...latest.filter(session => !conflicts.has(session.id)), ...archives];
    try { localStorage.setItem(storageKey, JSON.stringify(next)); }
    catch { setChatNotice("Could not save separate copies. Export your chats before trying again."); return; }
    setSessions(next);
    if (conflicts.has(activeSessionRef.current)) setSessionId(archives[0].id);
    conversation.current = {};
    setChatConflictIds([]);
    setChatNotice("Local copies saved as starred, text-only transcripts. Sync will restore the server versions separately.");
    bumpChatRefresh();
  }
  function switchSession(id: string) {
    if (busy.current || approving) return;
    stopVoiceTurn();
    conversation.current = {};
    const target = sessions.find(session => session.id === id);
    if (!target) return;
    setSessionId(id);
  }
  function newSession() {
    if (busy.current || approving) return;
    stopVoiceTurn();
    conversation.current = {};
    const latest = sessionsRef.current;
    if (!latest.find(session => session.id === sessionId)?.messages.length) return;
    const next: ChatSession = { id: crypto.randomUUID(), starred: false, messages: [], updatedAt: new Date().toISOString() };
    const retained = startLocalChatSession(latest, next);
    if (!retained) { setChatNotice("Chat history is full (100 conversations). Your existing chats are retained."); return; }
    setSessions(retained);
    setSessionId(next.id);
  }
  const messageList = useRef<HTMLDivElement>(null);
  const stopListenRef = useRef<(() => void) | null>(null);
  const voiceSession = useRef(new VoiceSessionController());
  useEffect(() => () => {
    if (saarasTimer.current !== null) window.clearTimeout(saarasTimer.current);
    if (saarasNativeId.current) void nativeCloudVoice.cloudStop({ id: saarasNativeId.current }).catch(() => {});
    saarasCaptureId.current = null;
    if (saarasRecorder.current?.state === "recording") saarasRecorder.current.stop();
    saarasStream.current?.getTracks().forEach(track => track.stop());
    saarasController.current?.abort();
    sarvamAudio.current.controller?.abort(); sarvamAudio.current.audio?.pause();
    if (sarvamAudio.current.nativeId) void nativeCloudVoice.cloudStop({ id: sarvamAudio.current.nativeId }).catch(() => {});
    if (sarvamAudio.current.url) URL.revokeObjectURL(sarvamAudio.current.url);
  }, [userId, sessionId, wakeSessionNonce, providerPreferences.aiChatProvider, onlineAI]);
  const speechRun = useRef(0);
  const voiceView = useRef({ visible, followUp });
  useEffect(() => { voiceView.current = { visible, followUp }; }, [visible, followUp]);
  const busy = useRef(false);
  const completionPreview = useRef<{ account: string; epoch: number; session: string; nonce: string; draft: CompletionDraft; expires: number } | null>(null);
  useEffect(() => {
    completionPreview.current = null;
    const clearWhenHidden = () => { if (document.hidden) completionPreview.current = null; };
    document.addEventListener("visibilitychange", clearWhenHidden);
    return () => document.removeEventListener("visibilitychange", clearWhenHidden);
  }, [userId, sessionId, wakeSessionNonce]);
  // The worker never overwrites the UI's chat list. Import committed turns by
  // stable session ID, then acknowledge only after the local write succeeds.
  const importBackgroundChats = useEffectEvent(async (live: () => boolean) => {
    const account = userId, nonce = wakeSessionNonce;
    const current = () => live() && !!nonce &&
      localStorage.getItem("karma.mobile.account") === account &&
      localStorage.getItem("karma-wake-session-v1") === nonce;
    try {
      if (!current()) return;
      const inbox = await readBackgroundInbox(userId);
      if (!current()) return;
      const pending = inbox.pending;
      setBackgroundChatIds([...inbox.seen, ...pending.map(chat => chat.id)]);
      const plan = planBackgroundImport(sessionsRef.current, pending);
      const knownBackground = new Set([...inbox.seen, ...pending.map(chat => chat.id)]);
      const next: ChatSession[] = [...plan.additions, ...sessionsRef.current].map(chat =>
        knownBackground.has(chat.id) && !chat.backgroundSessionId
          ? { ...chat, backgroundSessionId: chat.id, backgroundRecordedAt: chat.updatedAt } : chat
      ).sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
      const changed = next.some((chat, index) => chat !== sessionsRef.current[index]);
      if (plan.acknowledged.length || changed) {
        // Synchronous UI-owned write: an IDB receipt must not discard a turn
        // when localStorage is full or unavailable. A retry is idempotent.
        const encoded = JSON.stringify(next);
        localStorage.setItem(storageKey, encoded);
        if (localStorage.getItem(storageKey) !== encoded) throw new Error("Chat save failed");
        if (changed) {
          sessionsRef.current = next;
          setSessionsState(next);
        }
        if (plan.additions.length) {
          // Bring the newest committed background turn into view, not just the dropdown.
          // Never interrupt a draft, active recognition, approval or running workflow.
          if (!busy.current && !stopListenRef.current && !input.trim() && !approving &&
              !savingRoutine && !runningRoutine && !runningHabitWorkflow) {
            const latest = [...plan.additions].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))[0];
            setSessionId(latest.id);
          }
        }
        if (plan.acknowledged.length) await markBackgroundChatsImported(userId, current, plan.acknowledged);
        if (!current()) return;
        logDiagnostic({ kind: "background-chat", outcome: "succeeded" });
      }
      if (plan.blocked) {
        setChatNotice("Some background chats are still saved in the device inbox. Free chat space or resolve conflicting conversations to import them.");
        logDiagnostic({ kind: "background-chat", outcome: "pending" });
      } else if (plan.additions.length) setChatNotice("Background conversation saved in chat history.");
    } catch {
      if (live()) { setChatNotice("Could not import background chats. Saved turns remain in the device inbox."); logDiagnostic({ kind: "background-chat", outcome: "failed", code: "other" }); }
    }
  });
  useEffect(() => {
    if (!embedded || !supportsAssistantNotification() || !wakeSessionNonce) return;
    let live = true, running = false, again = false;
    const refresh = () => {
      if (!live) return;
      if (running) { again = true; return; }
      running = true;
      void importBackgroundChats(() => live).finally(() => {
        running = false;
        if (again && live) { again = false; refresh(); }
      });
    };
    const onStorage = (event: StorageEvent) => { if (event.key === BACKGROUND_CHAT_SIGNAL) refresh(); };
    const onVisible = () => { if (document.visibilityState === "visible") refresh(); };
    window.addEventListener("storage", onStorage);
    window.addEventListener("focus", refresh);
    window.addEventListener("pageshow", refresh);
    document.addEventListener("visibilitychange", onVisible);
    refresh();
    return () => { live = false; window.removeEventListener("storage", onStorage); window.removeEventListener("focus", refresh); window.removeEventListener("pageshow", refresh); document.removeEventListener("visibilitychange", onVisible); };
  }, [embedded, userId, wakeSessionNonce, visible, open]);
  const onlineRequest = useRef<AbortController | null>(null);
  const activeRequestId = useRef<string | null>(null);
  async function setOnlineAIEnabled(enabled: boolean) {
    setOnlineAIError("");
    if (!enabled) {
      pendingClarification.current = null;
      plannerMode.current = null;
      setOnlineAI(false);
      onlineRequest.current?.abort();
    }
    try {
      const response = await fetch("/api/assistant/connection", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "X-Karma-Account": userId },
        body: JSON.stringify({ enabled }),
      });
      const data = jsonObject(await response.json().catch(() => null));
      if (!response.ok || data?.enabled !== enabled) {
        throw new Error(typeof data?.error === "string" ? data.error : "Could not save the online AI setting.");
      }
      setOnlineAI(enabled);
      plannerMode.current = null; // PATCH may not advertise the actual GET rollout flag.
    } catch (error) {
      if (enabled) setOnlineAI(false);
      setOnlineAIError(error instanceof Error ? error.message : "Could not save the online AI setting.");
    }
  }
  function endFollowUpSession() {
    followUpExpiry.current = null;
    if (followUpTimer.current !== null) window.clearTimeout(followUpTimer.current);
    followUpTimer.current = null;
  }
  function scheduleFollowUpExpiry() {
    if (followUpTimer.current !== null) window.clearTimeout(followUpTimer.current);
    const expiresAt = followUpExpiry.current;
    if (expiresAt === null) return;
    const expireWhenIdle = () => {
      const currentExpiry = followUpExpiry.current;
      if (currentExpiry !== null && isFollowUpSessionActive(currentExpiry, Date.now())) {
        followUpTimer.current = window.setTimeout(expireWhenIdle, Math.max(0, currentExpiry - Date.now()));
        return;
      }
      followUpExpiry.current = null;
      followUpTimer.current = null;
      // A follow-up window limits how long Nova waits between turns. It must
      // not truncate a recognizer that is already capturing the user's turn.
      if (stopListenRef.current) return;
      notificationVoice.current = false;
      setVoiceState(current => current === "listening" ? "idle" : current);
    };
    followUpTimer.current = window.setTimeout(expireWhenIdle, Math.max(0, expiresAt - Date.now()));
  }
  function beginFollowUpSession() {
    endFollowUpSession();
    if (!followUp) return;
    followUpExpiry.current = followUpExpiresAt(Date.now(), followUpTimeout);
    scheduleFollowUpExpiry();
  }
  function refreshFollowUpSession() {
    if (!followUp || followUpExpiry.current === null) return;
    followUpExpiry.current = followUpExpiresAt(Date.now(), followUpTimeout);
    scheduleFollowUpExpiry();
  }
  async function setFollowUpEnabled(enabled: boolean) {
    if (embedded && supportsAssistantNotification()) {
      if (!notificationReady || voicePreferenceChanging) return;
      setVoicePreferenceChanging(true);
      try {
        const result = await notificationBridge.setVoicePreference({ accountId: userId, sessionNonce: wakeSessionNonce }, "followUp", enabled);
        if (getActiveOfflineUserId() !== userId || getWakeSessionNonce() !== wakeSessionNonce) return;
        enabled = result.enabled;
      } catch { setChatNotice("Could not save the follow-up setting."); return; }
      finally { setVoicePreferenceChanging(false); }
    }
    if (!enabled) {
      endFollowUpSession();
      stopListenRef.current?.();
      stopListenRef.current = null;
      if (voiceSession.current.state === "listening" || voiceSession.current.state === "follow-up") voiceSession.current.interrupt();
      setVoiceState(current => current === "listening" ? "idle" : current);
    }
    setFollowUp(enabled);
  }
  const [notificationReady, setNotificationReady] = useState(false);
  const [notificationVisible, setNotificationVisible] = useState(false);
  const [notificationPreference, setNotificationPreference] = useState(true);
  const [notificationChanging, setNotificationChanging] = useState(false);
  const notificationScope = useRef("");
  const notificationVoice = useRef(false);
  // One audio acknowledgement per user-initiated voice/notification turn.
  const turnFeedback = useRef<{ notification: boolean; announced: boolean } | null>(null);
  const conversation = useRef<{ accountId?: string; taskId?: string; taskIds?: string[]; references?: LocalReferences; recentList?: boolean; request?: TaskCommand; choices?: TaskChoice[];
    lastLocalAction?: string;
    lastLocalResponse?: string;
    moveTarget?: string; offer?: FollowUpOffer; reason?: string; ephemeralPreferences?: Array<{ content: string; scope: string }> }>({});
  const wakeAvailable = embedded && androidWake.supported();
  const rearmWake = useEffectEvent(() => {
    if ((voiceState === "idle" || voiceState === "error") && !wakeAdmission.current && !wakeRequested && !wakeCommand && !busy.current && !stopListenRef.current) {
      void androidWake.resume().catch(() => setWakeError("Wake recovery could not reach Android. Open Karma and retry."));
    }
  });
  const landedFromWake = useEffectEvent(async (command?: string, confidence?: number, correlationId?: string) => {
    if (!correlationId || acceptedWakeCorrelation.current === correlationId || wakeAdmission.current) return;
    wakeAdmission.current = correlationId;
    const ownerAtAdmission = getActiveOfflineUserId();
    const wasBusy = busy.current || !!stopListenRef.current;
    let claimed = false;
    try {
      claimed = (await androidWake.acknowledge(correlationId, userId, wakeSessionNonce)).acknowledged;
    } catch { /* Fail closed: a missing native claim cannot authorize a new turn. */ }
    if (wakeAdmission.current !== correlationId) return;
    if (!claimed || ownerAtAdmission !== userId || getActiveOfflineUserId() !== userId ||
      getWakeSessionNonce() !== wakeSessionNonce || wasBusy || busy.current || stopListenRef.current) {
      wakeAdmission.current = null;
      notificationVoice.current = false;
      setLastWakeOutcome(claimed ? "wake rejected: assistant busy or account changed" : "wake rejected: native ticket unavailable");
      if (getActiveOfflineUserId() === userId) {
        logDiagnostic({ kind: "wake", outcome: "failed", code: "other", correlationId });
        setChatNotice("Wake command was not submitted. Try Hey Nova again when the assistant is idle.");
        rearmWake();
      }
      return;
    }
    completionPreview.current = null;
    acceptedWakeCorrelation.current = correlationId;
    onWake?.();
    pendingWakeCorrelationId.current = correlationId;
    setLastWakeOutcome(command?.trim() ? "wake phrase and command captured" : "wake phrase opened assistant");
    logDiagnostic({ kind: "wake", outcome: command?.trim() ? "succeeded" : "pending", correlationId });
    if (command?.trim()) { setWakeConfidence(confidence); setWakeCommand(command.trim()); }
    else setWakeRequested(true);
  });
  useEffect(() => {
    // Notification turns finish while the activity is hidden, so visibility polling cannot rearm them.
    if (notificationReady && document.hidden) rearmWake();
  }, [notificationReady, voiceState, wakeCommand, wakeRequested]);
  const listenFromWake = useEffectEvent(() => {
    setWakeRequested(false);
    if (!wakeAdmission.current) return;
    wakeAdmission.current = null;
    if (busy.current || stopListenRef.current || getActiveOfflineUserId() !== userId) {
      pendingWakeCorrelationId.current = null;
      setChatNotice("Wake command was not submitted. Try again when the assistant is idle.");
      return;
    }
    // Native greeting finishes before the command recognizer opens its microphone.
    beginFollowUpSession();
    beginListening();
  });
  useEffect(() => {
    if (!wakeRequested || (!visible && !notificationReady)) return;
    listenFromWake();
  }, [wakeRequested, visible, notificationReady]);

  useEffect(() => {
    if (!wakeAvailable) return;
    const poll = createVisibleWakePoll({
      visible: () => !document.hidden,
      read: () => androidWake.state(userId, wakeSessionNonce),
      receive: status => {
        if (getActiveOfflineUserId() !== userId || getWakeSessionNonce() !== wakeSessionNonce) return;
        setWakeState(status.status);
        setWakeEnabled(status.enabled);
        if (!wakeProfileBusy.current) {
          setWakePhrase(status.phrase ?? null);
          setWakeSensitivity(status.sensitivity ?? "balanced");
          setSherpaAvailable(status.sherpaAvailable === true);
        }
        setWakeFailureReason(status.failureReason ?? "");
        if (status.openedFromWake) landedFromWake(status.wakeCommand, status.wakeConfidence, status.wakeCorrelationId);
        else if (shouldRearmWake(status.status, status.enabled)) rearmWake();
      },
      schedule: (run, delay) => {
        const timer = window.setTimeout(run, delay);
        return () => window.clearTimeout(timer);
      },
    });
    const refresh = () => poll.visibilityChanged();
    refresh();
    document.addEventListener("visibilitychange", refresh);
    return () => {
      poll.stop();
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [wakeAvailable, userId, wakeSessionNonce]);

  async function changeWakeProfile(phrase: WakePhrase, sensitivity: WakeSensitivity) {
    if (wakeProfileBusy.current || wakeEnabled || voiceState !== "idle") return;
    wakeProfileBusy.current = true;
    setWakeProfileSaving(true);
    setWakeError("");
    try {
      await androidWake.setProfile(phrase, sensitivity);
      setWakePhrase(phrase);
      setWakeSensitivity(sensitivity);
    } catch (error) {
      setWakeError(error instanceof Error ? error.message : String((error as { message?: string })?.message ?? "Wake settings could not be saved."));
    } finally {
      wakeProfileBusy.current = false;
      setWakeProfileSaving(false);
    }
  }

  async function toggleWake() {
    if (wakeProfileBusy.current) return;
    setWakeError("");
    stopVoiceTurn();
    try {
      if (wakeEnabled) await androidWake.stop();
      else await androidWake.start();
    } catch (error) {
      setWakeError(error instanceof Error ? error.message : String((error as { message?: string })?.message ?? "Background listening could not start."));
    }
  }

  async function retryWake() {
    setWakeError("");
    setWakeFailureReason("");
    try {
      await androidWake.resume();
      setWakeState("preparing");
    } catch (error) {
      setWakeError(error instanceof Error ? error.message : String((error as { message?: string })?.message ?? "Background listening could not restart."));
    }
  }

  useEffect(() => {
    if (visible && messageList.current) messageList.current.scrollTop = messageList.current.scrollHeight;
  }, [visible, displayedMessages]);

  useEffect(() => {
    function endListening() {
      endFollowUpSession();
      stopListenRef.current?.();
      stopListenRef.current = null;
      speechRun.current++;
      voiceSession.current.interrupt();
      stopSpeaking();
      liveTranscriptRef.current = "";
      setLiveTranscript("");
      setVoiceState(current => current === "listening" || current === "speaking" ? "idle" : current);
    }
    function onVisibilityChange() { if (document.hidden && !notificationVoice.current) endListening(); }
    if (!visible && !notificationVoice.current) endListening();
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      if (!notificationVoice.current) endListening();
    };
  }, [visible]);

  const clearAssistantStateOnUnmount = useEffectEvent(() => {
    stopVoiceTurn();
    conversation.current = {};
    if (onlineRequest.current && activeRequestId.current) void cancelOnlineRequest();
  });
  useEffect(() => () => clearAssistantStateOnUnmount(), []);

  async function confirmDelete(proposal: DeleteProposal) {
    if (busy.current) return;
    busy.current = true;
    setVoiceState("thinking");
    setMessages(previous => previous.map(message => message.deleteProposal === proposal ? { ...message, deleteProposal: undefined } : message));
    try {
      const reply = await approveLocalDelete(userId, proposal);
      setMessages(previous => [...previous, { role: "assistant", text: reply }]);
    } catch {
      setMessages(previous => [...previous, { role: "assistant", text: "Could not delete this task." }]);
    } finally {
      busy.current = false;
      setVoiceState("idle");
    }
  }

  function speakReply(reply: string, spoken: boolean, allowFollowUp = true, recite = false, recitationId?: string, automaticReply?: string, onSpoken?: () => void) {
    cancelCloudLanguageRef.current?.();
    const run = ++speechRun.current;
    const turn = voiceSession.current.activeId;
    const android = embedded && androidWake.supported();
    const feedback = turnFeedback.current;
    const audio = spoken || (android && feedback?.notification === true) || providerPreferences.autoPlayAssistantReplies;
    if (android && audio && feedback) feedback.announced = true;
    setSpeechPaused(false);
    setVoiceState(audio ? "speaking" : "idle");
    if (!audio) {
      voiceSession.current.transition("idle");
      return;
    }
    if (audio) {
      voiceSession.current.transition("speaking");
      const autoSpeech = android && spoken && notificationReady && alwaysRecite && !recite && getActiveOfflineUserId() === userId && getWakeSessionNonce() === wakeSessionNonce ? cleanSpokenText(automaticReply ?? reply, Infinity) : "";
      const spokenText = cleanSpokenText(onSpoken ? reply : autoSpeech || reply, recite ? Infinity : 600);
      const output = providerPreferences.aiChatProvider === "sarvam"
        ? (stopSpeaking(), playSarvamSpeech(spokenText))
        : onSpoken ? speakText(cleanSpokenText(reply, Infinity), true) : autoSpeech ? speakText(autoSpeech, true) : android && !recite ? playAnswerReadyCue() : speakText(spokenText, recite);
      void output.then(() => {
        if (speechRun.current !== run) {
          if (recite && getActiveOfflineUserId() === userId) logDiagnostic({ kind: "recitation", outcome: "cancelled", code: "speech-cancelled", correlationId: recitationId });
          return;
        }
        if (recite && getActiveOfflineUserId() === userId) {
          logDiagnostic({ kind: "recitation", outcome: "succeeded", correlationId: recitationId });
          setChatNotice("Recitation finished.");
        }
        onSpoken?.();
        const continueListening = spoken && allowFollowUp && voiceView.current.followUp && (notificationVoice.current || voiceView.current.visible && !document.hidden) && !busy.current;
        voiceSession.current.transition(continueListening ? "follow-up" : "idle", turn);
        setVoiceState("idle");
        if (!continueListening) notificationVoice.current = false;
        if (continueListening) {
          beginFollowUpSession();
          beginListening("followup");
        }
      }).catch((error: unknown) => {
        if (speechRun.current !== run) {
          if (recite && getActiveOfflineUserId() === userId) logDiagnostic({ kind: "recitation", outcome: "cancelled", code: "speech-cancelled", correlationId: recitationId });
          return;
        }
        const message = error instanceof Error ? error.message : (typeof error === "object" && error !== null && "message" in error ? String(error.message) : "");
        if (message === "Speech interrupted by Stop" && android && spoken) { announceVoiceStop(); return; }
        if (message === "Speech interrupted by Sorry" && android && spoken && getActiveOfflineUserId() === userId && getWakeSessionNonce() === wakeSessionNonce) {
          if (recite) logDiagnostic({ kind: "recitation", outcome: "cancelled", code: "speech-cancelled", correlationId: recitationId });
          const continueListening = voiceView.current.followUp && (notificationVoice.current || voiceView.current.visible && !document.hidden) && !busy.current;
          voiceSession.current.transition(continueListening ? "follow-up" : "idle", turn);
          setVoiceState("idle");
          if (continueListening) { beginFollowUpSession(); beginListening("sorry"); }
          else { endFollowUpSession(); notificationVoice.current = false; }
          return;
        }
        if (recite && getActiveOfflineUserId() === userId) {
          const notice = message.startsWith("No installed offline English") ? "Install an offline English voice in Android text-to-speech settings, then try Recite again." :
            message.startsWith("Audio focus is unavailable") ? "Recitation could not acquire audio focus. Pause other audio and retry." :
            message.startsWith("Unlock Karma") ? "Unlock your phone before reciting a private reply." :
            message === "Speech stopped" ? "Recitation was interrupted." : "Recitation failed. Check the Nova diagnostics log for the speech output reason.";
          logDiagnostic({ kind: "recitation", outcome: "failed", code: message === "Speech stopped" ? "speech-cancelled" : message.startsWith("Unlock Karma") ? "permission" : "tts-unavailable", correlationId: recitationId });
          setChatNotice(notice);
        }
        if (providerPreferences.aiChatProvider === "sarvam") { setChatNotice(message || "Sarvam voice output failed."); setSarvamFallback("speech"); }
        voiceSession.current.transition("error", turn);
        endFollowUpSession();
        notificationVoice.current = false;
        setVoiceState(current => current === "speaking" ? "idle" : current);
      });
    }
  }

  async function playSarvamSpeech(text: string) {
    const controller = new AbortController();
    const epoch = getOfflineAccountEpoch();
    const turnSession = sessionId;
    const wakeNonce = getWakeSessionNonce();
    sarvamAudio.current.controller?.abort();
    sarvamAudio.current.audio?.pause();
    if (sarvamAudio.current.nativeId) void nativeCloudVoice.cloudStop({ id: sarvamAudio.current.nativeId }).catch(() => {});
    if (sarvamAudio.current.url) URL.revokeObjectURL(sarvamAudio.current.url);
    sarvamAudio.current.controller = controller;
    const proof = currentDeviceProof();
    const response = await fetch("/api/assistant/sarvam-language", { method: "POST", cache: "no-store", signal: controller.signal,
      headers: { "Content-Type": "application/json", "X-Karma-Account": userId, ...(proof?.userId === userId && { "X-Karma-Device-Key": proof.holderKey, "X-Karma-Lease": proof.leaseId }) },
      body: JSON.stringify({ op: "tts", text: text.slice(0, 600), language: "auto", consent: true }) });
    const data = await response.json().catch(() => null);
    if (!response.ok || typeof data?.audio !== "string") throw new Error(data?.error ?? "Bulbul could not speak this reply.");
    if (controller.signal.aborted || getActiveOfflineUserId() !== userId || getOfflineAccountEpoch() !== epoch || sessionId !== turnSession || getWakeSessionNonce() !== wakeNonce) throw new Error("Speech cancelled.");
    if (Capacitor.isNativePlatform()) {
      const id = crypto.randomUUID(); sarvamAudio.current.nativeId = id;
      await nativeCloudVoice.cloudPlay({ id, audio: data.audio });
      if (sarvamAudio.current.nativeId === id) sarvamAudio.current.nativeId = undefined;
      return;
    }
    const bytes = Uint8Array.from(atob(data.audio), char => char.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes], { type: "audio/mpeg" }));
    sarvamAudio.current.url = url;
    const player = new Audio(url); sarvamAudio.current.audio = player;
    try { await new Promise<void>((resolve, reject) => { player.onended = () => resolve(); player.onerror = () => reject(new Error("Bulbul audio playback failed.")); void player.play().catch(reject); }); }
    finally { URL.revokeObjectURL(url); if (sarvamAudio.current.url === url) sarvamAudio.current.url = undefined; }
  }

  async function scheduleReminderFromChat(text: string, spoken: boolean) {
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    const parsed = parseReminderRequest(text, new Date(), timeZone);
    if (!parsed) {
      const reply = "What date and time should I remind you? Say something like ‘remind me to call home tomorrow at 8 PM’ or ‘in 15 minutes’. I need an explicit time.";
      setMessages(previous => [...previous, { role: "assistant", text: reply }]);
      speakReply(reply, spoken, false);
      return;
    }
    if (!supportsDeviceReminders()) {
      const reply = "Timed reminders are available in the Android app. This browser cannot confirm a background notification, so I haven’t saved this as scheduled.";
      setMessages(previous => [...previous, { role: "assistant", text: reply }]);
      speakReply(reply, spoken, false);
      return;
    }

    try {
      const clientRequestId = crypto.randomUUID();
      const response = await fetch("/api/assistant/reminders", { method: "POST",
        headers: { "Content-Type": "application/json", "X-Karma-Account": userId },
        body: JSON.stringify({ ...parsed, clientRequestId }) });
      const data = jsonObject(await response.json().catch(() => null));
      const record = jsonObject(data?.reminder);
      if (!response.ok || typeof record?.id !== "string" || typeof record.title !== "string" || typeof record.scheduledAt !== "string") {
        throw new Error(typeof data?.error === "string" ? data.error : "Could not save the reminder.");
      }
      const scheduled = await scheduleDeviceReminder({ accountId: userId, reminderId: record.id, title: record.title, scheduledAt: record.scheduledAt, repeatDays: typeof record.repeatDays === "string" ? record.repeatDays : undefined });
      const receiptResponse = await fetch(`/api/assistant/reminders/${encodeURIComponent(record.id)}/delivery`, {
        method: "POST", headers: { "Content-Type": "application/json", "X-Karma-Account": userId },
        body: JSON.stringify({ deviceId: scheduled.deviceId, notificationId: scheduled.notificationId, notificationIds: scheduled.notificationIds, status: scheduled.ok ? "scheduled" : "failed" }),
      });
      await receiptResponse.json().catch(() => null);
      if (!scheduled.ok) {
        const reply = `${scheduled.error}${receiptResponse.ok ? " No notification was scheduled." : " The saved reminder could not be synced; check your reminder list before retrying."}`;
        setMessages(previous => [...previous, { role: "assistant", text: reply }]);
        speakReply(reply, spoken, false);
        return;
      }
      const when = new Date(record.scheduledAt);
      const suffix = receiptResponse.ok ? "Android accepted the local schedule; system timing and battery settings can delay delivery." :
        "Android accepted the local schedule, but Karma could not confirm the server receipt.";
      const weekdays = reminderDaysLabel(typeof record.repeatDays === "string" ? record.repeatDays : null);
      const reply = weekdays
        ? `Scheduled “${record.title}” every ${weekdays} at ${when.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}. ${suffix}`
        : `Scheduled “${record.title}” for ${when.toLocaleString()}. ${suffix}`;
      setMessages(previous => [...previous, { role: "assistant", text: reply, reminder: {
        id: record.id as string, title: record.title as string, scheduledAt: record.scheduledAt as string,
        repeatDays: typeof record.repeatDays === "string" ? record.repeatDays : null,
        deviceId: scheduled.deviceId, notificationId: scheduled.notificationId,
        notificationIds: scheduled.notificationIds,
      } }]);
      speakReply(reply, spoken, false);
    } catch (error) {
      const reply = error instanceof Error ? error.message : "Could not schedule that reminder.";
      setMessages(previous => [...previous, { role: "assistant", text: reply }]);
      speakReply(reply, spoken, false);
    }
  }

  async function runHabitReminderWorkflow(message: Message) {
    const initial = message.habitWorkflow;
    if (!initial || runningHabitWorkflow) return;
    if (initial.status === "complete" || initial.status === "cancelled") return;
    const key = initial.reminderRequestId;
    const save = (updates: Partial<HabitReminderWorkflow>, text?: string) => {
      workflow = { ...workflow, ...updates };
      setMessages(previous => previous.map(item => item.habitWorkflow?.reminderRequestId === key
        ? { ...item, ...(text ? { text } : {}), habitWorkflow: workflow } : item));
    };
    let workflow: HabitReminderWorkflow = { ...initial, status: "running", error: undefined };
    setRunningHabitWorkflow(key);
    save({ status: "running", error: undefined });
    try {
      if (!supportsDeviceReminders()) throw new Error("This workflow needs the Android app to register a real background reminder. No changes were made.");
      if (!navigator.onLine) throw new Error("Connect to the internet before applying this plan. No changes were made.");

      if (!workflow.taskSaved) {
        const snapshot = await getOfflineSnapshot(userId);
        const existing = snapshot.tasks.find(task => task.id === workflow.taskId);
        if (existing) {
          if (existing.title !== workflow.title || existing.type !== "WEEKLY" ||
              String(existing.repeatDays ?? "") !== workflow.repeatDays || Number(existing.allocatedDuration ?? 0) !== workflow.durationMinutes) {
            throw new Error("The saved task ID has different details. I stopped to avoid changing the wrong task.");
          }
          save({ taskSaved: true });
        } else {
          const created = await createTask({ id: workflow.taskId, title: workflow.title, type: "WEEKLY",
            repeatDays: workflow.repeatDays, allocatedDuration: workflow.durationMinutes, frequency: 1, tier: "C", category: "LIFE" });
          if (!created?.success) throw new Error("The habit could not be saved. No reminder or occurrence change was attempted.");
          save({ taskSaved: true });
        }
      }

      await synchronizeNow(userId);
      const taskSync = await getSyncStatus(userId);
      if (taskSyncBlocksOnlinePlanning(taskSync)) throw new Error("The habit is saved on this device, but its account sync is unresolved. Check sync status before continuing; this same plan can safely resume.");

      const reminderResponse = await fetch("/api/assistant/reminders", { method: "POST",
        headers: { "Content-Type": "application/json", "X-Karma-Account": userId },
        body: JSON.stringify({ title: workflow.title, scheduledAt: workflow.reminderAt, timeZone: workflow.reminderTimeZone,
          repeatDays: workflow.repeatDays, taskId: workflow.taskId, clientRequestId: workflow.reminderRequestId }) });
      const reminderData = jsonObject(await reminderResponse.json().catch(() => null));
      const reminderRecord = jsonObject(reminderData?.reminder);
      if (!reminderResponse.ok || typeof reminderRecord?.id !== "string" || typeof reminderRecord.title !== "string" || typeof reminderRecord.scheduledAt !== "string") {
        throw new Error(typeof reminderData?.error === "string" ? reminderData.error : "Karma did not confirm the reminder record. The saved habit remains; retry this plan to reconcile.");
      }
      save({ reminderId: reminderRecord.id });

      if (!workflow.reminderScheduled) {
        const scheduled = await scheduleDeviceReminder({ accountId: userId, reminderId: reminderRecord.id, title: reminderRecord.title,
          scheduledAt: reminderRecord.scheduledAt, repeatDays: workflow.repeatDays, notificationIds: workflow.notificationIds });
        if (!scheduled.ok) throw new Error(`${scheduled.error} The habit is saved; the reminder and Sunday exception can be retried from this plan.`);
        workflow = { ...workflow, reminderScheduled: true, reminderDeviceId: scheduled.deviceId,
          notificationId: scheduled.notificationId, notificationIds: scheduled.notificationIds };
        save({ reminderScheduled: true, reminderDeviceId: scheduled.deviceId,
          notificationId: scheduled.notificationId, notificationIds: scheduled.notificationIds });
      }

      const delivery = await fetch(`/api/assistant/reminders/${encodeURIComponent(reminderRecord.id)}/delivery`, {
        method: "POST", headers: { "Content-Type": "application/json", "X-Karma-Account": userId },
        body: JSON.stringify({ deviceId: workflow.reminderDeviceId, notificationId: workflow.notificationId,
          notificationIds: workflow.notificationIds, status: "scheduled" }),
      });
      if (!delivery.ok) throw new Error("Android accepted the reminder schedule, but Karma could not save its device receipt. Retry this plan to reconcile before continuing.");

      if (!workflow.occurrenceSkipped) {
        const [year, month, day] = workflow.skipDate.split("-").map(Number);
        const occurrenceDate = new Date(year, month - 1, day, 12, 0, 0, 0);
        const skipped = await setHabitOccurrenceSkipped({ taskId: workflow.taskId, instanceId: workflow.skipInstanceId,
          skipped: true, occurrenceDate });
        if (!skipped?.success) throw new Error("Habit and reminder are saved, but the Sunday exception was not confirmed. Retry this plan to apply the remaining step.");
        save({ occurrenceSkipped: true });
      }
      await synchronizeNow(userId);
      const finalSync = await getSyncStatus(userId);
      if (taskSyncBlocksOnlinePlanning(finalSync)) throw new Error("All requested changes were queued, but account sync is still unresolved. Check the sync indicator before relying on the plan.");
      const skippedDay = new Date(`${workflow.skipDate}T12:00:00`);
      const done = `Done. “${workflow.title}” is a daily ${workflow.durationMinutes}-minute habit, its daily reminder is scheduled for ${new Date(workflow.reminderAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}, and only ${skippedDay.toLocaleDateString()} is skipped.`;
      save({ status: "complete", error: undefined }, done);
      speakReply(done, false, false);
      router.refresh();
    } catch (error) {
      const detail = error instanceof Error ? error.message : "The workflow did not finish.";
      save({ status: "partial", error: detail }, `This plan stopped before all steps were confirmed. ${detail}`);
    } finally {
      setRunningHabitWorkflow(null);
    }
  }

  async function listRemindersFromChat(spoken: boolean) {
    try {
      const response = await fetch("/api/assistant/reminders", { headers: { "X-Karma-Account": userId }, cache: "no-store" });
      const data = jsonObject(await response.json().catch(() => null));
      if (!response.ok || !Array.isArray(data?.reminders)) throw new Error(typeof data?.error === "string" ? data.error : "Could not load reminders.");
      const deviceId = supportsDeviceReminders() ? reminderDeviceId() : undefined;
      const reminders = data.reminders.flatMap(value => {
        const item = jsonObject(value);
        if (!item || typeof item.id !== "string" || typeof item.title !== "string" || typeof item.scheduledAt !== "string") return [];
        const deliveries = Array.isArray(item.deliveries) ? item.deliveries : [];
        const delivery = deviceId ? deliveries.map(jsonObject).find(entry => entry?.deviceId === deviceId && entry.status === "scheduled") : undefined;
        return [{ id: item.id, title: item.title, scheduledAt: item.scheduledAt, repeatDays: typeof item.repeatDays === "string" ? item.repeatDays : null,
          status: typeof item.status === "string" ? item.status : "PENDING_DELIVERY",
          deviceId: delivery?.deviceId as string | undefined,
          notificationId: typeof delivery?.notificationId === "number" ? delivery.notificationId : undefined,
          notificationIds: Array.isArray(delivery?.notificationIds) ? delivery.notificationIds.filter((id): id is number => typeof id === "number") : undefined,
          lastAction: typeof delivery?.lastAction === "string" ? delivery.lastAction : null,
          snoozedUntil: typeof delivery?.snoozedUntil === "string" ? delivery.snoozedUntil : null }];
      });
      const text = reminders.length ? `You have ${reminders.length} saved reminder${reminders.length === 1 ? "" : "s"}.` : "You have no active reminders.";
      setMessages(previous => [...previous, { role: "assistant", text, reminderList: reminders }]);
      speakReply(text, spoken, false);
    } catch (error) {
      const text = error instanceof Error ? error.message : "Could not load reminders.";
      setMessages(previous => [...previous, { role: "assistant", text }]);
      speakReply(text, spoken, false);
    }
  }

  async function cancelReminderWithOutbox(input: {
    reminderId: string; deviceId: string; notificationIds: number[]; scheduledAt: string; repeatDays: string | null;
  }, isCurrent: () => boolean): Promise<{ deviceCancelled: boolean; serverCancelled: boolean; localOnly: boolean | null; requiresRefresh?: boolean; error?: string }> {
    if (!isCurrent()) return { deviceCancelled: false, serverCancelled: false, localOnly: false, error: "The active account changed. Refresh reminders before retrying." };
    const queued = await enqueueReminderCancellation(userId, input);
    if (!isCurrent()) return { deviceCancelled: false, serverCancelled: false, localOnly: false, error: "The active account changed. The saved cancellation will wait for that account to return." };
    let deviceCancelled = queued.reminderLocalState === "confirmed";
    if (!deviceCancelled) deviceCancelled = await cancelDeviceReminder({ accountId: userId, ...input }, { current: isCurrent });
    if (deviceCancelled && queued.reminderLocalState !== "confirmed" && isCurrent()) {
      try { await confirmReminderCancellationDeviceState(userId, queued.clientMutationId); } catch { /* The durable pending row will recheck the native notification before server sync. */ }
    }
    if (!isCurrent()) return { deviceCancelled, serverCancelled: false, localOnly: false, error: "The active account changed. Server confirmation remains queued for the matching account." };
    let status;
    try { status = await synchronizeNow(userId, true); }
    catch { /* Reconcile only against explicit evidence below; a failed sync is not a receipt. */ }
    if (!isCurrent()) return { deviceCancelled, serverCancelled: false, localOnly: null, error: "The active account changed during synchronization." };
    const outcome = jsonObject(status?.applied?.[queued.clientMutationId]);
    if (outcome?.cancelled === true) return { deviceCancelled: true, serverCancelled: true,
      localOnly: typeof outcome.localOnly === "boolean" ? outcome.localOnly : null };
    const conflict = status?.conflicts.find(row => row.clientMutationId === queued.clientMutationId);
    if (conflict) return { deviceCancelled: deviceCancelled || conflict.reminderLocalState === "confirmed", serverCancelled: false, localOnly: null,
      requiresRefresh: true, error: conflict.lastError ?? "The reminder schedule changed. Refresh before trying again." };
    // Another sync may have completed or discarded this row, or the local DB may
    // be unavailable. Its absence is not evidence of an acknowledged cancellation.
    const remaining = await getOutbox(userId).catch(() => null);
    if (!isCurrent()) return { deviceCancelled, serverCancelled: false, localOnly: null, error: "The active account changed during synchronization." };
    const queuedRow = remaining?.find(row => row.clientMutationId === queued.clientMutationId);
    if (!queuedRow) return { deviceCancelled, serverCancelled: false, localOnly: null, requiresRefresh: true,
      error: "Server cancellation could not be verified. Refresh reminders to check the saved schedule before retrying." };
    deviceCancelled ||= queuedRow.reminderLocalState === "confirmed";
    if (queuedRow.rejected) return { deviceCancelled, serverCancelled: false, localOnly: null, requiresRefresh: true,
      error: queuedRow.lastError ?? "The reminder schedule changed. Refresh before trying again." };
    return { deviceCancelled, serverCancelled: false, localOnly: null,
      error: deviceCancelled ? "The notification is cancelled on this device; server confirmation is queued until synchronization succeeds."
        : "Cancellation could not be confirmed on this device; it remains queued for a safe ownership check." };
  }

  async function cancelReminderFromRequest(title: string | null, spoken: boolean, preview?: ReminderCancelPreview) {
    if (reminderCancelBusy.current) return;
    const accountAtStart = getActiveOfflineUserId();
    const epoch = getOfflineAccountEpoch();
    const sameAccount = () => getActiveOfflineUserId() === accountAtStart && (!accountAtStart || accountAtStart === userId) &&
      getOfflineAccountEpoch() === epoch;
    const current = () => sameAccount() && activeSessionRef.current === sessionId;
    if (!current() || (preview && (!supportsDeviceReminders() || accountAtStart !== userId))) return;
    reminderCancelBusy.current = true;
    let localCancelled = false;
    try {
      const response = await fetch("/api/assistant/reminders", { headers: { "X-Karma-Account": userId }, cache: "no-store" });
      const data = jsonObject(await response.json().catch(() => null));
      if (!current()) return;
      if (!response.ok || !Array.isArray(data?.reminders)) throw new Error("I couldn’t load your reminders, so nothing was cancelled.");
      const deviceId = supportsDeviceReminders() ? reminderDeviceId() : undefined;
      const reminders = data.reminders.flatMap(value => {
        const item = jsonObject(value);
        if (!item || typeof item.id !== "string" || typeof item.title !== "string" || typeof item.scheduledAt !== "string") return [];
        const deliveries = Array.isArray(item.deliveries) ? item.deliveries : [];
        const delivery = deviceId ? deliveries.map(jsonObject).find(entry => entry?.deviceId === deviceId && entry.status === "scheduled") : undefined;
        return [{ id: item.id, title: item.title, scheduledAt: item.scheduledAt,
          repeatDays: typeof item.repeatDays === "string" ? item.repeatDays : null,
          status: typeof item.status === "string" ? item.status : "PENDING_DELIVERY",
          deviceId: delivery?.deviceId as string | undefined,
          notificationId: typeof delivery?.notificationId === "number" ? delivery.notificationId : undefined,
          notificationIds: Array.isArray(delivery?.notificationIds) ? delivery.notificationIds.filter((id): id is number => typeof id === "number") : undefined,
          lastAction: typeof delivery?.lastAction === "string" ? delivery.lastAction : null,
          snoozedUntil: typeof delivery?.snoozedUntil === "string" ? delivery.snoozedUntil : null }];
      });
      const candidates = title ? reminders.filter(item => normalizedReminderTitle(item.title) === normalizedReminderTitle(title)) : [];
      if (!title) {
        const text = reminders.length ? `Which reminder should I cancel? ${reminders.map(item => `“${item.title}”`).join(", ")}.` : "You have no active reminders to cancel.";
        setMessages(previous => [...previous, { role: "assistant", text, reminderList: reminders }]);
        speakReply(text, spoken, false);
        return;
      }
      if (candidates.length !== 1) {
        const text = candidates.length > 1 ? "More than one reminder has that title. Open your reminder list and choose the exact one." :
          `I couldn’t find one active reminder named “${title}”. Nothing was cancelled.`;
        setMessages(previous => [...previous, { role: "assistant", text, reminderList: reminders }]);
        speakReply(text, spoken, false);
        return;
      }
      const item = candidates[0];
      if (preview && (data.reminders.length >= 100 || !matchesReminderCancelPreview(item, preview))) {
        throw new Error("The reviewed reminder changed or could not be uniquely rechecked. Nothing was cancelled.");
      }
      if (!current()) return;
      if (!item.deviceId || !item.notificationIds?.length) {
        const text = supportsDeviceReminders() ? `“${item.title}” is not scheduled on this device, so I left it unchanged.`
          : "Reminder cancellation needs the Android device that owns its notification. Nothing was changed.";
        setMessages(previous => [...previous, { role: "assistant", text, reminderList: reminders }]);
        speakReply(text, spoken, false);
        return;
      }
      if (!current() || getActiveOfflineUserId() !== userId) return;
      const outcome = await cancelReminderWithOutbox({ reminderId: item.id, deviceId: item.deviceId, notificationIds: item.notificationIds,
        scheduledAt: item.scheduledAt, repeatDays: item.repeatDays }, sameAccount);
      localCancelled = outcome.deviceCancelled;
      if (!current()) return;
      if (!outcome.serverCancelled) {
        const text = outcome.error ?? "Reminder cancellation is queued for synchronization.";
        setMessages(previous => [...previous, { role: "assistant", text, reminderList: reminders.map(row => row.id === item.id ? {
          ...row, cancelled: false, cancellationRefreshRequired: outcome.requiresRefresh === true, deviceCancelled: outcome.deviceCancelled, otherDevicesScheduled: false,
        } : row) }]);
        speakReply(text, spoken, false);
        return;
      }
      const text = outcome.localOnly === true ? `Cancelled “${item.title}” on this device; it may still be scheduled on another device.`
        : outcome.localOnly === false ? `Cancelled “${item.title}” on this device.`
          : `Cancelled “${item.title}” here; server state is confirmed, but another device’s schedule is unknown.`;
      setMessages(previous => [...previous, { role: "assistant", text, reminderList: reminders.map(row => row.id === item.id ? { ...row, cancelled: true, otherDevicesScheduled: outcome.localOnly === true } : row) }]);
      speakReply(text, spoken, false);
    } catch (error) {
      if (!current()) return;
      const detail = error instanceof Error ? error.message : "I couldn’t confirm reminder cancellation.";
      const text = localCancelled ? `The notification was cancelled on this device, but I couldn’t update the saved reminder: ${detail}` : detail;
      setMessages(previous => [...previous, { role: "assistant", text }]);
      speakReply(text, spoken, false);
    } finally { reminderCancelBusy.current = false; }
  }

  async function cancelListedReminder(message: Message, item: NonNullable<Message["reminderList"]>[number]) {
    if (!item.deviceId || !item.notificationId || item.cancelled || item.cancellationRefreshRequired || reminderCancelBusy.current) return;
    const accountAtStart = getActiveOfflineUserId(), epoch = getOfflineAccountEpoch();
    const sameAccount = () => accountAtStart === userId && getActiveOfflineUserId() === userId && getOfflineAccountEpoch() === epoch;
    const current = () => sameAccount() && activeSessionRef.current === sessionId;
    if (!current() || !supportsDeviceReminders()) return;
    reminderCancelBusy.current = true;
    const ids = item.notificationIds?.length ? item.notificationIds : [item.notificationId];
    try {
      const result = await cancelReminderWithOutbox({ reminderId: item.id, deviceId: item.deviceId, notificationIds: ids,
        scheduledAt: item.scheduledAt, repeatDays: item.repeatDays ?? null }, sameAccount);
      if (!current()) return;
      setMessages(previous => previous.map(entry => entry === message ? {
        ...entry, ...(!result.serverCancelled && result.error ? { text: `${entry.text}\n${result.error}` } : {}),
        reminderList: entry.reminderList?.map(reminder => reminder.id === item.id ? result.serverCancelled ? {
          ...reminder, cancelled: true, cancellationRefreshRequired: false, deviceCancelled: false, otherDevicesScheduled: result.localOnly === true,
        } : { ...reminder, cancelled: false, cancellationRefreshRequired: result.requiresRefresh === true,
          deviceCancelled: result.deviceCancelled } : reminder),
      } : entry));
    } catch (error) {
      if (!current()) return;
      setMessages(previous => previous.map(entry => entry === message ? {
        ...entry, text: `${entry.text}\n${error instanceof Error ? error.message : "Could not update the saved reminder."}`,
        reminderList: entry.reminderList?.map(reminder => reminder.id === item.id ? { ...reminder, deviceCancelled: reminder.deviceCancelled } : reminder),
      } : entry));
    } finally { reminderCancelBusy.current = false; }
  }

  async function cancelReminderFromChat(message: Message) {
    const reminder = message.reminder;
    if (!reminder || reminder.cancelled || reminder.cancellationRefreshRequired || reminderCancelBusy.current) return;
    const accountAtStart = getActiveOfflineUserId(), epoch = getOfflineAccountEpoch();
    const sameAccount = () => accountAtStart === userId && getActiveOfflineUserId() === userId && getOfflineAccountEpoch() === epoch;
    const current = () => sameAccount() && activeSessionRef.current === sessionId;
    if (!current() || !supportsDeviceReminders()) return;
    reminderCancelBusy.current = true;
    const ids = reminder.notificationIds?.length ? reminder.notificationIds : [reminder.notificationId];
    try {
      const result = await cancelReminderWithOutbox({ reminderId: reminder.id, deviceId: reminder.deviceId, notificationIds: ids,
        scheduledAt: reminder.scheduledAt, repeatDays: reminder.repeatDays ?? null }, sameAccount);
      if (!current()) return;
      setMessages(previous => previous.map(item => item === message ? {
        ...item,
        text: `${item.text}\n${result.serverCancelled ? result.localOnly === true ? "Cancelled on this device; another device still has it scheduled."
          : result.localOnly === false ? "Cancelled on this device." : "Cancellation is confirmed by the server; another device’s schedule is unknown."
          : result.error ?? "Reminder cancellation is queued for synchronization."}`,
        reminder: { ...reminder, cancelled: result.serverCancelled, cancellationRefreshRequired: result.requiresRefresh === true,
          deviceCancelled: !result.serverCancelled && result.deviceCancelled,
          otherDevicesScheduled: result.serverCancelled && result.localOnly === true },
      } : item));
    } catch (error) {
      if (!current()) return;
      setMessages(previous => previous.map(item => item === message ? {
        ...item, text: `${item.text}\n${error instanceof Error ? error.message : "The server state could not be updated."}`,
        reminder: { ...reminder, deviceCancelled: reminder.deviceCancelled },
      } : item));
    } finally { reminderCancelBusy.current = false; }
  }

  async function sendMessage(text: string, spoken = false, buttonChoice?: TaskChoice,
    importedDocument: ExtractedTimetableDocument | null = timetableDocument, speechConfidence?: number, notification = false, sourceLanguageCode?: string) {
    cancelCloudLanguageRef.current?.();
    if (!text.trim() || busy.current || turnFeedback.current) return;
    const feedback = embedded && androidWake.supported() && (spoken || notification) ? { notification, announced: false } : null;
    const before = feedback ? sessionsRef.current.find(session => session.id === sessionId)?.messages ?? [] : [];
    if (feedback) turnFeedback.current = feedback;
    try {
      await executeMessage(text, spoken, buttonChoice, importedDocument, speechConfidence, notification, sourceLanguageCode);
    } finally {
      if (feedback && turnFeedback.current === feedback) {
        // Some existing approval/recovery branches write a result without calling speakReply.
        // Use the same cue, once, only if the originating chat actually changed.
        if (!feedback.announced && getActiveOfflineUserId() === userId && activeSessionRef.current === sessionId) {
          const after = sessionsRef.current.find(session => session.id === sessionId)?.messages ?? [];
          if (after.some((message, index) => message.role === "assistant" && message !== before[index])) speakReply("", spoken, false);
        }
        turnFeedback.current = null;
      }
    }
  }

  const executeMessage = async (text: string, spoken: boolean, buttonChoice?: TaskChoice,
    importedDocument: ExtractedTimetableDocument | null = timetableDocument, speechConfidence?: number, notification = false, sourceLanguageCode?: string) => {
    const trimmed = text.trim();
    if (!trimmed || busy.current) return;
    const completionEpoch = getOfflineAccountEpoch(), completionNonce = getWakeSessionNonce();
    const priorClarification = pendingClarification.current;
    // A full-scope confirmation must be a deliberate typed or clicked action,
    // never a voice/notification echo of the assistant's own question.
    if (priorClarification?.kind === "scope-confirmation" && (spoken || notification) &&
        trimmed.toLocaleUpperCase() === "CONFIRM SCOPE") {
      speakReply("Please review the proposed steps on screen and tap Confirm scope. Nothing has changed.", spoken, false);
      return;
    }
    pendingClarification.current = null; // Consume once, even on local action, cancellation or failed transport.
    const latestTurn = sessionsRef.current.find(session => session.id === sessionId)?.messages.at(-1);
    const clarificationId = !importedDocument && !buttonChoice && latestTurn?.role === "assistant" && !latestTurn.issue &&
      typeof latestTurn.requestId === "string" && activeSessionRef.current === sessionId
      ? consumeClientClarification(priorClarification, {
        accountId: userId, conversationId: sessionId, epoch: completionEpoch, requestId: latestTurn.requestId,
      }) : undefined;

    if (reservedOfflineTaskCommand(trimmed)) {
      const reply="Offline task preparation is available only in Nova's unlocked native background voice session. Use the ordinary task command here. No task was queued.";
      completionPreview.current=null;
      setMessages((previous:Message[])=>[...previous,{role:"user",text:trimmed},{role:"assistant",text:reply}]); setInput(""); speakReply(reply,spoken,false);
      return;
    }
    if (reservedWorkflowCancellation(trimmed)) {
      const current=()=>embedded && androidWake.supported() && !document.hidden && getActiveOfflineUserId()===userId &&
        getOfflineAccountEpoch()===completionEpoch && getWakeSessionNonce()===completionNonce && activeSessionRef.current===sessionId;
      completionPreview.current=null;
      busy.current=true; setVoiceState("thinking");
      try {
        const reply=explicitWorkflowCancellation(trimmed) && !spoken && !notification && !importedDocument && !buttonChoice && current() ?
          await cancelReviewedContinuation(userId,completionNonce,current) : workflowCancellationGuidance(trimmed);
        if(getActiveOfflineUserId()===userId && getOfflineAccountEpoch()===completionEpoch && activeSessionRef.current===sessionId) {
          setMessages((previous:Message[])=>[...previous,{role:"user",text:trimmed},{role:"assistant",text:reply}]); setInput(""); speakReply(reply,spoken,false);
        }
      } finally { busy.current=false; setVoiceState("idle"); voiceSession.current.transition("idle"); }
      return;
    }
    if (reservedReminderHandoff(trimmed)) {
      const current=()=>embedded && androidWake.supported() && !document.hidden && getActiveOfflineUserId()===userId &&
        getOfflineAccountEpoch()===completionEpoch && getWakeSessionNonce()===completionNonce && activeSessionRef.current===sessionId;
      completionPreview.current=null;
      busy.current=true; setVoiceState("thinking");
      try {
        const allowed=!spoken && !notification && !importedDocument && !buttonChoice && current();
        const reply=allowed && explicitReminderHandoff(trimmed) ? await saveReviewedReminder(userId,completionNonce,current) :
          allowed && explicitReminderReconciliation(trimmed) ? await reconcileReviewedReminder(userId,completionNonce,current) :
          allowed && explicitReminderSchedule(trimmed) ? await scheduleReviewedReminder(userId,completionNonce,current,reviewedReminderSchedulePort) :
          allowed && explicitReminderScheduleRecovery(trimmed) ? await reconcileReviewedReminderSchedule(userId,completionNonce,current) : REMINDER_HANDOFF_GUIDANCE;
        if(getActiveOfflineUserId()===userId && getOfflineAccountEpoch()===completionEpoch && getWakeSessionNonce()===completionNonce && activeSessionRef.current===sessionId) {
          setMessages((previous:Message[])=>[...previous,{role:"user",text:trimmed},{role:"assistant",text:reply}]); setInput(""); speakReply(reply,spoken,false);
        }
      } finally { busy.current=false; setVoiceState("idle"); voiceSession.current.transition("idle"); }
      return;
    }
    if (reservedTaskGraph(trimmed)) {
      const current=()=>embedded && androidWake.supported() && !document.hidden && getActiveOfflineUserId()===userId &&
        getOfflineAccountEpoch()===completionEpoch && getWakeSessionNonce()===completionNonce && activeSessionRef.current===sessionId;
      completionPreview.current=null;
      busy.current=true; setVoiceState("thinking");
      try {
        const reply=!spoken && !notification && !importedDocument && !buttonChoice && current() ?
          await taskGraphCommand(userId,completionNonce,trimmed,current,()=>notifyReviewedGraphQueued(userId),fetch,{
            startFocus:(minutes,eligible)=>executeForegroundAlarmFocus(userId,{kind:"start",minutes,taskId:null,taskTitle:null},eligible),
            pauseMusic:eligible=>dispatchAudioCommandVerified({kind:"music",action:"pause"},eligible),
          },onlineAI) : TASK_GRAPH_GUIDANCE;
        if(getActiveOfflineUserId()===userId && getOfflineAccountEpoch()===completionEpoch && getWakeSessionNonce()===completionNonce && activeSessionRef.current===sessionId) {
          setMessages((previous:Message[])=>[...previous,{role:"user",text:trimmed},{role:"assistant",text:reply}]); setInput(""); speakReply(reply,spoken,false);
        }
      } finally { busy.current=false; setVoiceState("idle"); voiceSession.current.transition("idle"); }
      return;
    }
    if (reservedInventoryGraph(trimmed)) {
      const current=()=>embedded && androidWake.supported() && !document.hidden && getActiveOfflineUserId()===userId &&
        getOfflineAccountEpoch()===completionEpoch && getWakeSessionNonce()===completionNonce && activeSessionRef.current===sessionId;
      completionPreview.current=null;
      busy.current=true; setVoiceState("thinking");
      try {
        const reply=!spoken && !notification && !importedDocument && !buttonChoice && current() ?
          await inventoryGraphCommand(userId,completionNonce,trimmed,current) : INVENTORY_GRAPH_GUIDANCE;
        if(getActiveOfflineUserId()===userId && getOfflineAccountEpoch()===completionEpoch && getWakeSessionNonce()===completionNonce && activeSessionRef.current===sessionId) {
          setMessages((previous:Message[])=>[...previous,{role:"user",text:trimmed},{role:"assistant",text:reply}]); setInput(""); speakReply(reply,spoken,false);
        }
      } finally { busy.current=false; setVoiceState("idle"); voiceSession.current.transition("idle"); }
      return;
    }
    if (reservedReviewedRoutine(trimmed)) {
      const current=()=>embedded && androidWake.supported() && !document.hidden && getActiveOfflineUserId()===userId &&
        getOfflineAccountEpoch()===completionEpoch && getWakeSessionNonce()===completionNonce && activeSessionRef.current===sessionId;
      completionPreview.current=null;
      busy.current=true; setVoiceState("thinking");
      try {
        const reply=!spoken && !notification && !importedDocument && !buttonChoice && current() ?
          await reviewedRoutineCommand(userId,completionNonce,trimmed,current) : REVIEWED_ROUTINE_GUIDANCE;
        if(getActiveOfflineUserId()===userId && getOfflineAccountEpoch()===completionEpoch && getWakeSessionNonce()===completionNonce && activeSessionRef.current===sessionId) {
          setMessages((previous:Message[])=>[...previous,{role:"user",text:trimmed},{role:"assistant",text:reply}]); setInput(""); speakReply(reply,spoken,false);
        }
      } finally { busy.current=false; setVoiceState("idle"); voiceSession.current.transition("idle"); }
      return;
    }
    if (reservedInventoryHandoff(trimmed)) {
      const domain=explicitInventoryHandoff(trimmed);
      const current=()=>embedded && androidWake.supported() && !document.hidden && getActiveOfflineUserId()===userId &&
        getOfflineAccountEpoch()===completionEpoch && getWakeSessionNonce()===completionNonce && activeSessionRef.current===sessionId;
      completionPreview.current=null;
      busy.current=true; setVoiceState("thinking");
      try {
        const reply=domain && !spoken && !notification && !importedDocument && !buttonChoice && current() ?
          await readReviewedInventory(userId,completionNonce,domain,current) : INVENTORY_HANDOFF_GUIDANCE;
        if(getActiveOfflineUserId()===userId && getOfflineAccountEpoch()===completionEpoch && getWakeSessionNonce()===completionNonce && activeSessionRef.current===sessionId) {
          setMessages((previous:Message[])=>[...previous,{role:"user",text:trimmed},{role:"assistant",text:reply}]); setInput(""); speakReply(reply,spoken,false);
        }
      } finally { busy.current=false; setVoiceState("idle"); voiceSession.current.transition("idle"); }
      return;
    }
    if (reservedAudioHandoff(trimmed)) {
      const current=()=>embedded && androidWake.supported() && !document.hidden && getActiveOfflineUserId()===userId &&
        getOfflineAccountEpoch()===completionEpoch && getWakeSessionNonce()===completionNonce && activeSessionRef.current===sessionId;
      completionPreview.current=null;
      busy.current=true; setVoiceState("thinking");
      try {
        const reply=explicitAudioHandoff(trimmed) && !spoken && !notification && !importedDocument && !buttonChoice && current() ?
          await continueReviewedAudio(userId,completionNonce,current,eligible=>dispatchAudioCommandVerified({kind:"music",action:"pause"},eligible)) : AUDIO_HANDOFF_GUIDANCE;
        if(getActiveOfflineUserId()===userId && getOfflineAccountEpoch()===completionEpoch && activeSessionRef.current===sessionId) {
          setMessages(previous=>[...previous,{role:"user",text:trimmed},{role:"assistant",text:reply}]); setInput(""); speakReply(reply,spoken,false);
        }
      } finally { busy.current=false; setVoiceState("idle"); voiceSession.current.transition("idle"); }
      return;
    }
    // Explicit typed foreground continuation only. Never send this command to a provider.
    if (reservedFocusHandoff(trimmed)) {
      const minutes=reviewedFocusRequest(trimmed);
      const current=()=>embedded && androidWake.supported() && !document.hidden && getActiveOfflineUserId()===userId &&
        getOfflineAccountEpoch()===completionEpoch && getWakeSessionNonce()===completionNonce && activeSessionRef.current===sessionId;
      completionPreview.current=null;
      busy.current=true; setVoiceState("thinking");
      try {
        const reply=minutes && !spoken && !notification && !importedDocument && !buttonChoice && current() ? await continueReviewedFocus(userId,completionNonce,minutes,current,executeForegroundAlarmFocus) :
          "To start a reviewed timer, check workflow status and type start reviewed focus for the reviewed number of minutes in the foreground Android app.";
        if(getActiveOfflineUserId()===userId && getOfflineAccountEpoch()===completionEpoch && activeSessionRef.current===sessionId) {
          setMessages(previous=>[...previous,{role:"user",text:trimmed},{role:"assistant",text:reply}]); setInput(""); speakReply(reply,spoken,false);
        }
      } finally { busy.current=false; setVoiceState("idle"); voiceSession.current.transition("idle"); }
      return;
    }
    const priorCompletion = completionPreview.current;
    completionPreview.current = null; // one next-turn attempt only; never revived by chat text
    const confirmingCompletion = isCompletionConfirmation(trimmed);
    const completionControlRequest = completionControl(trimmed);
    const explicitReviewProtocol = !importedDocument && !buttonChoice ? reviewActionRequest(trimmed) : null;
    let effectivePlannerMode = plannerMode.current?.accountId === userId ? plannerMode.current.v2 : undefined;
    const explicitSpeechControl = isRepeatResponseRequest(trimmed) || isStopSpeakingRequest(trimmed) || isWaitRequest(trimmed) ||
      isContinueSpeakingRequest(trimmed) || (spoken && (/^(?:stop listening|end conversation)[.!?]*$/i.test(trimmed.replace(/\s+/g, " ")) ||
        embedded && androidWake.supported() && isRecitationCommand(trimmed)));
    if (onlineAI && effectivePlannerMode === undefined && !buttonChoice && !confirmingCompletion &&
        !completionControlRequest && explicitReviewProtocol === null && !explicitSpeechControl) {
      // Unknown mode can follow a provider change or rollout update. Refresh
      // once before interpreting ordinary speech, without sending the message.
      const accountAtLookup = getActiveOfflineUserId();
      busy.current = true;
      try {
        const response = await fetch("/api/assistant/connection", { cache: "no-store", signal: AbortSignal.timeout(5_000),
          headers: { "X-Karma-Account": userId } });
        const status = jsonObject(await response.json().catch(() => null));
        if (response.ok && status?.enabled === true && typeof status.v2PlannerEnabled === "boolean" &&
            activeSessionRef.current === sessionId && getActiveOfflineUserId() === accountAtLookup &&
            getOfflineAccountEpoch() === completionEpoch) {
          effectivePlannerMode = status.v2PlannerEnabled;
          plannerMode.current = {accountId: userId, v2: effectivePlannerMode};
        }
      } catch { /* Unknown rollout retains legacy routing; transport still checks sync conservatively. */ }
      finally { busy.current = false; }
      if (activeSessionRef.current !== sessionId || getActiveOfflineUserId() !== accountAtLookup ||
          getOfflineAccountEpoch() !== completionEpoch) return;
    }
    const v2SemanticRouting = shouldUseV2SemanticRouting({onlineEnabled: onlineAI, v2PlannerEnabled: effectivePlannerMode,
      explicitLocalChoice: Boolean(buttonChoice), explicitReviewedProtocol: explicitReviewProtocol !== null});
    const clarifiedCreation = !v2SemanticRouting && !clarificationId && !importedDocument && !buttonChoice
      ? resolveCreationClarification(messages.map(message => ({ role: message.role, content: message.text })), trimmed)
      : null;
    const compositionCreation = clarifiedCreation ?? (!v2SemanticRouting && !importedDocument && !buttonChoice ? explicitCreationIntent(trimmed) : null);
    const clarifiedCreationRequest = creationIntentRequest(clarifiedCreation);
    const unsupportedCondition = !v2SemanticRouting && !importedDocument && !buttonChoice && unresolvedMutationConstraint(trimmed);
    const useCompositionRoute = Boolean(compositionCreation) || unsupportedCondition || Boolean(clarificationId);
    const aiQuestion = v2SemanticRouting ? null : explicitAIQuestion(trimmed);
    const reviewRequest = importedDocument || buttonChoice || useCompositionRoute ? null : reviewActionRequest(trimmed);
    const batchInput = reviewRequest ?? aiQuestion ?? trimmed;
    const workflow = !v2SemanticRouting && !useCompositionRoute && !importedDocument && !buttonChoice && !isWorkflowEnvelope(batchInput) ? parseLocalWorkflow(batchInput) : null;
    const batchRequest = !v2SemanticRouting && !useCompositionRoute && !importedDocument && !buttonChoice && (!!workflow || localWorkflowCandidate(batchInput) || reviewedBatchCandidate(batchInput) || compoundActionCandidate(batchInput));
    const batch = batchRequest ? parseReviewedBatch(batchInput) : null;
    const actionQuestion = !v2SemanticRouting && !useCompositionRoute && !workflow && !isWorkflowEnvelope(batchInput) && !batch && !importedDocument && !buttonChoice ? actionPlannerQuestion(trimmed) : null;
    const needsActionPlan = actionQuestion !== null;
    const namedRequest = v2SemanticRouting ? null : batch ? parseNamedAction(batchCommand(batch)) : importedDocument || buttonChoice || useCompositionRoute || needsActionPlan || batchRequest ? null : reviewRequest !== null ? parseNamedAction(reviewRequest) : (parseNamedCompletion(aiQuestion ?? trimmed) ?? (aiQuestion ? parseNamedEdit(aiQuestion) : null));
    const needsCompletionPlan = !v2SemanticRouting && !useCompositionRoute && !importedDocument && !buttonChoice && reviewRequest === null && !namedRequest && !batchRequest && !needsActionPlan && isBackgroundCompletionRequest(aiQuestion ?? trimmed);
    if (spoken && /^(?:stop listening|end conversation)[.!?]*$/i.test(trimmed.replace(/\s+/g, " "))) {
      stopVoiceTurn(); return;
    }
    // Do this before creating a request ID, transcript entry, provider context or mutation.
    if (spoken && embedded && androidWake.supported() && isRecitationCommand(trimmed)) {
      const correlationId = pendingWakeCorrelationId.current ?? crypto.randomUUID();
      pendingWakeCorrelationId.current = null;
      if (getActiveOfflineUserId() !== userId || activeSessionRef.current !== sessionId) {
        logDiagnostic({ kind: "recitation", outcome: "failed", code: "session-transition", correlationId });
        setChatNotice("The conversation changed. Try Recite again in the current chat.");
        voiceSession.current.transition("idle");
        setVoiceState("idle"); return;
      }
      // Exact, finalized local playback control. It cannot submit a provider turn or
      // authorize a mutation. Native speech still enforces the unlocked-device policy.
      if (!voiceSession.current.hasAcceptedTranscript()) {
        logDiagnostic({ kind: "recitation", outcome: "failed", code: "session-transition", correlationId, speechConfidence });
        setChatNotice("The listening turn expired. Say Recite again.");
        voiceSession.current.transition("idle");
        setVoiceState("idle"); return;
      }
      const latest = sessionsRef.current.find(session => session.id === sessionId)?.messages ?? [];
      const reply = latestRecitableReply(latest);
      const readable = reply && cleanSpokenText(reply, Infinity);
      if (!readable) {
        logDiagnostic({ kind: "recitation", outcome: "failed", code: "no-reply", correlationId });
        setChatNotice("There is no readable assistant reply in this conversation yet.");
        voiceSession.current.transition("idle");
        setVoiceState("idle"); return;
      }
      logDiagnostic({ kind: "recitation", outcome: "started", correlationId, speechConfidence });
      speakReply(readable, true, true, true, correlationId);
      return;
    }
    const sensitiveActionReply = unsupportedSensitiveActionReply(trimmed);
    if (sensitiveActionReply) {
      setMessages(previous => [...previous, { role: "assistant", text: sensitiveActionReply }]);
      speakReply(sensitiveActionReply, spoken, false);
      return;
    }
    busy.current = true;
    setVoiceState("thinking");
    const { contextMessages, history, latestAssistant, latestPendingApprovals, approvalFollowUp, staleApprovals } =
      prepareAssistantTurn(messages, trimmed);
    const requestId = crypto.randomUUID();
    const accountAtDispatch = getActiveOfflineUserId();
    const stillCurrentAccount = () => getActiveOfflineUserId() === accountAtDispatch && (!accountAtDispatch || accountAtDispatch === userId);
    const wakeCorrelationId = pendingWakeCorrelationId.current ?? undefined;
    pendingWakeCorrelationId.current = null;
    logDiagnostic({ kind: "chat", outcome: "started", requestId, correlationId: wakeCorrelationId });
    let requestSent = false;
    const promptMessage: Message = { role: "user", text: importedDocument ? `${trimmed}\n[Timetable document: ${importedDocument.name}]` : trimmed, requestId };
    if (!confirmingCompletion && !completionControlRequest && !namedRequest && reviewRequest === null && !needsCompletionPlan && !needsActionPlan && latestAssistant && latestPendingApprovals.length === 1 && approvalFollowUp) {
      if (spoken && !voiceSession.current.isConfidentForApproval(speechConfidence)) {
        const reply = "I didn’t hear a clear enough confirmation. The proposed action is still waiting; please say approve again clearly or use the button.";
        setMessages(previous => [...previous, promptMessage, { role: "assistant", text: reply }]);
        voiceSession.current.transition("idle");
        busy.current = false;
        setVoiceState("idle");
        return;
      }
      busy.current = true;
      setVoiceState("thinking");
      setMessages(previous => [...previous, promptMessage]);
      setInput("");
      const approvalId = latestPendingApprovals[0].approvalId;
      if (approvalFollowUp === "approve") {
        await approve(approvalId);
      } else {
        try {
          const response = await fetch("/api/assistant/approve/cancel", { method: "POST",
            headers: { "Content-Type": "application/json", "X-Karma-Account": userId }, body: JSON.stringify({ approvalId }) });
          const result = jsonObject(await response.json().catch(() => null));
          if (!response.ok) throw new Error(typeof result?.error === "string" ? result.error : "I couldn’t confirm cancellation.");
          setMessages(previous => previous.map(message => message === latestAssistant ? { ...message,
            approvals: message.approvals?.map(action => action.approvalId === approvalId ? { ...action, stale: true } : action) } : message));
          setMessages(previous => [...previous, { role: "assistant", text: "Cancelled that pending approval. No proposed changes were applied." }]);
        } catch (error) {
          setMessages(previous => [...previous, { role: "assistant", text: error instanceof Error ? error.message : "I couldn’t confirm cancellation." }]);
        }
      }
      busy.current = false;
      setVoiceState("idle");
      voiceSession.current.transition("idle");
      return;
    }
    // A new prompt may correct or replace an unapproved plan. Expire all pending previews
    // before the next request so an older plan cannot still be approved afterward.
    setMessages(prev => [...supersedeAssistantPreviews(prev), promptMessage]);
    // Only submitted user text; exclude documents, approval choices and low-confidence speech.
    if (!v2SemanticRouting && !useCompositionRoute && !confirmingCompletion && !completionControlRequest && !namedRequest && !needsCompletionPlan && !needsActionPlan && !batchRequest && reviewRequest === null && !importedDocument && !buttonChoice && (!spoken || speechConfidence === undefined || speechConfidence >= 0.7)) {
      void learnAutomaticPreference(trimmed, userId, getActiveOfflineUserId);
    }
    setInput("");
    if (staleApprovals.length) {
      const invalidations = await Promise.all(staleApprovals.map(async approvalId => {
        try {
          const response = await fetch("/api/assistant/approve/cancel", { method: "POST",
            headers: { "Content-Type": "application/json", "X-Karma-Account": userId },
            body: JSON.stringify({ approvalId }) });
          return response.ok;
        } catch { return false; }
      }));
      if (invalidations.some(ok => !ok)) setMessages(previous => [...previous, { role: "assistant",
        text: "I marked the previous previews as superseded here, but could not confirm that Karma expired every old approval. Do not approve an older proposal; request a fresh preview." }]);
    }

    // Keep explicit tier batches and condition-bearing mutations out of legacy
    // local or background fast paths. Supersede older approvals as usual first.
    if (useCompositionRoute && (compositionCreation?.kind === "clarify" || unsupportedCondition || !onlineAI)) {
      const reply = compositionCreation?.kind === "clarify" ? compositionCreation.reply : unsupportedCondition
        ? "This condition or future trigger is not yet supported by the immediate planner. Nothing was changed."
        : "Turn on Online AI to prepare this task plan. No local task was created.";
      setMessages(previous => [...previous, { role: "assistant", text: reply }]);
      busy.current = false;
      setVoiceState("idle");
      voiceSession.current.transition("idle");
      speakReply(reply, spoken, false);
      return;
    }

    // Reserve this exact local control and all single named completion requests before
    // generic chat routing. Ordinary, clearly named actions do not need a provider.
    if (confirmingCompletion || completionControlRequest || namedRequest || needsCompletionPlan || needsActionPlan || batchRequest || reviewRequest !== null) {
      const epoch = completionEpoch, nonce = completionNonce;
      const current = () => getActiveOfflineUserId() === userId && getOfflineAccountEpoch() === epoch &&
        activeSessionRef.current === sessionId && getWakeSessionNonce() === nonce;
      let feedback = "The active conversation or account changed. No new completion was submitted.";
      let arm: (() => void) | undefined;
      const presentDraft = (draft: CompletionDraft) => {
        feedback = describeCompletionDraft(draft);
        arm = () => {
          if (current() && !document.hidden && Date.now() < draft.expires) completionPreview.current = {
            account: userId, epoch, session: sessionId, nonce, draft, expires: Math.min(draft.expires, Date.now() + 45_000),
          };
        };
      };
      try {
        let plan: NamedAction | null = namedRequest;
        let plannedWorkflow = workflow;
        const proposed = !!aiQuestion || needsCompletionPlan || needsActionPlan || batchRequest || reviewRequest !== null;
        if (confirmingCompletion) {
          if (!priorCompletion || priorCompletion.account !== userId || priorCompletion.epoch !== epoch || priorCompletion.session !== sessionId ||
              priorCompletion.nonce !== nonce || priorCompletion.expires <= Date.now() || !current()) {
            feedback = "There is no active action proposal in this conversation. Say resume action to review a saved proposal, or ask again. Nothing has changed.";
          } else if (priorCompletion.draft.plan.kind === "workflow") {
            const result=await queueReviewedWorkflow(userId,nonce,priorCompletion.draft.proof,requestId,current);
            feedback=result==="saved" ? workflowQueuedReply(priorCompletion.draft.proof.command) : result==="stale" ? "The workflow expired or a task changed. Review the affected tasks again. Nothing new was queued." :
              "I could not verify the workflow confirmation. Check the affected tasks and sync status before retrying.";
          } else {
            const draft = await completionDrafts.claim(userId, nonce, priorCompletion.draft.proof, current);
            if (!draft || draft.plan.kind === "workflow" || !current()) feedback = "The action proposal expired or was already consumed. Check the task before requesting another proposal.";
            else {
              const command = actionLocalCommand(draft.plan);
              if (command) feedback = (await runLocalTaskCommand(userId, command, undefined, draft.proof.target,
                undefined, { plan: draft.plan, target: draft.proof.target, current })).text;
              else feedback = "That proposal is no longer supported. Nothing changed.";
            }
          }
        } else if (completionControlRequest && current()) {
          if (completionControlRequest === "discard") {
            const discarded = await completionDrafts.discard(userId, nonce, current);
            feedback = discarded ? "Discarded the pending action. Nothing changed." : "There is no valid saved action proposal.";
          } else {
            const snapshot = await getOfflineSnapshot(userId);
            if (current() && snapshot.userProfile?.id === userId) {
              const draft = await completionDrafts.resume(userId, nonce, snapshot.tasks, current);
              if (draft && current()) presentDraft(draft);
              else feedback = "There is no valid saved action proposal. Ask for a fresh one. Nothing changed.";
            }
          }
        } else if (current()) {
          if (proposed) await completionDrafts.discard(userId, nonce, current);
          if (!workflow && batchRequest && !plan && !needsActionPlan) feedback = "I can review distinct edits to one exactly named task, or two independent exact edits to different ordinary tasks. Split other requests into separate reviewed actions. Nothing changed.";
          else if (!workflow && reviewRequest !== null && !plan && !needsActionPlan) feedback = "Review requires a supported, exactly named action. Nothing changed.";
          if (needsCompletionPlan || needsActionPlan) {
            if (!onlineAI) feedback = "Online AI is disabled. Use a supported exact action command to proceed locally. Nothing changed.";
            else {
              // Same tool-free planner as the independent service. Never submit this
              // request to the effect-bearing chat endpoint or retry it on a timeout.
              const question = actionQuestion ?? aiQuestion ?? trimmed;
              const controller = new AbortController();
              onlineRequest.current = controller;
              activeRequestId.current = requestId;
              try {
                const response = await fetch("/api/assistant/background-text", { method: "POST", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(45_000)]),
                  headers: { "Content-Type": "application/json", "X-Karma-Account": userId },
                  body: JSON.stringify({ message: question, requestId, startBefore: Date.now() + 20_000, backgroundPurpose: needsActionPlan ? ACTION_PLAN_PROTOCOL : "completion-plan-v1" }) });
                const value = jsonObject(await response.json().catch(() => null));
                const parsed = response.ok && value?.success === true && value.mode === (needsActionPlan ? ACTION_PLAN_PROTOCOL : "completion-plan-v1") && value.requestId === requestId &&
                  value.workflowStatus === "COMPLETED" && !value.issue && Array.isArray(value.toolResults) && !value.toolResults.length && typeof value.reply === "string"
                  ? (needsActionPlan ? backgroundActionToProposal(value.reply, question) : parseBackgroundCompletionPlan(value.reply, question)) : null;
                if (parsed && parsed.kind !== "none" && current() && !controller.signal.aborted) {
                  if (parsed.kind === "workflow") plannedWorkflow = parsed;
                  else plan = parsed;
                }
                else feedback = value?.issue === "provider-timeout" ? "The AI provider timed out. Nothing changed." :
                  "I could not identify a complete supported action proposal. Say the exact title and requested change. Nothing changed.";
              } catch { feedback = "The action planner did not respond. No Karma action was performed."; }
              finally { onlineRequest.current = null; activeRequestId.current = null; }
            }
          }
          if (plannedWorkflow && current()) {
            const snapshot = await getOfflineSnapshot(userId);
            const targets = current() && snapshot.userProfile?.id === userId ? resolveLocalWorkflow(plannedWorkflow, snapshot.tasks) : null;
            if (!targets) feedback = "Reviewed ordinary tasks must have unique exact titles and unchanged versions. Nothing changed.";
            else {
              const draft = await completionDrafts.saveWorkflow(userId, nonce, requestId, plannedWorkflow, targets, current);
              if (draft && current()) presentDraft(draft);
              else feedback = "I could not save the workflow proposal. Nothing changed.";
            }
          } else if (plan && current()) {
            const snapshot = await getOfflineSnapshot(userId);
            if (current() && snapshot.userProfile?.id === userId) {
              const resolved = resolveNamedAction(plan, snapshot.tasks);
              if ("text" in resolved) feedback = resolved.text;
              else if (proposed) {
                const draft = await completionDrafts.save(userId, nonce, requestId, plan, resolved.target, current);
                if (draft && current()) presentDraft(draft);
                else feedback = "I could not save the action proposal. Nothing changed.";
              } else {
                const command = actionLocalCommand(plan);
                if (command) feedback = (await runLocalTaskCommand(userId, command, undefined, resolved.target,
                  undefined, { plan, target: resolved.target })).text;
              }
            }
          }
        }
      } catch { feedback = "I could not verify the action. Check the task and sync status before retrying."; }
      finally { busy.current = false; onlineRequest.current = null; activeRequestId.current = null; }
      if (!current()) { voiceSession.current.transition("idle"); setVoiceState("idle"); return; }
      conversation.current = { accountId: userId, lastLocalResponse: feedback };
      setMessages(previous => [...previous, { role: "assistant", text: feedback }]);
      if (arm && !spoken) arm();
      speakReply(feedback, spoken, true, false, undefined, undefined, spoken ? arm : undefined);
      return;
    }

    if (isRepeatResponseRequest(trimmed)) {
      const previous = [...contextMessages].reverse().find(message => message.role === "assistant" && !message.issue && message.text.trim());
      const reply = previous?.text ?? "I haven’t answered anything in this chat yet.";
      setMessages(current => [...current, { role: "assistant", text: reply }]);
      busy.current = false;
      speakReply(reply, spoken, false);
      return;
    }

    if (isStopSpeakingRequest(trimmed)) {
      speechRun.current++;
      stopSpeaking();
      voiceSession.current.interrupt();
      voiceSession.current.cancel();
      setSpeechPaused(false);
      endFollowUpSession();
      stopListenRef.current?.();
      stopListenRef.current = null;
      const reply = "Okay, I’ll stop speaking.";
      setMessages(current => [...current, { role: "assistant", text: reply }]);
      busy.current = false;
      setVoiceState("idle");
      return;
    }

    if (isWaitRequest(trimmed)) {
      if (voiceState === "speaking" && pauseSpeaking()) {
        setSpeechPaused(true);
        setVoiceState("idle");
        setMessages(current => [...current, { role: "assistant", text: "Paused. Say ‘continue’ to resume speaking, or ‘stop talking’ to stop." }]);
      } else {
        const reply = "I’m here. Take your time; I haven’t sent or changed anything.";
        setMessages(current => [...current, { role: "assistant", text: reply }]);
        speakReply(reply, spoken, false);
      }
      busy.current = false;
      return;
    }

    if (isContinueSpeakingRequest(trimmed)) {
      if (speechPaused && resumeSpeaking()) {
        setSpeechPaused(false);
        setVoiceState("speaking");
      } else {
        const reply = "There isn’t a paused spoken reply to continue.";
        setMessages(current => [...current, { role: "assistant", text: reply }]);
        speakReply(reply, spoken, false);
      }
      busy.current = false;
      return;
    }

    try {
      const phrase = normalizeUtterance(trimmed);
      const lower = phrase.toLowerCase();
      if (conversation.current.accountId !== userId) conversation.current = { accountId: userId };
      const localInterpretation = v2SemanticRouting ? null : interpretLocalRequest(trimmed);
      const referencesTaskResult = localInterpretation?.actions.some(action => "target" in action && taskReference(action.target) !== null);
      if (v2SemanticRouting || !isContextualTaskTitleQuery(phrase) && !referencesTaskResult) {
        // A task list only anchors the next immediate referential follow-up.
        // New topics must not keep old task IDs alive as implicit context.
        conversation.current = { ...conversation.current, taskIds: undefined, references: undefined };
      }
      const pendingRoutineDraft = [...messages].reverse().find(message => message.role === "assistant" &&
        message.routineDraft && !message.routineDraft.saved && !message.routineDraft.cancelled && !message.routineDraft.outcomeUnknown);
      const pendingRoutine = pendingRoutineDraft?.routineDraft;
      const routineFollowUp = pendingRoutine ? parseRoutineDraftFollowUp(phrase, pendingRoutine.name) : null;
      if (pendingRoutineDraft && pendingRoutine && routineFollowUp === "save") {
        const saved = await saveRoutineDraft(pendingRoutineDraft);
        if (!saved) { busy.current = false; return; }
        setMessages(previous => [...previous, { role: "assistant", text: `I saved “${pendingRoutine.name}”. You can now ask me to run it; I’ll show a separate run preview.` }]);
        busy.current = false;
        speakReply(`I saved ${pendingRoutine.name}.`, spoken, false);
        return;
      }
      if (pendingRoutineDraft && pendingRoutine && routineFollowUp === "cancel") {
        setMessages(previous => previous.map(item => item === pendingRoutineDraft && item.routineDraft
          ? { ...item, routineDraft: { ...item.routineDraft, cancelled: true } } : item));
        setMessages(previous => [...previous, { role: "assistant", text: `I cancelled the unsaved “${pendingRoutine.name}” draft. It was not saved.` }]);
        busy.current = false;
        return;
      }
      if (pendingRoutineDraft && pendingRoutine && routineFollowUp === "run") {
        const reply = `“${pendingRoutine.name}” is still an unsaved draft. Save it first, then ask me to run it. I haven’t created a second routine.`;
        setMessages(previous => [...previous, { role: "assistant", text: reply }]);
        busy.current = false;
        speakReply(reply, spoken, false);
        return;
      }
      const preferenceCommand = parsePreferenceCommand(phrase);
      if (preferenceCommand) {
        const ephemeralPreferences = conversation.current.accountId === userId ? conversation.current.ephemeralPreferences ?? [] : [];
        conversation.current = { accountId: userId, ephemeralPreferences };
        let reply = "I couldn’t load saved preferences. No preferences or tasks were changed.";
        try {
          const response = await fetch("/api/assistant/memory", { headers: { "X-Karma-Account": userId }, cache: "no-store" });
          const data = jsonObject(await response.json().catch(() => null));
          if (!response.ok || !Array.isArray(data?.memories)) throw new Error(typeof data?.error === "string" ? data.error : "Preferences are unavailable.");
          const memories = data.memories.flatMap(value => { const row = jsonObject(value); return row && typeof row.id === "string" &&
            typeof row.content === "string" && typeof row.scope === "string" ? [{ id: row.id, content: row.content, scope: row.scope }] : []; });
          if (preferenceCommand.kind === "read") {
            const terms = preferenceCommand.query?.toLocaleLowerCase().split(/\s+/).filter(word => word.length > 2) ?? [];
            const available = data.enabled ? memories : ephemeralPreferences;
            const matches = preferenceCommand.query ? available.filter(item => terms.some(term => item.content.toLocaleLowerCase().includes(term))) : available;
            reply = matches.length ? `${data.enabled ? "Saved preferences" : "Preferences for this conversation only (memory is off)"}:\n${matches.map(item => `• ${item.content}`).join("\n")}`
              : data.enabled ? "I couldn’t find a matching saved preference." : "Nova memory is off, and there is no matching preference in this conversation.";
          } else if (!data.enabled) {
            const target = preferenceCommand.target.toLocaleLowerCase();
            const refersToPriorPreference = isContextualPreferenceTarget(target);
            const priorAssistantText = [...messages].reverse().find(item => item.role === "assistant")?.text.toLocaleLowerCase() ?? "";
            const matches = ephemeralPreferences.filter(item => refersToPriorPreference
              ? priorAssistantText.includes(item.content.toLocaleLowerCase()) || ephemeralPreferences.length === 1
              : item.content.toLocaleLowerCase() === target || item.content.toLocaleLowerCase().includes(target));
            if (matches.length !== 1) reply = matches.length
              ? `I found ${matches.length} preferences in this conversation. Tell me which wording to change or remove.`
              : "I can’t identify that preference in this conversation, so nothing was changed.";
            else if (preferenceCommand.kind === "remove") {
              conversation.current.ephemeralPreferences = ephemeralPreferences.filter(item => item !== matches[0]);
              reply = `Removed that preference from this conversation only: “${matches[0].content}”. No saved memory or task was changed.`;
            } else {
              conversation.current.ephemeralPreferences = ephemeralPreferences.map(item => item === matches[0]
                ? { ...item, content: preferenceCommand.content } : item);
              reply = `Updated the preference for this conversation only to “${preferenceCommand.content}”. No saved memory or task was changed.`;
            }
          } else {
            const target = preferenceCommand.target.toLocaleLowerCase();
            const refersToPriorPreference = isContextualPreferenceTarget(target);
            const priorAssistantText = [...messages].reverse().find(item => item.role === "assistant")?.text.toLocaleLowerCase() ?? "";
            const referenced = refersToPriorPreference ? memories.filter(item => priorAssistantText.includes(item.content.toLocaleLowerCase())) : [];
            const matches = refersToPriorPreference
              ? referenced.length === 1 ? referenced : memories.length === 1 ? memories : []
              : memories.filter(item => item.content.toLocaleLowerCase() === target || item.content.toLocaleLowerCase().includes(target));
            if (matches.length !== 1) reply = matches.length ? `I found ${matches.length} matching preferences. Tell me the exact saved wording to change or remove.`
              : refersToPriorPreference ? "I can’t tell which saved preference you mean. Name the preference, and I’ll leave all data unchanged until then."
                : "I couldn’t find that saved preference. I haven’t changed or deleted anything.";
            else if (preferenceCommand.kind === "remove") {
              const removed = await fetch("/api/assistant/memory", { method: "DELETE", headers: { "Content-Type": "application/json", "X-Karma-Account": userId }, body: JSON.stringify({ id: matches[0].id }) });
              const result = jsonObject(await removed.json().catch(() => null));
              reply = removed.ok && result?.deleted === true ? `Removed the saved preference “${matches[0].content}”. No task was changed.`
                : typeof result?.error === "string" ? result.error : "I couldn’t confirm the preference removal.";
            } else if (!data.enabled) reply = "Nova memory is off, so I didn’t update the saved preference. Turn memory on in Assistant settings first.";
            else {
              const updated = await fetch("/api/assistant/memory", { method: "PUT", headers: { "Content-Type": "application/json", "X-Karma-Account": userId },
                body: JSON.stringify({ id: matches[0].id, content: preferenceCommand.content, scope: matches[0].scope }) });
              const result = jsonObject(await updated.json().catch(() => null)); const record = jsonObject(result?.memory);
              reply = updated.ok && typeof record?.content === "string" ? `Updated that saved preference to “${record.content}”. No task was changed.`
                : typeof result?.error === "string" ? result.error : "I couldn’t confirm the preference update.";
            }
          }
        } catch (error) { reply = error instanceof Error ? error.message : reply; }
        setMessages(previous => [...previous, { role: "assistant", text: reply }]);
        busy.current = false;
        speakReply(reply, spoken, false);
        return;
      }
      if (/^(?:skar[, ]+)?remember(?: that)? i (?:prefer|like|want)\b/i.test(trimmed)) {
        const preference = explicitPreferenceFromUtterance(trimmed);
        let reply = "I couldn’t save that preference. Check that it is under 500 characters and doesn’t include a password, key, token, or payment number.";
        if (preference) {
          const scope = /\b(?:study|class|schedule|morning|evening|time|weekday|weekend)\b/i.test(preference) ? "schedule" :
            /\b(?:focus|break|task|work session)\b/i.test(preference) ? "focus" :
              /\b(?:reply|answer|explain|short|detailed|tone|language)\b/i.test(preference) ? "communication" : "general";
          try {
            const response = await fetch("/api/assistant/memory", { method: "POST",
              headers: { "Content-Type": "application/json", "X-Karma-Account": userId },
              body: JSON.stringify({ content: preference, scope }) });
            const result = jsonObject(await response.json().catch(() => null));
            const savedMemory = jsonObject(result?.memory);
            reply = response.ok && typeof savedMemory?.id === "string" && savedMemory.content === preference
              ? `Saved that preference: “${savedMemory.content}”. I’ll use it in relevant requests when Nova memory is enabled.` : response.status === 409 ?
              "Nova memory is off, so I didn’t save that preference. I can use it only in this conversation; it won’t be carried into future chats." :
              typeof result?.error === "string" ? result.error : "Could not save that preference.";
            if (response.status === 409) {
              const current = conversation.current.accountId === userId ? conversation.current.ephemeralPreferences ?? [] : [];
              conversation.current = { ...conversation.current, accountId: userId,
                ephemeralPreferences: [...current.filter(item => item.content.toLocaleLowerCase() !== preference.toLocaleLowerCase()), { content: preference, scope }] };
            }
          } catch { reply = "Could not reach Karma to save that preference."; }
        }
        setMessages(prev => [...prev, { role: "assistant", text: reply }]);
        speakReply(reply, spoken, false);
        return;
      }
      if (isPreferenceManagementMutation(trimmed)) {
        conversation.current = { accountId: userId };
        const reply = "I haven’t changed or deleted any tasks. To manage saved preferences, open Assistant settings → Nova memory; when memory is off, preferences remain only in this conversation.";
        setMessages(prev => [...prev, { role: "assistant", text: reply }]);
        speakReply(reply, spoken, false);
        return;
      }
      const asksPreviousOutcome = /^(?:did that happen|did it happen|did you do that|was that saved|did it save|did it go through)$/.test(lower);
      const localFollowUp = classifyLocalFollowUp(trimmed);
      const asksWhatChanged = localFollowUp === "what-changed";
      const localChangeAnswer = asksWhatChanged ? formatLocalChangeFollowUp(
        conversation.current.lastLocalAction, conversation.current.lastLocalResponse) : null;
      const targetOperation = (asksPreviousOutcome || (asksWhatChanged && !localChangeAnswer))
        ? [...messages].reverse().find(message => message.role === "assistant" && message.requestId &&
          (asksWhatChanged ? message.approvals?.some(action => action.applied) || ["COMMITTED", "COMPLETED", "PARTIALLY_COMMITTED"].includes(message.workflowStatus ?? "")
            : message.outcomeUnknown)) : undefined;
      if (localChangeAnswer) {
        setMessages(prev => [...prev, { role: "assistant", text: localChangeAnswer }]);
        speakReply(localChangeAnswer, spoken);
        return;
      }
      const uncertainRequest = targetOperation;
      if (uncertainRequest?.requestId) {
        const [actions, workflow] = await Promise.all([
          fetchActionReceipt(userId, uncertainRequest.requestId), fetchAssistantWorkflow(userId, uncertainRequest.requestId),
        ]);
        const recoveredApprovals = Array.isArray(workflow?.approvals) ? workflow.approvals.flatMap(value => {
          const row = jsonObject(value);
          return typeof row?.approvalId === "string" && Array.isArray(row.changes)
            ? [{ approvalId: row.approvalId, changes: row.changes as Approval["changes"] }] : [];
        }) : [];
        if (recoveredApprovals.length) setMessages(previous => previous.map(item => item === uncertainRequest ? { ...item, approvals: recoveredApprovals,
          workflowId: typeof workflow?.workflowId === "string" ? workflow.workflowId : item.workflowId, workflowStatus: "AWAITING_APPROVAL" } : item));
        const changedDetails = actions?.flatMap(action => (action.changes ?? []).flatMap(change => {
          const fields = change.fields.map(field => {
            const label = field.field.replace(/[A-Z]/g, letter => ` ${letter.toLowerCase()}`);
            const value = typeof field.value === "string" ? field.value : String(field.value);
            return `${label}: ${value}`;
          });
          return fields.length ? [`${change.title ? `“${change.title}”` : "Task"} — ${fields.join(", ")}`] : [];
        })) ?? [];
        const reply = asksWhatChanged
          ? changedDetails.length ? `I verified these saved changes: ${changedDetails.join("; ")}.` : recoveredApprovals.length
            ? "That request is still awaiting approval; no change has been committed yet."
            : workflow?.status === "OUTCOME_UNKNOWN" || workflow?.status === "PARTIALLY_COMMITTED"
              ? "I can’t confirm every change yet. The workflow has a partial or uncertain outcome; check its status before retrying."
              : "I couldn’t find a confirmed change for that request, so I won’t guess what changed."
          : recoveredApprovals.length
          ? "I found the saved preview. Review it here and approve it if you still want those changes."
          : actions?.length
          ? `Yes. I verified ${actions.map(action => action.title ? `“${action.title}”` : action.tool.replaceAll("_", " ")).join(" and ")} was saved.`
          : workflow?.status === "PARTIALLY_COMMITTED"
            ? "Some steps were saved and others did not finish. Check the action status on the earlier message before retrying."
            : workflow?.status === "FAILED"
              ? "I found no saved action for that request. You can try again now."
              : workflow?.status === "COMMITTED" || workflow?.status === "COMPLETED"
                ? "The request completed. I found no task write in its saved action receipts."
          : actions
            ? "I found no completed direct task action for that request. It could still have produced an approval proposal, so check the chat and your task list before trying again."
            : "I can’t verify that request right now. Check your connection and ask me again before retrying the action.";
        setMessages(prev => [...prev, { role: "assistant", text: reply }]);
        speakReply(reply, spoken);
        return;
      }
      const habitWorkflowDraft = v2SemanticRouting ? null : parseHabitReminderWorkflow(trimmed, new Date(), Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
      if (habitWorkflowDraft) {
        const notificationIds = new Set<number>();
        while (notificationIds.size < 8) notificationIds.add((crypto.getRandomValues(new Uint32Array(1))[0] % 2_000_000_000) + 1);
        const habitWorkflow: HabitReminderWorkflow = {
          ...habitWorkflowDraft,
          taskId: `local_${crypto.randomUUID()}`,
          skipInstanceId: `local_${crypto.randomUUID()}`,
          reminderRequestId: crypto.randomUUID(),
          notificationIds: [...notificationIds],
          status: "preview",
        };
        const day = new Date(`${habitWorkflow.skipDate}T12:00:00`);
        const reply = `Here’s the plan: create “${habitWorkflow.title}” as a daily ${habitWorkflow.durationMinutes}-minute habit, remind you every day at ${new Date(habitWorkflow.reminderAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}, and skip only ${day.toLocaleDateString()}’s occurrence. The habit remains daily on other dates.`;
        setMessages(previous => [...previous, { role: "assistant", text: reply, habitWorkflow }]);
        speakReply(reply, spoken, false);
        return;
      }
      if (!v2SemanticRouting && isReminderListRequest(phrase)) {
        await listRemindersFromChat(spoken);
        return;
      }
      const cancelReminder = v2SemanticRouting ? null : parseReminderCancellation(phrase);
      if (cancelReminder) {
        await cancelReminderFromRequest(cancelReminder.title, spoken);
        return;
      }
      if (!v2SemanticRouting && isReminderRequest(phrase)) {
        await scheduleReminderFromChat(trimmed, spoken);
        return;
      }
      const context = conversation.current;
      if (!v2SemanticRouting && context.taskIds?.length && isContextualTaskTitleQuery(phrase)) {
        const reply = await runLocalTaskTitleFollowUp(userId, context.taskIds);
        conversation.current = { accountId: userId, taskIds: reply.taskIds, references: reply.references };
        setMessages(previous => [...previous, { role: "assistant", ...reply }]);
        speakReply(reply.text, spoken, false);
        busy.current = false;
        setVoiceState("idle");
        return;
      }
      const reference = taskReference(phrase);
      const affirmative = /^(?:yes|sure|that one|go ahead)$/.test(lower);
      const selectedTier = !v2SemanticRouting && context.request?.kind === "prioritize" ? parseCurrentTierChoice(phrase) : null;
      const tierChoices = selectedTier ? context.choices?.filter(item => item.label.endsWith(`· Tier ${selectedTier}`)) : undefined;
      const candidate = v2SemanticRouting ? undefined : buttonChoice ? context.choices?.find(item => item === buttonChoice) :
        typeof reference === "number" ? context.choices?.[reference] :
        affirmative && context.choices?.length === 1 ? context.choices[0] :
        tierChoices?.length === 1 ? tierChoices[0] : undefined;
      if (selectedTier && context.choices?.length && !candidate) {
        const reply = "That tier does not identify exactly one of the listed tasks. Please select the intended task by its number or button.";
        setMessages(previous => [...previous, { role: "assistant", text: reply, choices: context.choices }]);
        speakReply(reply, spoken, true);
        return;
      }
      const interpretedCommand: LocalCommand | null = !localInterpretation || localInterpretation.intent === "unresolved" ? null :
        localInterpretation.actions.length === 1 ? localInterpretation.actions[0] :
        localInterpretation.actions.length > 1 ? { kind: "compound", actions: localInterpretation.actions as Extract<LocalCommand, { kind: "compound" }>["actions"] } : null;
      const timetablePattern = /\b(?:time\s?table|class schedule|VTOP|VL\d{8,})\b/i;
      const hasDayAndPeriod = /\b(?:mon|tue|wed|thu|fri|sat|sun)(?:day|sday|nesday|rsday|urday)?\b/i.test(trimmed) &&
        /\b\d{1,2}:\d{2}\s*(?:am|pm)?\s*(?:[-–—]|to)\s*\d{1,2}:\d{2}\b/i.test(trimmed);
      const localScheduleRead = interpretedCommand?.kind === "list";
      const importsPriorTimetable = /\b(?:add|save|import|put)\b.*\b(?:all|those|them|these|it)\b/i.test(trimmed) &&
        history.some(turn => turn.role === "user" && timetablePattern.test(turn.content));
      const timetableRequest = Boolean(importedDocument) || (!v2SemanticRouting && !localScheduleRead &&
        (timetablePattern.test(trimmed) || hasDayAndPeriod || importsPriorTimetable));
      const themeSelection = parseThemeCommand(phrase, THEME_CATALOG);
      const appearanceCommand = parseAppearanceCommand(phrase);
      const ruleCommand = v2SemanticRouting ? null : parseAssistantRuleCommand(trimmed);
      // Focus and audio are registered V2 device capabilities; do not route
      // ordinary natural commands around their online review/receipt chain.
      const parsedDeviceControl = v2SemanticRouting ? null : parseDeviceControl(phrase);
      const parsedFocusAudioControl = parsedDeviceControl?.kind === "focus-audio" ? parsedDeviceControl : null;
      const parsedFocusControl = parsedDeviceControl?.kind === "focus" ? parsedDeviceControl.focus : null;
      const parsedAudioControl = parsedDeviceControl?.kind === "audio" ? parsedDeviceControl.audio : null;
      let command: LocalCommand | null = useCompositionRoute || timetableRequest || themeSelection || ruleCommand || parsedFocusAudioControl || parsedFocusControl || parsedAudioControl ? null :
        candidate && context.request ? context.request : interpretedCommand;
      if (!v2SemanticRouting && !command && affirmative && !context.choices && context.offer) command = context.offer.command;
      const day = lower.match(/^(?:(?:and|what about|how about|for) )?(today|tomorrow)$/)?.[1] as "today" | "tomorrow" | undefined;
      if (!v2SemanticRouting && !command && day) {
        if (context.moveTarget) command = { kind: "move", target: context.moveTarget, day };
        else if (context.recentList) command = { kind: "list", list: day };
      }
      const requestedMoveTarget = !v2SemanticRouting && !command && (phrase.match(/^put (.+) off$/i)?.[1] ??
        phrase.match(/^push (.+) back$/i)?.[1] ?? phrase.match(/^(?:move|reschedule|push|put off|bump) (.+)$/i)?.[1]);
      // Keep pronoun moves local only when the immediately preceding local
      // result still identifies one account-scoped task. A date follow-up
      // must remain bound to that task while the clarification is pending.
      const moveTarget = requestedMoveTarget &&
        (taskReference(requestedMoveTarget) !== "current" || context.taskId || selectedTask?.id)
        ? requestedMoveTarget : undefined;
      const destination = !command ? parseNavigationCommand(phrase) : null;
      const audioControl = !command ? parsedAudioControl : null;
      const focusAudioControl = !command ? parsedFocusAudioControl : null;
      const focusControl = !command ? parsedFocusControl : null;
      const simpleLocalControl = !useCompositionRoute && !/\b(?:and|also|then|but|except|unless|while)\b/i.test(phrase) &&
        Boolean(themeSelection || appearanceCommand || destination || ruleCommand || audioControl || focusControl || focusAudioControl);
      const route = v2SemanticRouting ? { route: simpleLocalControl && !timetableRequest ? "local" as const : "online" as const,
        reason: "server-selected-v2" } : useCompositionRoute ? { route: "online" as const, reason: "explicit-composition" } : localCommandRoute(trimmed, command, { onlineEnabled: onlineAI, history: history.map(turn => turn.content),
        hasPendingChoices: Boolean(context.choices?.length && !candidate), confirmedChoice: Boolean(candidate),
        hasIncompleteMoveTarget: Boolean(moveTarget) });
      const runTaskCommandLocally = mayExecuteLocalAction(route.route, Boolean(command));
      const askForMoveDayLocally = mayExecuteLocalAction(route.route, Boolean(moveTarget));
      const keepChoicesForClarification = !v2SemanticRouting && mayExecuteLocalAction(route.route, Boolean(context.choices?.length && !candidate));
      const runParsedLocalControl = simpleLocalControl &&
        (route.route === "local" || route.reason === "no-complete-local-command" ||
          Boolean(focusControl && !command && route.reason === "new-request-during-clarification"));
      const themeReply = runParsedLocalControl && themeSelection ? `Set the appearance to ${themeSelection.name}.` : null;
      if (runParsedLocalControl && themeSelection) updateTheme({ skin: themeSelection.id as (typeof THEME_CATALOG)[number]["id"] });
      const appearanceReply = appearanceCommand ? appearanceCommand.kind === "wallpaper"
        ? `${appearanceCommand.enabled ? "Showing" : "Hiding"} theme wallpapers.`
        : `${appearanceCommand.enabled ? "Enabled" : "Disabled"} character animations.` : null;
      if (runParsedLocalControl && appearanceCommand) updateTheme(appearanceCommand.kind === "wallpaper"
        ? { showWallpaper: appearanceCommand.enabled } : { animateCharacters: appearanceCommand.enabled });
      const deviceReply = runParsedLocalControl && !command && (themeReply || appearanceReply || (destination ? onNavigate?.(destination) : null)) ||
        (runParsedLocalControl && !command && await runLocal?.(lower));
      const explanation = !v2SemanticRouting && localFollowUp === "why-recommendation" ? context.reason : undefined;
      if (timetableRequest && !onlineAI) {
        setMessages(prev => [...prev, { role: "assistant", text: "Turn on online AI to interpret a timetable." }]);
        setInput(trimmed);
        return;
      }
      if (!timetableRequest && (deviceReply || runTaskCommandLocally || askForMoveDayLocally ||
        keepChoicesForClarification || explanation || (!onlineAI && route.route === "clarify"))) {
        const localTaskReply = !explanation && !deviceReply && runTaskCommandLocally && command ?
          await runLocalTaskCommand(userId, command,
            "target" in command && /^this\b/i.test(command.target) ? selectedTask?.id ?? context.taskId : context.taskId ?? selectedTask?.id,
            candidate, context.references) : undefined;
        if (localTaskReply?.needsOnlineResolution && onlineAI) {
          // A no-match in IndexedDB is not authoritative: the local snapshot may
          // be incomplete. Let the existing server tool path resolve the task;
          // it still validates the account and asks before any ambiguous write.
          conversation.current = {};
        } else {
          const fallbackReply = askForMoveDayLocally && moveTarget ? { text: "When should I move it, today or tomorrow?" } :
            /^(?:no|cancel|never mind)$/.test(lower) ? { text: "Okay. I’ll leave it as it is." } :
            keepChoicesForClarification && context.choices && !/^(?:no|cancel|never mind)$/.test(lower) ?
              { text: "Which of those tasks did you mean? Say its number or tap it.", choices: context.choices, command: context.request } :
            !onlineAI && route.route === "clarify" && route.reason !== "no-complete-local-command" ?
              { text: "This request needs online AI to interpret safely. Turn it on in Assistant settings, or rephrase it as one supported offline action. I haven’t changed anything." } :
              { text: "I’m not sure what you’d like me to do. I can find your next task, change your plans, or add something to your list. Which would help?" };
          const reply: Awaited<ReturnType<typeof runLocalTaskCommand>> = explanation ? { text: explanation } :
            deviceReply ? { text: deviceReply } : localTaskReply ?? fallbackReply;
        conversation.current = route.route !== "local" || /^(?:no|cancel|never mind)$/.test(lower) ? { accountId: userId } : {
          accountId: userId,
          // A contextual task reference is valid only when this reply itself
          // identifies one task. Never let an old entity leak across a newer
          // list, status, or unrelated answer.
          taskId: reply.taskId ?? (askForMoveDayLocally ? context.taskId ?? selectedTask?.id : undefined),
          taskIds: reply.taskIds ?? (reply.taskId ? [reply.taskId] : undefined),
          references: reply.references ?? (askForMoveDayLocally ? context.references : undefined),
          recentList: command?.kind === "list",
          request: reply.command,
          choices: reply.choices,
          moveTarget: askForMoveDayLocally ? moveTarget || undefined : undefined,
          offer: reply.offer,
          reason: reply.reason,
          lastLocalResponse: reply.text,
          lastLocalAction: localTaskReply && command && (command.kind === "compound" ||
            ["create", "complete", "undo", "delete", "move", "repeat", "skipOccurrence", "restoreOccurrence", "rename", "prioritize"].includes(command.kind))
            ? localTaskReply.text : undefined,
        };
        setMessages(prev => [...prev, { role: "assistant", ...reply }]);
        speakReply(reply.text, spoken, !reply.deleteProposal && !deviceReply);
        return;
        }
      }
      // A fresh online request must not inherit stale local choices or move targets.
      if (route.route !== "local" && !candidate) conversation.current = {};
      const controller = new AbortController();
      onlineRequest.current = controller;
      activeRequestId.current = requestId;
      const outcome = await sendOnlineAssistantRequest({
        userId, requestId, message: v2SemanticRouting || clarificationId ? trimmed : clarifiedCreationRequest ?? trimmed, sourceLanguageCode, history, attachment: importedDocument ?? undefined,
        conversationId: /^[a-zA-Z0-9_-]{8,100}$/.test(sessionId) ? sessionId : undefined, clarificationId,
        // Unknown or invalidated mode is conservative; server alone selects
        // the planner and cannot be influenced by this client-side hint.
        v2PlannerEnabled: plannerMode.current?.accountId === userId ? plannerMode.current.v2 : undefined,
        screen: activeScreen, selectedTaskId: selectedTask?.id, availableFrom, availableUntil,
        signal: controller.signal,
      }, {
        activeAccount: getActiveOfflineUserId,
        activeEpoch: getOfflineAccountEpoch,
        readPlannerMode: async () => {
          const response = await fetch("/api/assistant/connection", { cache: "no-store", signal: controller.signal,
            headers: { "X-Karma-Account": userId } });
          const status = jsonObject(await response.json().catch(() => null));
          if (!response.ok || status?.enabled !== true || typeof status.v2PlannerEnabled !== "boolean" ||
              !stillCurrentAccount() || getOfflineAccountEpoch() !== completionEpoch || activeSessionRef.current !== sessionId) return undefined;
          plannerMode.current = {accountId: userId, v2: status.v2PlannerEnabled};
          return status.v2PlannerEnabled;
        },
        readSync: getSyncStatus,
        synchronize: synchronizeNow,
        onDispatch: () => { requestSent = true; },
      });
      if (outcome.kind === "blocked") {
        setMessages(prev => [...prev, { role: "assistant", text: outcome.message }]);
        setInput(trimmed);
        speakReply(outcome.message, spoken, false);
        return;
      }
      const { response: res, data } = outcome;
      const { reply, results, approvals, reminderCancel, bulkMoveSummary, routineDraft, routineRun, routineDelete, proactiveRuleDelete, proactiveRuleUpdate, proactiveRuleCreate, routineUpdate, famInvitationResponse, famMemberRemoval, famDelete, famCreate, availabilityDays, availabilityProfileUpdate, famLeave, famInvite, famGoal, famGoalVote,
        famGoalContribution, famChallenge, famChallengeResponse, famChallengeContribution, mutations, receipts,
        workflowId, pendingDeviceAction, ...replyStatus } = decodeOnlineAssistantReply(res.ok, res.status, data);
      let { issue, workflowStatus } = replyStatus;
      if (issue === "task-state-unverified" || issue === "planner-mode-changed") plannerMode.current = null; // Server rollout may have changed since GET.
      logDiagnostic({ kind: "chat", outcome: res.ok && !issue ? "succeeded" : "failed", requestId,
        correlationId: wakeCorrelationId, assistantIssue: assistantDiagnosticIssue(issue), ...assistantDiagnosticContext(jsonObject(data)?.assistantDiagnostics), ...(!res.ok || issue ? { code: issue === "provider-timeout" ? "timeout" as const : res.status >= 500 || res.ok ? "provider" as const : "other" as const } : {}) });
      const taskSearchReferences = referencesFromTaskSearchResults(userId, results);
      if (workflowStatus) logDiagnostic({ kind: "workflow", outcome:
        ["COMMITTED", "COMPLETED", "SUCCEEDED"].includes(workflowStatus) ? "succeeded" :
          ["FAILED", "CANCELLED", "OUTCOME_UNKNOWN"].includes(workflowStatus) ? "failed" : "pending",
        requestId, correlationId: wakeCorrelationId });
      let deviceReceiptText: string | undefined;
      if (pendingDeviceAction) {
        try {
          const deviceResult = await runAssistantWorkflowWithDeviceActions(userId, requestId, pendingDeviceAction);
          workflowStatus = typeof deviceResult.status === "string" ? deviceResult.status : workflowStatus;
          if (workflowStatus === "COMMITTED" || workflowStatus === "COMPLETED") issue = undefined;
          deviceReceiptText = typeof deviceResult.deviceSummary === "string" ? deviceResult.deviceSummary
            : deviceResult.waitingFor === "FOCUS_COMPLETION"
            ? "The Focus timer is running. The approved workflow will continue after this exact session finishes."
            : workflowStatus === "COMMITTED" || workflowStatus === "COMPLETED"
            ? "The requested device actions were confirmed."
            : workflowStatus === "OUTCOME_UNKNOWN"
              ? "A device action outcome could not be confirmed. Check workflow status before retrying."
              : workflowStatus === "PARTIALLY_COMMITTED"
                ? "A confirmed action completed, but the workflow stopped before its remaining steps. The completed action was not undone."
              : workflowStatus === "WAITING_APPROVAL" ? "A remaining step needs your approval."
                : "The device action did not finish; review the recorded workflow result before retrying.";
        } catch {
          deviceReceiptText = "The device handoff could not be confirmed. Check workflow status before retrying; Nova will not replay an uncertain device action.";
        }
      }
      if (taskSearchReferences && (!conversation.current.accountId || conversation.current.accountId === userId)) {
        conversation.current = { accountId: userId, taskIds: taskSearchReferences.results.map(task => task.taskId),
          references: taskSearchReferences };
      }
      setMessages((prev) => [...prev, { role: "assistant", text: [reply, ...new Set(receipts), deviceReceiptText].filter(Boolean).join("\n"), approvals, reminderCancel, bulkMoveSummary, routineDraft, routineRun, routineUpdate, proactiveRuleCreate: proactiveRuleCreate ? { ...proactiveRuleCreate, status: "preview" } : undefined, proactiveRuleUpdate: proactiveRuleUpdate ? { ...proactiveRuleUpdate, status: "preview" } : undefined, availabilityProfileUpdate: availabilityProfileUpdate ? { ...availabilityProfileUpdate, status: "preview" } : undefined, famInvitationResponse, famMemberRemoval, famDelete, famCreate, availabilityDays, famLeave, routineDelete: routineDelete ? { ...routineDelete, status: "preview" } : undefined, proactiveRuleDelete: proactiveRuleDelete ? { ...proactiveRuleDelete, status: "preview" } : undefined, famInvite, famGoal, famGoalVote, famGoalContribution, famChallenge, famChallengeResponse, famChallengeContribution, issue,
        requestId, workflowId, workflowStatus,
        outcomeUnknown: workflowStatus === "OUTCOME_UNKNOWN" || issue === "workflow-exists" }]);
      // Only a fresh successful no-effect clarification in this exact
      // conversation may yield a one-use continuation token. Never store
      // handles in synced/exported transcripts or restore them on recovery.
      if (res.ok && !issue && !results.length && !pendingDeviceAction && !approvals.length &&
          stillCurrentAccount() && activeSessionRef.current === sessionId && getOfflineAccountEpoch() === completionEpoch) {
        pendingClarification.current = readClientClarification(data, {
          accountId: userId, conversationId: sessionId, epoch: completionEpoch, requestId,
        });
      }
      const providerMutation = mutations.find(mutation => mutation.tool === "set_ai_chat_provider");
      const savedProvider = providerMutation?.result?.aiChatProvider;
      if (providerMutation?.ok === true && (savedProvider === "openrouter" || savedProvider === "sarvam")) {
        const nextPreferences: AssistantProviderPreferences = { aiChatProvider: savedProvider as AssistantProviderPreferences["aiChatProvider"],
          autoPlayAssistantReplies: providerPreferences.autoPlayAssistantReplies };
        setProviderPreferences(nextPreferences);
        window.dispatchEvent(new CustomEvent("karma:assistant-providers", { detail: nextPreferences }));
      }
      const autoplayMutation = mutations.find(mutation => mutation.tool === "set_reply_autoplay");
      const savedAutoplay = autoplayMutation?.result?.autoPlayAssistantReplies;
      if (autoplayMutation?.ok === true && typeof savedAutoplay === "boolean" && autoplayMutation.result?.effectiveOn === "next-assistant-turn") {
        const nextPreferences: AssistantProviderPreferences = { aiChatProvider: providerPreferences.aiChatProvider,
          autoPlayAssistantReplies: savedAutoplay };
        setProviderPreferences(nextPreferences);
        window.dispatchEvent(new CustomEvent("karma:assistant-providers", { detail: nextPreferences }));
      }
      if (mutations.some(mutation => mutation.tool === "set_proactive_rule_enabled" && mutation.ok === true &&
          typeof mutation.result?.name === "string" && typeof mutation.result?.enabled === "boolean")) {
        window.dispatchEvent(new Event("karma:assistant-rules-updated"));
      }
      if (mutations.length) await reconcile();
      if (pendingClarification.current?.kind === "scope-confirmation") {
        // Do not recite full user data or the confirmation phrase into the
        // microphone/automatic follow-up loop. The complete scope is visible.
        speakReply("Please review the proposed steps on screen and choose Confirm scope. Nothing has changed.", spoken, false);
        return;
      }
      speakReply(spokenOutcomeSummary({
        reply,
        committedReceipts: mutations.length ? receipts.filter(receipt => !results.some(result => !result.ok && result.result?.error === receipt)) : undefined,
        approvalPending: approvals.length > 0,
        workflowStatus,
        deviceConfirmed: Boolean(pendingDeviceAction && ["COMMITTED", "COMPLETED"].includes(workflowStatus ?? "")),
      }), spoken, !issue && approvals.length === 0, false, undefined, !issue && !results.length && !approvals.length && !pendingDeviceAction && workflowStatus === "COMPLETED" ? reply : undefined);
    } catch {
      logDiagnostic({ kind: "chat", outcome: requestSent ? "unknown" : "failed", requestId, correlationId: wakeCorrelationId,
        code: "network" });
      if (!stillCurrentAccount()) return;
      if (onlineRequest.current?.signal.aborted) {
        if (!requestSent) {
          setMessages(previous => [...previous.filter(message => message !== promptMessage), {
            role: "assistant", text: "Canceled before Nova sent the request. No online plan or action ran.", issue: "request-cancelled", requestId,
          }]);
          setInput(trimmed);
          setVoiceState("idle");
          return;
        }
        const workflow = await recoverAssistantDelivery(userId, requestId, { stillCurrent: stillCurrentAccount });
        if (!stillCurrentAccount()) return;
        const actions = await fetchActionReceipt(userId, requestId, fetch, AbortSignal.timeout(5_000));
        if (!stillCurrentAccount()) return;
        const outcome = describeAssistantDelivery(workflow);
        const confirmed = actions?.length ? `I stopped waiting, but verified ${actions.map(action => action.title ? `“${action.title}”` : action.tool.replaceAll("_", " ")).join(" and ")} was saved. ${outcome.text}` : outcome.text;
        setMessages(previous => [...previous.filter(message => message !== promptMessage), { role: "assistant", text: confirmed,
          issue: workflow?.status === "CANCELLED" ? "request-cancelled" : "outcome-unknown", requestId,
          workflowId: workflow?.workflowId, workflowStatus: workflow?.status ?? "OUTCOME_UNKNOWN", outcomeUnknown: outcome.uncertain }]);
        if (actions?.length) await reconcile();
        setInput(trimmed);
        setVoiceState("idle");
        return;
      }
      if (!requestSent) {
        setMessages(prev => [...prev, { role: "assistant", text: "I couldn’t prepare this request, so it wasn’t sent to online AI. Your app data was not changed." }]);
        setInput(trimmed);
        setVoiceState("idle");
        return;
      }
      const workflow = await recoverAssistantDelivery(userId, requestId, { stillCurrent: stillCurrentAccount });
      if (!stillCurrentAccount()) return;
      const actions = workflow?.status === "COMPLETED" ? null : await fetchActionReceipt(userId, requestId, fetch, AbortSignal.timeout(5_000));
      if (!stillCurrentAccount()) return;
      const outcome = describeAssistantDelivery(workflow);
      const confirmed = actions?.length ? `The connection dropped, but I verified ${actions.map(action => action.title ? `“${action.title}”` : action.tool.replaceAll("_", " ")).join(" and ")} was saved. ${outcome.text}` : outcome.text;
      setMessages(previous => [...previous, { role: "assistant", text: confirmed, requestId,
        issue: workflow?.issue ?? (outcome.uncertain ? "outcome-unknown" : "reply-delivery-failed"),
        workflowId: workflow?.workflowId, workflowStatus: workflow?.status ?? "OUTCOME_UNKNOWN", outcomeUnknown: outcome.uncertain }]);
      if (actions?.length || workflow?.status === "COMMITTED" || workflow?.status === "PARTIALLY_COMMITTED") await reconcile();
      if (embedded && androidWake.supported()) speakReply(confirmed, spoken, false);
      else setVoiceState("error");
    } finally {
      onlineRequest.current = null;
      activeRequestId.current = null;
      if (voiceSession.current.state === "processing") voiceSession.current.transition("idle");
      busy.current = false;
      setVoiceState(current => current === "thinking" ? "idle" : current);
    }
  };

  async function cancelOnlineRequest() {
    pendingClarification.current = null;
    const controller = onlineRequest.current;
    const requestId = activeRequestId.current;
    if (!controller || !requestId || controller.signal.aborted) return;
    const cancellation = new AbortController();
    const timeout = window.setTimeout(() => cancellation.abort(), 15_000);
    controller.abort();
    try {
      await fetch("/api/assistant/workflow/cancel", { method: "POST", signal: cancellation.signal,
        headers: { "Content-Type": "application/json", "X-Karma-Account": userId }, body: JSON.stringify({ requestId, preventLateStart: true }) });
    } catch { /* Client abort still works; the response will disclose if the server outcome remains unknown. */ }
    finally {
      window.clearTimeout(timeout);
    }
  }

  const submitWakeCommand = useEffectEvent((command: string, confidence?: number) => {
    if (busy.current || stopListenRef.current) {
      pendingWakeCorrelationId.current = null;
      setChatNotice("Wake command was not submitted. Try again when the assistant is idle.");
      return;
    }
    if (["listening", "speaking", "processing"].includes(voiceSession.current.state)) {
      if (!voiceSession.current.interrupt()) voiceSession.current.cancel();
    }
    speechRun.current++;
    stopSpeaking();
    const sessionId = voiceSession.current.startListening();
    if (sessionId === null) {
      pendingWakeCorrelationId.current = null;
      setChatNotice("Wake command was not submitted. Try again.");
      return;
    }
    if (!voiceSession.current.acceptTranscript(sessionId, command)) {
      voiceSession.current.transition("idle", sessionId);
      setInput(command.trim());
      const reply = "I heard the wake command, but that listening turn had expired. I put it in the message box so you can review and tap send, or try again.";
      setMessages(previous => [...previous, { role: "assistant", text: reply }]);
      setVoiceState("idle");
      return;
    }
    if (isVoiceStopCommand(command)) { announceVoiceStop(); return; }
    if (!followUpExpiry.current) beginFollowUpSession();
    void sendMessage(command, true, undefined, timetableDocument, confidence);
  });

  const dispatchWakeCommand = useEffectEvent((command: string, confidence?: number) => {
    setWakeCommand("");
    setWakeConfidence(undefined);
    if (!wakeAdmission.current) return;
    wakeAdmission.current = null;
    if (getActiveOfflineUserId() !== userId) return;
    submitWakeCommand(command, confidence);
  });
  useEffect(() => {
    if (!wakeCommand || (!visible && !notificationReady)) return;
    dispatchWakeCommand(wakeCommand, wakeConfidence);
  }, [wakeCommand, visible, wakeConfidence, notificationReady]);

  async function toggleSarvamListening() {
    if (!onlineAI) { stopVoiceTurn(); setChatNotice("Enable Online AI before using Saaras. Your microphone clip will be sent to Sarvam."); return; }
    if (busy.current) return;
    if (saarasNativeId.current || saarasRecorder.current?.state === "recording") {
      const id = saarasNativeId.current;
      saarasNativeId.current = null;
      saarasCaptureId.current = null;
      const recorder = saarasRecorder.current;
      saarasRecorder.current = null;
      if (saarasTimer.current !== null) window.clearTimeout(saarasTimer.current);
      saarasTimer.current = null;
      setSaarasRecording(false);
      setVoiceState("thinking");
      const controller = new AbortController();
      saarasController.current = controller;
      const epoch = getOfflineAccountEpoch();
      const turnSession = sessionId;
      try {
        let audio: string;
        let mime = "audio/ogg";
        if (id) audio = (await nativeCloudVoice.cloudFinish({ id })).audio;
        else if (recorder) {
          mime = recorder.mimeType.split(";", 1)[0] || "audio/webm";
          const blob = await new Promise<Blob>((resolve, reject) => {
            recorder.addEventListener("stop", () => resolve(new Blob(saarasChunks.current, { type: mime })), { once: true });
            recorder.addEventListener("error", () => reject(new Error("Saaras recording failed.")), { once: true });
            recorder.stop();
          });
          saarasChunks.current = []; saarasStream.current?.getTracks().forEach(track => track.stop()); saarasStream.current = null;
          if (!blob.size || blob.size > 192_000) throw new Error("Recording is too large. Please try a shorter clip.");
          audio = await audioBlobBase64(blob);
        } else return;
        if (getActiveOfflineUserId() !== userId || getOfflineAccountEpoch() !== epoch || sessionId !== turnSession) { setVoiceState("idle"); return; }
        const proof = currentDeviceProof();
        const response = await fetch("/api/assistant/sarvam-language", { method: "POST", cache: "no-store", signal: controller.signal,
          headers: { "Content-Type": "application/json", "X-Karma-Account": userId, ...(proof?.userId === userId && { "X-Karma-Device-Key": proof.holderKey, "X-Karma-Lease": proof.leaseId }) },
          body: JSON.stringify({ op: "stt", audio, mime, english: false, consent: true }) });
        const data = await response.json().catch(() => null);
        if (controller.signal.aborted || getActiveOfflineUserId() !== userId || getOfflineAccountEpoch() !== epoch || sessionId !== turnSession) return;
        if (!response.ok || typeof data?.text !== "string") throw new Error(data?.error ?? "Saaras could not recognize this recording.");
        const activeTurn = saarasSession.current; saarasSession.current = null;
        if (activeTurn === null || !voiceSession.current.acceptTranscript(activeTurn, data.text)) throw new Error("The Saaras listening session expired. Please record again.");
        setChatNotice(""); setVoiceState("idle");
        void sendMessage(data.text, true, undefined, undefined, undefined, false, typeof data.language === "string" ? data.language : undefined);
      } catch (error) {
        if (controller.signal.aborted || getActiveOfflineUserId() !== userId || getOfflineAccountEpoch() !== epoch || sessionId !== turnSession) { setVoiceState("idle"); return; }
        const failedTurn = saarasSession.current; saarasSession.current = null;
        if (failedTurn !== null) voiceSession.current.transition("error", failedTurn);
        const message = error instanceof Error ? error.message : "Saaras failed to recognize the recording.";
        setChatNotice(`${message} You can explicitly use native recognition.`); setSarvamFallback("mic"); setVoiceState("idle");
      } finally {
        if (saarasController.current === controller) saarasController.current = null;
      }
      return;
    }
    if (voiceSession.current.state === "speaking") { stopVoiceTurn(); beginFollowUpSession(); }
    const id = crypto.randomUUID();
    const activeTurn = voiceSession.current.startListening();
    if (activeTurn === null) return;
    saarasSession.current = activeTurn;
    saarasCaptureId.current = id;
    try {
      if (Capacitor.isNativePlatform()) {
        // Publish before the permission bridge resolves so cancellation fences
        // a delayed permission grant before it can open the native microphone.
        saarasNativeId.current = id;
        await nativeCloudVoice.cloudStart({ id });
        if (saarasCaptureId.current !== id || voiceSession.current.activeId !== activeTurn || getActiveOfflineUserId() !== userId) { await nativeCloudVoice.cloudStop({ id }); return; }
        saarasNativeId.current = id;
      } else {
        const mime = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus"].find(value => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(value));
        if (!mime || !navigator.mediaDevices?.getUserMedia) throw new Error("Saaras recording is unavailable in this browser.");
        const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } });
        if (saarasCaptureId.current !== id || voiceSession.current.activeId !== activeTurn || getActiveOfflineUserId() !== userId) { stream.getTracks().forEach(track => track.stop()); return; }
        const recorder = new MediaRecorder(stream, { mimeType: mime, audioBitsPerSecond: 24_000 });
        saarasStream.current = stream; saarasRecorder.current = recorder; saarasChunks.current = [];
        recorder.ondataavailable = event => { if (event.data.size) saarasChunks.current.push(event.data); };
        recorder.start(250);
      }
      saarasCaptureId.current = id;
      setSarvamFallback(null); setSaarasRecording(true); setVoiceState("listening");
      setChatNotice("Listening with Saaras. Tap the microphone to send.");
      saarasTimer.current = window.setTimeout(() => { if (saarasCaptureId.current === id) void toggleSarvamListening(); }, 12_000);
    } catch (error) {
      if (saarasNativeId.current === id) saarasNativeId.current = null;
      if (saarasCaptureId.current !== id) return;
      saarasCaptureId.current = null;
      const activeTurn = saarasSession.current; saarasSession.current = null;
      if (activeTurn !== null) voiceSession.current.transition("error", activeTurn);
      const message = error instanceof Error ? error.message : "Could not start Saaras recording.";
      setChatNotice(`${message} You can explicitly use native recognition.`); setSarvamFallback("mic"); setVoiceState("idle");
    }
  }

  function beginListening(prompt: "listen" | "followup" | "sorry" = "listen", nativeOnce = false) {
    cancelCloudLanguageRef.current?.();
    if (prompt !== "followup") completionPreview.current = null;
    if (!nativeOnce && providerPreferences.aiChatProvider === "sarvam") { void toggleSarvamListening(); return; }
    if (!isSpeechRecognitionSupported()) {
      setMessages((prev) => [
        ...prev,
        { role: "assistant", text: "Speech recognition is not supported in this browser; please type below." },
      ]);
      return;
    }
    if (busy.current || stopListenRef.current) return;
    if (["listening", "speaking", "processing"].includes(voiceSession.current.state)) {
      if (!voiceSession.current.interrupt()) voiceSession.current.cancel();
    }
    if (!speechPaused) { speechRun.current++; stopSpeaking(); }
    const sessionId = voiceSession.current.startListening();
    if (sessionId === null) return;
    logDiagnostic({ kind: "recognition", outcome: "started", correlationId: pendingWakeCorrelationId.current ?? undefined });
    liveTranscriptRef.current = "";
    setLiveTranscript("");
    setVoiceState("listening");
    stopListenRef.current = startListening(
      (transcript, confidence) => {
        if (voiceSession.current.activeId !== sessionId) return;
        stopListenRef.current = null;
        logDiagnostic({ kind: "recognition", outcome: "succeeded", correlationId: pendingWakeCorrelationId.current ?? undefined, speechConfidence: confidence });
        liveTranscriptRef.current = "";
        setLiveTranscript("");
        if (!voiceSession.current.acceptTranscript(sessionId, transcript)) {
          voiceSession.current.transition("idle", sessionId);
          endFollowUpSession();
          setVoiceState("idle");
          setInput(transcript.trim());
          setMessages(previous => [...previous, { role: "assistant", text: "I heard those words, but the listening turn had expired before I could send them. I put them in the message box so you can review and tap send, or try again." }]);
          return;
        }
        if (isVoiceStopCommand(transcript)) { announceVoiceStop(); return; }
        if (followUpExpiry.current !== null) refreshFollowUpSession();
        void sendMessage(transcript, true, undefined, timetableDocument, confidence);
      },
      (err) => {
        if (voiceSession.current.activeId !== sessionId) return;
        stopListenRef.current = null;
        const code: SkarDiagnosticCode = /permission/i.test(err) ? "permission" : /timeout/i.test(err) ? "timeout" :
          err === "no-speech" ? "no-speech" : /network/i.test(err) ? "network" : "other";
        completionPreview.current = null;
        setLastRecognitionFailure(code);
        logDiagnostic({ kind: "recognition", outcome: "failed", code, correlationId: pendingWakeCorrelationId.current ?? undefined });
        pendingWakeCorrelationId.current = null;
        const partial = reviewablePartialTranscript(liveTranscriptRef.current);
        liveTranscriptRef.current = "";
        setLiveTranscript("");
        if (partial) {
          voiceSession.current.transition("idle", sessionId);
          endFollowUpSession();
          setInput(partial);
          setMessages(previous => [...previous, { role: "assistant",
            text: "I heard part of that, but speech recognition didn’t finish. I left those words in the message box for you to review; I haven’t sent or acted on them." }]);
          setVoiceState("idle");
          return;
        }
        if (err === "no-speech") voiceSession.current.transition("idle", sessionId);
        else voiceSession.current.transition("error", sessionId);
        endFollowUpSession();
        if (err === "no-speech") {
          setVoiceState("idle");
          return;
        }
        setMessages((prev) => [...prev, { role: "assistant", text: speechRecognitionErrorMessage(err) }]);
        setVoiceState("error");
      },
      refreshFollowUpSession,
      transcript => {
        if (voiceSession.current.activeId !== sessionId) return;
        const partial = reviewablePartialTranscript(transcript);
        liveTranscriptRef.current = partial ?? "";
        setLiveTranscript(partial ?? "");
      },
      { recognitionTimeoutMs, silenceTimeoutMs, prompt }
    );
  }

  function announceVoiceStop() {
    stopVoiceTurn();
    if (!androidWake.supported()) return;
    const run = speechRun.current;
    setVoiceState("speaking");
    void playVoicePrompt("stop").catch(() => {}).finally(() => {
      if (speechRun.current === run) setVoiceState("idle");
    });
  }

  function stopVoiceTurn() {
    cancelCloudLanguageRef.current?.();
    if (saarasTimer.current !== null) window.clearTimeout(saarasTimer.current);
    saarasTimer.current = null;
    setSaarasRecording(false);
    completionPreview.current = null;
    wakeAdmission.current = null;
    pendingWakeCorrelationId.current = null;
    setWakeRequested(false);
    setWakeCommand("");
    notificationVoice.current = false;
    turnFeedback.current = null;
    speechRun.current++;
    endFollowUpSession();
    stopListenRef.current?.();
    stopListenRef.current = null;
    if (saarasNativeId.current) void nativeCloudVoice.cloudStop({ id: saarasNativeId.current }).catch(() => {});
    saarasNativeId.current = null; saarasCaptureId.current = null; saarasSession.current = null; saarasController.current?.abort();
    if (saarasRecorder.current?.state === "recording") saarasRecorder.current.stop();
    saarasRecorder.current = null; saarasChunks.current = [];
    saarasStream.current?.getTracks().forEach(track => track.stop()); saarasStream.current = null;
    stopSpeaking();
    sarvamAudio.current.controller?.abort(); sarvamAudio.current.audio?.pause();
    if (sarvamAudio.current.nativeId) void nativeCloudVoice.cloudStop({ id: sarvamAudio.current.nativeId }).catch(() => {});
    if (sarvamAudio.current.url) URL.revokeObjectURL(sarvamAudio.current.url);
    liveTranscriptRef.current = "";
    setLiveTranscript("");
    if (!voiceSession.current.interrupt()) voiceSession.current.cancel();
    setSpeechPaused(false);
    setVoiceState("idle");
  }

  function toggleMic() {
    if (busy.current) return;
    if (voiceState === "speaking") {
      stopVoiceTurn();
      beginFollowUpSession();
      beginListening();
      return;
    }
    if (stopListenRef.current || voiceState === "listening" || voiceSession.current.state === "listening") {
      const partial = reviewablePartialTranscript(liveTranscriptRef.current);
      stopVoiceTurn();
      if (partial) setInput(partial); // A cancelled partial must never execute automatically.
      return;
    }
    beginFollowUpSession();
    beginListening();
  }

  const notificationRevision = useMemo(() => notificationSnapshot(messages, voiceState, sessionId), [messages, voiceState, sessionId]);
  const canAdmitNotificationAction = useEffectEvent((event: NotificationAction) => {
    if (event.scope !== notificationScope.current || getActiveOfflineUserId() !== userId ||
      !event.actionId || typeof event.expiresAt !== "number" || Date.now() >= event.expiresAt || Date.now() < event.expiresAt - 10_000 ||
      event.revision !== notificationSnapshot(messages, voiceState, sessionId).revision) return false;
    if (event.kind === "cancel") return !!onlineRequest.current && !!activeRequestId.current && !onlineRequest.current.signal.aborted;
    if (busy.current || wakeAdmission.current) return false;
    if (event.kind === "approve") return notificationSnapshot(messages, voiceState, sessionId).canApprove;
    return event.kind === "reply" && !!event.text?.trim();
  });
  const executeNotificationAction = useEffectEvent((event: NotificationAction) => {
    if (!canAdmitNotificationAction(event)) return false;
    if (event.kind === "cancel") { void cancelOnlineRequest(); return true; }
    if (event.kind === "reply" && event.text?.trim()) {
      const approval = prepareAssistantTurn(messages, event.text);
      if (approval.approvalFollowUp === "approve" && approval.latestPendingApprovals.length && !notificationSnapshot(messages, voiceState, sessionId).canApprove) {
        setMessages(previous => [...previous, { role: "assistant", text: "Open Karma to review the complete pending changes before approving." }]);
        return false;
      }
    }
    stopVoiceTurn();
    if (event.kind === "approve") void sendMessage("approve", false, undefined, timetableDocument, undefined, true);
    else if (event.kind === "reply" && event.text?.trim()) void sendMessage(event.text, false, undefined, timetableDocument, undefined, true);
    else return false;
    return true;
  });
  const onNotificationAction = useEffectEvent(async (event: NotificationAction) => {
    if (event.scope !== notificationScope.current) return;
    if (event.kind === "visibility") { setNotificationVisible(event.visible === true); return; }
    if (event.kind === "wake-ready") { rearmWake(); return; }
    if (event.kind === "wake") {
      if (!event.correlationId) return;
      notificationVoice.current = true;
      await landedFromWake(event.command, event.confidence, event.correlationId);
      return;
    }
    if (!event.actionId) return;
    const owner = { accountId: userId, sessionNonce: wakeSessionNonce };
    try {
      const result = await notificationBridge.claimAction(owner, event.actionId, event.kind, canAdmitNotificationAction(event));
      if (result.accepted && !executeNotificationAction(event)) {
        await notificationBridge.rejectClaim(owner, event.actionId);
      }
    } catch { /* Native claim expires safely; never automatically replay a notification action. */ }
  });
  useEffect(() => {
    if (!embedded || !supportsAssistantNotification()) return;
    setNotificationReady(false);
    setNotificationVisible(false);
    let live = true;
    let remove: (() => Promise<void>) | undefined;
    const owner = { accountId: userId, sessionNonce: wakeSessionNonce };
    void notificationBridge.listen(event => { if (live) onNotificationAction(event); }).then(async listener => {
      remove = () => listener.remove();
      if (!live) { await listener.remove(); return; }
      let consent = false;
      try { consent = createSkarDiagnostics(window.localStorage, userId).enabled(); } catch { /* Fail closed. */ }
      let initialFollowUp = true;
      try { initialFollowUp = JSON.parse(localStorage.getItem(`karma-assistant-follow-up-${userId}`) || "null")?.enabled !== false; } catch { /* Default enabled. */ }
      const configured = await notificationBridge.configure(owner, consent, initialFollowUp);
      if (live) {
        notificationScope.current = configured.scope; setNotificationReady(true); setNotificationVisible(configured.visible); setNotificationPreference(configured.conversationEnabled);
        setAlwaysRecite(configured.alwaysRecite === true);
        if (typeof configured.followUpEnabled === "boolean") setFollowUp(configured.followUpEnabled);
      }
    }).catch(() => {});
    return () => { live = false; notificationScope.current = ""; wakeAdmission.current = null; void remove?.(); void notificationBridge.close(owner).catch(() => {}); };
  }, [embedded, userId, wakeSessionNonce]);
  useEffect(() => {
    if (!notificationReady) return;
    void notificationBridge.update({ accountId: userId, sessionNonce: wakeSessionNonce }, notificationRevision).catch(() => {});
  }, [notificationReady, userId, wakeSessionNonce, notificationRevision]);

  const compactMutations = [approving, savingRoutine, runningRoutine, runningHabitWorkflow, sendingFamInvite, sendingFamGoal,
    sendingFamGoalVote, sendingFamContribution, sendingFamChallenge, respondingFamChallenge, extractingDocument, exporting];
  const compactBlocked = !canDismissCompactSurface({ compact, closing: compactClosing, busy: false,
    thinking: voiceState === "thinking", wakePending: wakeRequested || !!wakeCommand, mutations: compactMutations });
  async function dismissCompact() {
    if (!canDismissCompactSurface({ compact, closing: compactClosingRef.current, busy: busy.current,
      thinking: voiceState === "thinking", wakePending: wakeRequested || !!wakeCommand, mutations: compactMutations })) {
      if (compact) setChatNotice("Wait for the current assistant action to finish before dismissing.");
      return;
    }
    compactClosingRef.current = true;
    setCompactClosing(true);
    stopVoiceTurn();
    try {
      await androidWake.dismissSurface();
      onCompactDismiss?.();
    } catch {
      setChatNotice("Could not return to the previous Android task. Try Dismiss again.");
    } finally {
      compactClosingRef.current = false;
      setCompactClosing(false);
    }
  }
  const dismissFromBack = useEffectEvent(() => { if (compact) void dismissCompact(); });
  useEffect(() => { if (compactDismissRequest > 0) dismissFromBack(); }, [compactDismissRequest]);

  if (!open && !embedded) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="Open Karma Voice Assistant"
        className="assistant-launch fixed bottom-[calc(env(safe-area-inset-bottom)+5rem)] right-4 z-40 flex h-12 w-12 items-center justify-center rounded-full border lg:bottom-6"
      >
        <Sparkles className="h-5 w-5" />
      </button>
    );
  }

  const changeNotificationVisibility = async (visible: boolean) => {
    const owner = { accountId: userId, sessionNonce: wakeSessionNonce };
    setNotificationChanging(true);
    try {
      const result = await notificationBridge.setConversationPreference(owner, visible);
      if (getActiveOfflineUserId() === userId && getWakeSessionNonce() === wakeSessionNonce) { setNotificationPreference(result.enabled); setNotificationVisible(result.visible); }
    } catch {
      setChatNotice("Could not change the notification. Finish any active turn and check Android notification permissions.");
    } finally { setNotificationChanging(false); }
  };
  const changeAlwaysRecite = async (enabled: boolean) => {
    setVoicePreferenceChanging(true);
    try {
      const result = await notificationBridge.setVoicePreference({ accountId: userId, sessionNonce: wakeSessionNonce }, "alwaysRecite", enabled);
      if (getActiveOfflineUserId() === userId && getWakeSessionNonce() === wakeSessionNonce) setAlwaysRecite(result.enabled);
    } catch { setChatNotice("Could not save Always recite."); }
    finally { setVoicePreferenceChanging(false); }
  };
  const notificationControl = notificationReady && <div className="px-3 py-2 text-xs">
    <label className="flex items-center gap-2"><input type="checkbox" checked={alwaysRecite}
      disabled={voicePreferenceChanging || voiceState === "thinking" || voiceState === "listening" || voiceState === "speaking"}
      onChange={event => void changeAlwaysRecite(event.target.checked)} /> Always recite</label>
    <p className="text-ink3 mt-1 mb-2">Speak voice replies automatically, then listen for follow-ups if enabled. Private replies require an unlocked device.</p>
    <label className="flex items-center gap-2"><input type="checkbox" checked={notificationPreference}
      disabled={notificationChanging || voiceState === "thinking" || voiceState === "listening" || voiceState === "speaking"}
      onChange={event => void changeNotificationVisibility(event.target.checked)} /> Show Skar conversation in notifications</label>
    <p className="text-ink3 mt-1">Saved preference. After two idle minutes the notification returns to the wake prompt without changing this setting. Hands-free listening is controlled separately.</p>
  </div>;
  const diagnosticsPanel = <details className="px-3 py-2 text-xs" onToggle={event => {
    const expanded = (event.currentTarget as HTMLDetailsElement).open;
    if (expanded) {
      void refreshDiagnosticStatus();
      if (diagnosticsEnabled && notificationReady) void readNativeDiagnostics().catch(() => setDiagnosticExportNotice("Native diagnostics unavailable; JavaScript log is still available."));
      if (diagnostics) setDiagnosticEvents(diagnostics.read());
    }
  }}>
    <summary>Privacy-safe Nova diagnostics</summary>
    <label className="my-2 flex items-center gap-2">
      <input type="checkbox" checked={diagnosticsAccountId === userId && diagnosticsEnabled} disabled={diagnosticConsentChanging || diagnosticsAccountId !== userId || (embedded && supportsAssistantNotification() && !notificationReady)}
        onChange={event => void setDiagnosticConsent(event.target.checked)} />
      Opt in to local diagnostic events
    </label>
    <p className="text-ink3">Off by default. When enabled, keeps up to 200 application events and 200 native lifecycle events for 7 days on this device. The exported log contains status codes, timestamps and random correlation IDs only—no transcripts, task text, prompts, account IDs or credentials. Native events survive Activity destruction but are cleared when the session changes.</p>
    <dl className="my-2 grid grid-cols-2 gap-x-2 gap-y-1">
      <dt>Speech recognition</dt><dd>{isSpeechRecognitionSupported() ? "available" : "unavailable"}</dd>
      <dt>Microphone session</dt><dd>{voiceState === "listening" ? "active" : "not currently active"}</dd>
      <dt>Wake detector</dt><dd>{wakeAvailable ? (wakeEnabled ? wakeState : "off") : "unsupported here"}</dd>
      <dt>Last wake</dt><dd>{lastWakeOutcome}</dd>
      <dt>Last recognition failure</dt><dd>{lastRecognitionFailure ?? "none recorded"}</dd>
      <dt>Online AI</dt><dd>{onlineAI ? "enabled; availability checked per request" : "disabled"}</dd>
      <dt>Sync/outbox</dt><dd>{diagnosticSyncState ?? "open this panel to check"}</dd>
      <dt>Conversation preference</dt><dd>{notificationReady ? (notificationPreference ? "enabled" : "disabled") : "runtime unavailable"}</dd>
      <dt>Notification conversation</dt><dd>{notificationReady ? (notificationVisible ? "visible" : "idle or hidden") : "runtime unavailable"}</dd>
      {nativeDiagnosticStatus && <>
        <dt>Native runtime</dt><dd>{nativeDiagnosticStatus.runtimeAttached ? "attached" : "unavailable"}</dd>
        <dt>Wake service</dt><dd>{nativeDiagnosticStatus.wakeServiceActive ? "foreground" : "not running"}</dd>
        {nativeDiagnosticStatus.speechServiceAttached !== undefined && <><dt>Speech service</dt><dd>{nativeDiagnosticStatus.speechServiceAttached ? "registered" : "not registered"}</dd></>}
        {nativeDiagnosticStatus.backgroundReadActive !== undefined && <><dt>Background read turn</dt><dd>{nativeDiagnosticStatus.backgroundReadActive ? "Active" : "Idle"}</dd></>}
        {nativeDiagnosticStatus.speechOwner !== undefined && <><dt>Speech owner</dt><dd>{nativeDiagnosticStatus.speechOwner}{nativeDiagnosticStatus.speechBusy ? " (busy)" : ""}</dd></>}
        <dt>Assistant role</dt><dd>{nativeDiagnosticStatus.assistantRoleSelected ? "selected" : "not selected"}</dd>
        <dt>Android notifications</dt><dd>{nativeDiagnosticStatus.notificationsAllowed ? "allowed" : "blocked"}</dd>
        <dt>Device lock</dt><dd>{nativeDiagnosticStatus.deviceLocked ? "locked" : "unlocked"}</dd>
      </>}
      <dt>Realtime channel</dt><dd>Channel state is not exposed here; the sync row above shows the latest authoritative pull result.</dd>
    </dl>
    {diagnosticsAccountId === userId && diagnosticsEnabled && <div className="flex flex-wrap gap-2">
      <button type="button" className="chip r-md min-h-9 px-2" onClick={() => {
        if (diagnostics) setDiagnosticEvents(diagnostics.read());
        void readNativeDiagnostics().catch(() => setDiagnosticExportNotice("Native diagnostics unavailable."));
      }}>Refresh log</button>
      <button type="button" className="chip r-md min-h-9 px-2" disabled={diagnosticCopyPending} onClick={() => void exportDiagnostics()}>Export safe log</button>
      <button type="button" className="chip r-md min-h-9 px-2" disabled={diagnosticCopyPending} onClick={() => void exportDiagnostics(true)}>Copy full log</button>
      <button type="button" className="chip r-md min-h-9 px-2" disabled={diagnosticCopyPending} onClick={() => void exportDiagnostics(true, true)}>Copy new logs</button>
      <button type="button" className="chip r-md min-h-9 px-2" disabled={diagnosticCopyPending} onClick={() => {
        if (diagnosticCopyBusy.current) return;
        diagnosticCopyBusy.current = true; setDiagnosticCopyPending(true);
        void readNativeDiagnostics("clear").then(() => {
          if (embedded && supportsAssistantNotification() && (getActiveOfflineUserId() !== userId || getWakeSessionNonce() !== wakeSessionNonce)) return;
          diagnostics?.clear(); resetCopyCheckpoints(window.localStorage, userId); setDiagnosticEvents([]); setDiagnosticExportNotice("Safe logs cleared.");
        }).catch(() => setDiagnosticExportNotice("Could not clear diagnostics. Try again.")).finally(() => { diagnosticCopyBusy.current = false; setDiagnosticCopyPending(false); });
      }}>Clear log</button>
    </div>}
    {diagnosticsAccountId === userId && <QualityReportPanel key={`${userId}:${diagnosticsEnabled}`} userId={userId} localEnabled={diagnosticsEnabled} />}
    {diagnosticsAccountId === userId && diagnosticExportNotice && <p role="status" className="my-2 text-ink2">{diagnosticExportNotice}</p>}
    {diagnosticsAccountId === userId && diagnosticsEnabled && <ol className="mt-2 max-h-36 overflow-auto rounded border border-line p-2 text-[10px]" aria-label="Recent diagnostic events">
      {diagnosticEvents.slice(-20).reverse().map((event, index) => <li key={`${event.at}-${index}`}>
        {new Date(event.at).toLocaleTimeString()} · {event.kind} · {event.outcome}{event.code ? ` · ${event.code}` : ""}{event.assistantIssue ? ` · ${event.assistantIssue}` : ""}{event.assistantProvider ? ` · ${event.assistantProvider}` : ""}{event.assistantPlanner ? ` · ${event.assistantPlanner}` : ""}
        {event.route ? ` · ${event.method ?? ""} ${event.route}` : ""}{event.httpStatus ? ` · HTTP ${event.httpStatus}` : ""}
        {event.durationMs !== undefined ? ` · ${event.durationMs} ms` : ""}
        {event.bridgeInMs !== undefined ? ` · bridge in ${event.bridgeInMs} ms` : ""}{event.bridgeOutMs !== undefined ? ` · bridge out ${event.bridgeOutMs} ms` : ""}
        {event.httpMs !== undefined ? ` · HTTP ${event.httpMs} ms` : ""}
        {event.requestId ? ` · req …${event.requestId.slice(-6)}` : ""}{event.correlationId ? ` · wake …${event.correlationId.slice(-6)}` : ""}
      </li>)}
      {!diagnosticEvents.length && <li>No diagnostic events recorded.</li>}
    </ol>}
    {diagnosticsAccountId === userId && diagnosticsEnabled && embedded && <div className="mt-2">
      <p className="font-medium">Native lifecycle and speech</p>
      <ol className="mt-1 max-h-48 overflow-auto rounded border border-line p-2 text-[10px]" aria-label="Native diagnostic events">
        {nativeDiagnosticEvents.slice(-30).reverse().map((event, index) => <li key={`${event.at}-${index}`}>{new Date(event.at).toLocaleTimeString()} · {event.event}{event.processId ? ` · process …${event.processId.slice(-6)}` : ""}</li>)}
        {!nativeDiagnosticEvents.length && <li>No native diagnostic events recorded. Tap Refresh log after testing.</li>}
      </ol>
    </div>}
  </details>;

  return (
    <div inert={compactClosing || undefined} aria-busy={compactClosing || undefined} className={embedded ? "mobile-chat flex flex-col h-full min-h-0" : "mobile-chat fixed bottom-[calc(env(safe-area-inset-bottom)+5rem)] right-4 z-50 flex w-80 max-w-[calc(100%_-_2rem)] flex-col lg:bottom-6"}>
      <div className="mobile-chat-header flex items-center justify-between border-b px-4 py-2.5">
        <div className="flex items-center gap-2 text-sm font-semibold">
          <Sparkles className="h-4 w-4 text-acc" />
          <span>Karma Assistant</span>
          <span className="field-voice-status rounded px-1.5 py-0.5 text-[11px]" data-state={voiceState}>{voiceState}</span>
          {voiceState === "listening" && liveTranscript && <span className="max-w-36 truncate text-xs text-ink2" aria-live="polite">{liveTranscript}</span>}
        </div>
        <div className="flex items-center gap-1">
          {speechPaused && <button type="button" onClick={() => void sendMessage("continue", false)}
            className="p-1 text-ink2 hover:text-ink" title="Resume speaking" aria-label="Resume speaking">
            <Play className="h-4 w-4" />
          </button>}
          {voiceState === "speaking" && (
            <button type="button" onClick={stopVoiceTurn} className="p-1 text-ink2 hover:text-ink" title="Stop speaking">
              <Volume2 className="h-4 w-4" />
            </button>
          )}
          {!embedded && <button type="button" onClick={() => { stopVoiceTurn(); setOpen(false); }} className="p-1 text-ink2 hover:text-ink" title="Close">
            <X className="h-4 w-4" />
          </button>}
        </div>
      </div>

      {compact && <div className="flex flex-wrap items-center justify-end gap-2 border-b border-line px-3 py-2">
        <button type="button" className="chip min-h-11 px-3 text-xs" disabled={compactBlocked} onClick={onCompactExpand}>Open Karma</button>
        <button type="button" className="chip min-h-11 px-3 text-xs" disabled={compactBlocked} onClick={() => void dismissCompact()}>Dismiss</button>
      </div>}
      <div className="flex items-center gap-2 px-3 py-2 text-xs">
        <select aria-label="Chat history" value={viewingBackground ? latestBackgroundChat?.id ?? sessionId : sessionId} className="mobile-control min-w-0 flex-1" disabled={voiceState === "thinking" || !!approving} onChange={event => switchSession(event.target.value)}>
          {latestBackgroundChat && <option value={latestBackgroundChat.id}>Background conversations ({backgroundGroups.length} sessions · {backgroundIds.size} turns)</option>}
          {sessions.filter(session => !backgroundIds.has(session.id)).map((session, index) => <option key={session.id} value={session.id}>{session.starred ? "★ " : ""}{session.messages.find(message => message.role === "user")?.text.slice(0, 35) || `Session ${index + 1}`}</option>)}
        </select>
        <button type="button" className="chip px-2 py-1 aria-pressed:text-gold" aria-label="Toggle starred session" aria-pressed={sessions.find(session => session.id === sessionId)?.starred ?? false} disabled={voiceState === "thinking" || !!approving} onClick={() => setSessions(previous => previous.map(session => session.id === sessionId ? { ...session, starred: !session.starred, updatedAt: new Date().toISOString() } : session))}><Star size={16} fill={sessions.find(session => session.id === sessionId)?.starred ? "currentColor" : "none"} /></button>
        <button type="button" className="chip px-2 py-1" disabled={voiceState === "thinking" || !!approving} onClick={newSession}>New</button>
        <button type="button" className="chip px-2 py-1" aria-label="Export chat as Markdown"
          title="Export chat as Markdown" disabled={exporting || !messages.length} onClick={() => void exportChat()}><Share2 size={16} /></button>
      </div>
      {latestBackgroundChat && !viewingBackground && <button type="button" className="chip mx-3 mb-1 px-2 py-1 text-xs self-start" disabled={voiceState === "thinking" || voiceState === "listening" || !!approving} onClick={() => switchSession(latestBackgroundChat.id)}>Background conversations</button>}
      <div className="flex flex-wrap items-center gap-2 px-3 py-1 text-[11px] text-ink2" aria-label="Assistant providers">
        <span>{providerPreferences.aiChatProvider === "sarvam" ? "Sarvam · Saaras + Bulbul" : "OpenRouter · Native voice"}</span>
      </div>
      {selectedTask && <p className="px-3 pt-2 text-sm text-ink2 truncate">Task: {selectedTask.title}</p>}

      <div ref={messageList} aria-live="polite" data-empty={messages.length === 0 && embedded || undefined} className={embedded ? "field-assistant-messages flex flex-1 min-h-0 flex-col gap-2 overflow-y-auto p-3 text-sm" : "flex max-h-64 min-h-32 flex-col gap-2 overflow-y-auto p-3 text-xs"}>
        {messages.length === 0 && embedded ? (
          <div className="field-assistant-empty grid gap-2 pt-2">
            <div className="field-assistant-welcome">
              <Mascot pose="listen" alt="Nova ready to listen" />
              <div>
                <p className="font-semibold">What are you working on?</p>
                <p className="text-xs text-ink2">Ask about your day or give Karma a command.</p>
              </div>
            </div>
            <div className="field-assistant-suggestions grid grid-cols-2 gap-2">
              {["Show today’s tasks", "What should I do next?", "Help"].map(prompt => (
                <button type="button" key={prompt} className="mobile-control min-h-11 px-3 text-left"
                  disabled={voiceState === "thinking" || voiceState === "listening"} onClick={() => void sendMessage(prompt)}>{prompt}</button>
              ))}
            </div>
          </div>
        ) : messages.length === 0 && (
          <div className="field-assistant-welcome">
            <Mascot pose="listen" alt="Nova ready to listen" />
            <p className="text-ink2">
              Try “show today’s tasks,” “add a task called Finish assignment,” or “help.” Local commands work without an AI account.
            </p>
          </div>
        )}
        {displayedMessages.map(({ message: m, index: i, chatId, archived, divider }) => (
          <React.Fragment key={`${chatId}:${i}`}>
          {divider && <div className="my-2 flex items-center gap-2 text-xs text-ink2"><span className="h-px flex-1 bg-line"/><span>{divider}</span><span className="h-px flex-1 bg-line"/></div>}
          {archived ? <div className={`whitespace-pre-wrap rounded-xl px-3 py-2 ${m.role === "user" ? "mobile-chat-user ml-6" : "mobile-chat-reply mr-6"}`}>
            <button type="button" aria-label={`Copy ${m.role} message`} className="float-right ml-2 p-1" onClick={() => void copyText(m.text)}><Copy size={15} /></button>
            <p>{m.text}</p>
            {i === 0 && <button type="button" className="mt-1 text-xs underline" disabled={voiceState === "thinking" || voiceState === "listening" || !!approving} onClick={() => switchSession(chatId)}>Open this turn</button>}
          </div> : <div
            className={`whitespace-pre-wrap rounded-xl px-3 py-2 ${
              m.role === "user" ? "mobile-chat-user ml-6" : "mobile-chat-reply mr-6"
            }`}
          >
            <button type="button" aria-label={`Copy ${m.role} message`} title="Copy message" className="float-right ml-2 p-1" onClick={() => void copyText(m.text)}><Copy size={15} /></button>
            <button type="button" aria-label={`Delete ${m.role} message`} className="float-right ml-1 p-1" disabled={!!approving}
              onClick={() => setMessages(previous => previous.filter(message => message !== m))}><Trash2 size={15} /></button>
            {m.role === "assistant" && m.text.trim() && <button type="button" aria-label="Play assistant reply" title={`Play with ${providerPreferences.aiChatProvider === "sarvam" ? "Bulbul" : "native speech"}`} className="float-right ml-1 p-1" onClick={() => speakReply(pendingClarification.current?.kind === "scope-confirmation" && pendingClarification.current.requestId === m.requestId ? "Please review the proposed steps on screen. Nothing has changed." : m.text, true, false)}><Volume2 size={15} /></button>}
            <p>{m.role === "assistant" && !(pendingClarification.current?.kind === "scope-confirmation" && pendingClarification.current.requestId === m.requestId) ? assistantInlineParts(m.text).map((part, index) =>
              part.kind === "bold" ? <strong key={index}>{part.text}</strong> :
              part.kind === "code" ? <code key={index} className="break-words">{part.text}</code> :
              <React.Fragment key={index}>{part.text}</React.Fragment>) : m.text}</p>
            {m.role === "assistant" && chatId === sessionId && i === messages.length - 1 && typeof m.requestId === "string" &&
              hasClientScopeConfirmation(pendingClarification.current, { accountId: userId, conversationId: sessionId,
                epoch: getOfflineAccountEpoch(), requestId: m.requestId }) &&
              <div className="mt-3 flex flex-wrap gap-2" aria-label="Confirm exact proposed scope">
                <button type="button" className="chip r-md min-h-10 px-3 font-semibold"
                  disabled={voiceState !== "idle" || !!approving}
                  onClick={() => {
                    if (!m.requestId || !hasClientScopeConfirmation(pendingClarification.current, { accountId: userId,
                      conversationId: sessionId, epoch: getOfflineAccountEpoch(), requestId: m.requestId })) return;
                    void sendMessage("CONFIRM SCOPE", false, undefined, null);
                  }}>Confirm scope</button>
                <button type="button" className="chip r-md min-h-10 px-3"
                  disabled={voiceState !== "idle" || !!approving}
                  onClick={() => {
                    if (!m.requestId || !hasClientScopeConfirmation(pendingClarification.current, { accountId: userId,
                      conversationId: sessionId, epoch: getOfflineAccountEpoch(), requestId: m.requestId })) return;
                    void sendMessage("CANCEL SCOPE", false, undefined, null);
                  }}>Cancel</button>
              </div>}
            {m.role === "assistant" && ["COMMITTED", "COMPLETED"].includes(m.workflowStatus ?? "") && !m.outcomeUnknown && !m.issue &&
              !(pendingClarification.current?.kind === "scope-confirmation" && pendingClarification.current.requestId === m.requestId) &&
              <p className="mt-2 text-[11px] text-ink2">{m.workflowStatus === "COMMITTED" ? "Actions confirmed and recorded" : "Workflow completed"}</p>}
            {confirmedPrefix === i + 1 && <p className="mt-2 text-[11px] text-ink2" aria-label="Chat synced through this message">Synced through here</p>}
            {m.habitWorkflow && <section className="mt-2 rounded-lg border border-line bg-surface/70 p-3" aria-label="Habit reminder workflow preview">
              <strong className="block">Habit + reminder plan</strong>
              <ol className="mt-2 grid list-decimal gap-1 pl-5 text-xs">
                <li>Create daily habit “{m.habitWorkflow.title}” · {m.habitWorkflow.durationMinutes} min · every day</li>
                <li>Schedule a real Android reminder every day at {new Date(m.habitWorkflow.reminderAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</li>
                <li>Skip only {new Date(`${m.habitWorkflow.skipDate}T12:00:00`).toLocaleDateString()}; keep the daily template</li>
              </ol>
              {m.habitWorkflow.status === "complete"
                ? <p className="mt-2 text-emerald-600">All steps synced and confirmed.</p>
                : m.habitWorkflow.status === "cancelled"
                  ? <p className="mt-2 text-ink2">Canceled before any changes were made.</p>
                  : <div className="mt-3 flex flex-wrap gap-2">
                    <button type="button" className="chip r-md min-h-10 px-3 font-semibold"
                      disabled={!!runningHabitWorkflow} onClick={() => void runHabitReminderWorkflow(m)}>
                      {runningHabitWorkflow === m.habitWorkflow.reminderRequestId ? "Applying…" : m.habitWorkflow.status === "preview" ? "Confirm and apply" : "Continue / check status"}
                    </button>
                    {m.habitWorkflow.status === "preview" && <button type="button" className="chip r-md min-h-10 px-3"
                      disabled={!!runningHabitWorkflow} onClick={() => setMessages(previous => previous.map(item => item === m
                        ? { ...item, habitWorkflow: { ...m.habitWorkflow!, status: "cancelled" }, text: "Canceled. I haven’t changed your tasks or scheduled a reminder." } : item))}>Cancel</button>}
                  </div>}
              {m.habitWorkflow.error && <p className="mt-2 text-amber-700">{m.habitWorkflow.error}</p>}
            </section>}
            {m.routineDraft && <section className="mt-2 rounded-lg border border-line bg-surface/70 p-3" aria-label="Routine draft preview">
              <strong className="block">Routine draft: {m.routineDraft.name}</strong>
              <ol className="mt-2 grid list-decimal gap-2 pl-5 text-xs">
                {m.routineDraft.preview.map(step => <li key={step.order}>
                  {step.description}<span className="block text-ink2">{step.risk} · {step.policy}</span>
                </li>)}
              </ol>
              {m.routineDraft.outcomeUnknown ? <div className="mt-2 grid gap-2"><p className="text-amber-700">Save outcome unknown. Recheck using the same idempotency key.</p>
                <button type="button" className="chip r-md min-h-10 px-3" disabled={!!savingRoutine} onClick={() => void saveRoutineDraft(m, true)}>
                  {savingRoutine === m.routineDraft.operationId ? "Checking…" : "Check save status"}
                </button></div> : m.routineDraft.saved
                ? <p className="mt-2 text-emerald-600">Saved. You can manage or run it from Assistant settings.</p>
                : m.routineDraft.cancelled
                  ? <p className="mt-2 text-ink2">Draft cancelled; it was not saved.</p>
                  : <button type="button" className="chip r-md mt-3 min-h-10 px-3 font-semibold"
                  disabled={!!savingRoutine} onClick={() => void saveRoutineDraft(m)}>
                  {savingRoutine === m.routineDraft.operationId ? "Saving routine…" : "Save routine"}
                </button>}
            </section>}
            {m.routineUpdate && <section className="mt-2 rounded-lg border border-line bg-surface/70 p-3" aria-label="Routine update preview">
              <strong>Update routine: {m.routineUpdate.currentName} → {m.routineUpdate.name}</strong>
              <p className="text-xs text-ink2">Review version {m.routineUpdate.currentVersion} before saving.</p>
              <ol className="mt-2 list-decimal pl-5 text-xs">{m.routineUpdate.preview.map(step => <li key={step.order}>{step.description}</li>)}</ol>
              {m.routineUpdate.outcome === "saved" ? <p className="mt-2 text-emerald-600">New routine version saved.</p>
                : m.routineUpdate.outcome !== "stale" && <button type="button" className="chip r-md mt-3 min-h-10 px-3" disabled={!!savingRoutine}
                  onClick={() => void saveRoutineUpdate(m, m.routineUpdate?.outcome === "unknown")}>
                  {savingRoutine === m.routineUpdate.id ? "Checking…" : m.routineUpdate.outcome === "unknown" ? "Check save status" : "Save routine changes"}
                </button>}
              {m.routineUpdate.error && <p className="mt-2 text-xs text-amber-700">{m.routineUpdate.error}</p>}
            </section>}
            {m.routineRun && <section className="mt-2 rounded-lg border border-line bg-surface/70 p-3" aria-label="Saved routine run preview">
              <strong className="block">Run routine: {m.routineRun.name}</strong>
              <p className="text-xs text-ink2">Saved version {m.routineRun.version} · review the exact steps before running</p>
              <ol className="mt-2 grid list-decimal gap-2 pl-5 text-xs">
                {m.routineRun.preview.map(step => <li key={step.order}>
                  {step.description}<span className="block text-ink2">{step.risk} · {step.policy}{Object.keys(step.input).length ? ` · ${JSON.stringify(step.input)}` : ""}</span>
                </li>)}
              </ol>
              {m.routineRun.status === "COMPLETED"
                ? <p className="mt-2 text-emerald-600">Completed. Refreshing saved task data.</p>
                : ["RUNNING", "AWAITING_APPROVAL"].includes(m.routineRun.status ?? "")
                  ? <p className="mt-2 text-ink2">Run status: {(m.routineRun.status ?? "").toLowerCase().replaceAll("_", " ")}. Check routine history in Assistant settings before retrying.</p>
                : <button type="button" className="chip r-md mt-3 inline-flex min-h-10 items-center gap-2 px-3 font-semibold"
                  disabled={!!runningRoutine}
                  onClick={() => void runRoutine(m)}>
                  <Play size={15} />{runningRoutine === `${m.routineRun.id}:${m.routineRun.requestId ?? ""}` ? "Running…" : m.routineRun.status === "WAITING_DEVICE" && m.routineRun.runId ? "Continue device action" : ["PARTIALLY_COMMITTED", "FAILED"].includes(m.routineRun.status ?? "") ? "Review and resume run" : m.routineRun.status || m.routineRun.requestId ? "Check this run" : "Run routine"}
                </button>}
              {m.routineRun.error && <p className="mt-2 text-rose-600">{m.routineRun.error}</p>}
            </section>}
            {m.routineDelete && <section className="mt-2 rounded-lg border border-line bg-surface/70 p-3" aria-label="Routine deletion preview">
              <strong className="block">Delete routine: {m.routineDelete.name}</strong>
              <p className="mt-1 text-xs text-ink2">Saved version {m.routineDelete.version}. Its run history will remain. This cannot be undone.</p>
              {m.routineDelete.status === "deleted"
                ? <p className="mt-2 text-emerald-600">Routine removed. Run history retained.</p>
                : m.routineDelete.status === "absent"
                  ? <p className="mt-2 text-amber-700">Routine is already inactive. This request did not confirm its deletion.</p>
                : m.routineDelete.status === "stale"
                  ? <p className="mt-2 text-amber-700">{m.routineDelete.error ?? "This preview is stale. Request a fresh preview."}</p>
                  : m.routineDelete.status === "unknown"
                    ? <div className="mt-2 grid gap-2"><p className="text-amber-700">Deletion outcome is not confirmed. Check the saved routine before trying again.</p>
                      <button type="button" className="chip r-md min-h-10 px-3" disabled={!!deletingRoutine} onClick={() => void deleteRoutineFromAssistant(m, true)}>
                        {deletingRoutine === m.routineDelete.id ? "Checking…" : "Check deletion status"}
                      </button></div>
                    : <div className="mt-2 grid gap-2"><button type="button" className="chip r-md min-h-10 px-3 font-semibold text-rosy"
                      disabled={!!deletingRoutine} onClick={() => void deleteRoutineFromAssistant(m)}>
                      {deletingRoutine === m.routineDelete.id ? "Deleting…" : m.routineDelete.status === "failed" ? "Review and retry deletion" : "Review and delete routine"}
                    </button>{m.routineDelete.error && <p className="text-amber-700">{m.routineDelete.error}</p>}</div>}
            </section>}
            {m.proactiveRuleCreate && <section className="mt-2 rounded-lg border border-line bg-surface/70 p-3" aria-label="Notification rule creation preview">
              <strong className="block">Review notification rule: {m.proactiveRuleCreate.definition.name}</strong>
              <p className="mt-1 text-xs text-ink2">No rule has been saved. Android scheduling and notification delivery require device reconciliation.</p>
              <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap rounded bg-surface p-2 text-xs">{JSON.stringify(m.proactiveRuleCreate.definition, null, 2)}</pre>
              {m.proactiveRuleCreate.status === "saved" ? <p className="mt-2 text-emerald-600">Notification rule saved.</p>
                : m.proactiveRuleCreate.status === "unknown" ? <div className="mt-2 grid gap-2"><p className="text-amber-700">Save status is not confirmed.</p>
                  <button type="button" className="chip r-md min-h-10 px-3" disabled={!!savingRoutine} onClick={() => void saveProactiveRuleCreate(m, true)}>
                    {savingRoutine === m.proactiveRuleCreate.operationId ? "Checking…" : "Check save status"}
                  </button>
                </div>
                : m.proactiveRuleCreate.status === "failed" ? <p className="mt-2 text-amber-700">{m.proactiveRuleCreate.error} Request a fresh preview before trying again.</p>
                  : <button type="button" className="chip r-md mt-3 min-h-10 px-3" disabled={!!savingRoutine} onClick={() => void saveProactiveRuleCreate(m)}>
                    {savingRoutine === m.proactiveRuleCreate.operationId ? "Saving…" : "Confirm and save rule"}
                  </button>}
              {m.proactiveRuleCreate.error && m.proactiveRuleCreate.status !== "failed" && <p className="mt-2 text-xs text-amber-700">{m.proactiveRuleCreate.error}</p>}
            </section>}
            {m.proactiveRuleUpdate && <section className="mt-2 rounded-lg border border-line bg-surface/70 p-3" aria-label="Notification rule change preview">
              <strong className="block">Review notification rule changes: {m.proactiveRuleUpdate.name}</strong>
              <p className="mt-1 text-xs text-ink2">Saved version {m.proactiveRuleUpdate.version}. No change is made until you confirm below.</p>
              <dl className="mt-2 grid gap-2 text-xs">
                {(Object.keys(m.proactiveRuleUpdate.proposed) as Array<keyof AssistantRuleDefinition>)
                  .filter(key => JSON.stringify(m.proactiveRuleUpdate?.current[key]) !== JSON.stringify(m.proactiveRuleUpdate?.proposed[key]))
                  .map(key => <div key={key}><dt className="font-semibold">{key}</dt><dd className="break-words text-ink2">
                    {JSON.stringify(m.proactiveRuleUpdate?.current[key])} → {JSON.stringify(m.proactiveRuleUpdate?.proposed[key])}
                  </dd></div>)}
              </dl>
              {m.proactiveRuleUpdate.status === "saved" ? <p className="mt-2 text-emerald-600">Notification rule changes saved.</p>
                : m.proactiveRuleUpdate.status === "stale" ? <p className="mt-2 text-amber-700">{m.proactiveRuleUpdate.error}</p>
                  : m.proactiveRuleUpdate.status === "unknown" ? <div className="mt-2 grid gap-2"><p className="text-amber-700">The save outcome is not confirmed. Check the active rule before trying again.</p>
                    <button type="button" className="chip r-md min-h-10 px-3" disabled={!!savingRoutine} onClick={() => void saveProactiveRuleUpdate(m, true)}>
                      {savingRoutine === m.proactiveRuleUpdate.id ? "Checking…" : "Check save status"}
                    </button></div>
                    : <button type="button" className="chip r-md mt-3 min-h-10 px-3" disabled={!!savingRoutine} onClick={() => void saveProactiveRuleUpdate(m)}>
                      {savingRoutine === m.proactiveRuleUpdate.id ? "Saving…" : "Confirm and save rule changes"}
                    </button>}
              {m.proactiveRuleUpdate.error && m.proactiveRuleUpdate.status !== "stale" && <p className="mt-2 text-xs text-amber-700">{m.proactiveRuleUpdate.error}</p>}
            </section>}
            {m.proactiveRuleDelete && <section className="mt-2 rounded-lg border border-line bg-surface/70 p-3" aria-label="Notification rule deletion preview">
              <strong className="block">Delete notification rule: {m.proactiveRuleDelete.name}</strong>
              <p className="mt-1 text-xs text-ink2">Saved version {m.proactiveRuleDelete.version}. Event history will remain. This cannot be undone.</p>
              {m.proactiveRuleDelete.status === "deleted"
                ? <p className="mt-2 text-emerald-600">Notification rule removed. Event history retained.</p>
                : m.proactiveRuleDelete.status === "absent"
                  ? <p className="mt-2 text-amber-700">Notification rule is already inactive. This request did not confirm its deletion.</p>
                  : m.proactiveRuleDelete.status === "stale"
                    ? <p className="mt-2 text-amber-700">{m.proactiveRuleDelete.error ?? "This preview is stale. Request a fresh preview."}</p>
                    : m.proactiveRuleDelete.status === "unknown"
                      ? <div className="mt-2 grid gap-2"><p className="text-amber-700">Deletion outcome is not confirmed. Check saved rule status before trying again.</p>
                        <button type="button" className="chip r-md min-h-10 px-3" disabled={!!deletingRule} onClick={() => void deleteProactiveRuleFromAssistant(m, true)}>
                          {deletingRule === m.proactiveRuleDelete.id ? "Checking…" : "Check deletion status"}
                        </button></div>
                      : <div className="mt-2 grid gap-2"><button type="button" className="chip r-md min-h-10 px-3 font-semibold text-rosy"
                        disabled={!!deletingRule} onClick={() => void deleteProactiveRuleFromAssistant(m)}>
                        {deletingRule === m.proactiveRuleDelete.id ? "Deleting…" : m.proactiveRuleDelete.status === "failed" ? "Review and retry deletion" : "Review and delete notification rule"}
                      </button>{m.proactiveRuleDelete.error && <p className="text-amber-700">{m.proactiveRuleDelete.error}</p>}</div>}
            </section>}
            {m.famInvitationResponse && <section className="mt-2 rounded-lg border border-line bg-surface/70 p-3" aria-label="Fam invitation response confirmation">
              <strong>{m.famInvitationResponse.action === "accept" ? "Accept" : "Decline"} invitation to {m.famInvitationResponse.famName}</strong>
              <p className="text-xs text-ink2">Expires {new Date(m.famInvitationResponse.expiresAt).toLocaleString()}</p>
              {m.famInvitationResponse.error && <p className="mt-2 text-amber-700">{m.famInvitationResponse.error}</p>}
              {m.famInvitationResponse.status === "confirmed" ? <p>Invitation response confirmed.</p>
                : m.famInvitationResponse.status ? <p>Response was not confirmed. Check invitations and membership before further action.</p>
                : <button type="button" className="chip r-md mt-3 min-h-10 px-3" disabled={!!savingRoutine} onClick={() => void respondFamInvitationFromAssistant(m)}>Review and {m.famInvitationResponse.action} invitation</button>}
            </section>}
            {m.famMemberRemoval && <section className="mt-2 rounded-lg border border-line bg-surface/70 p-3" aria-label="Remove Fam member confirmation">
              <strong>Remove {m.famMemberRemoval.memberName} from {m.famMemberRemoval.famName}</strong>
              <p className="mt-1 text-xs text-ink2">They will need a new invitation to rejoin.</p>
              {m.famMemberRemoval.error && <p className="mt-2 text-xs text-amber-700">{m.famMemberRemoval.error}</p>}
              {m.famMemberRemoval.status === "removed" ? <p className="mt-2">Member removal confirmed.</p>
                : m.famMemberRemoval.status ? <p className="mt-2 text-amber-700">Removal was not confirmed. Check current Fam membership before taking further action.</p>
                : <button type="button" className="chip r-md mt-3 min-h-10 px-3" disabled={!!savingRoutine} onClick={() => void removeFamMemberFromAssistant(m)}>Review and remove member</button>}
            </section>}
            {m.famDelete && <section className="mt-2 rounded-lg border border-line bg-surface/70 p-3" aria-label="Delete Fam confirmation">
              <strong>Permanently delete {m.famDelete.famName}</strong>
              <p className="mt-1 text-xs text-ink2">Shared Fam data will be deleted. This cannot be undone.</p>
              {m.famDelete.error && <p className="mt-2 text-amber-700">{m.famDelete.error}</p>}
              {m.famDelete.status === "deleted" ? <p>Fam deletion confirmed.</p>
                : m.famDelete.status ? <p>Deletion was not confirmed. Check the Fam screen before further action; loss of access does not prove deletion.</p>
                : <button type="button" className="chip r-md mt-3 min-h-10 px-3 text-rosy" disabled={!!savingRoutine} onClick={() => void deleteFamFromAssistant(m)}>Review and permanently delete Fam</button>}
            </section>}
            {m.famCreate && <section className="mt-2 rounded-lg border border-line bg-surface/70 p-3" aria-label="Create Fam confirmation">
              <strong>Create Fam: {m.famCreate.name}</strong>
              <p className="mt-1 text-xs">Cost: {m.famCreate.expectedCost} coins</p>
              {m.famCreate.description && <p className="text-xs">{m.famCreate.description}</p>}
              {m.famCreate.icon && <p className="text-xs">Icon: {m.famCreate.icon}</p>}
              {m.famCreate.error && <p className="text-amber-700">{m.famCreate.error}</p>}
              {m.famCreate.status === "created" ? <p>Fam creation confirmed.</p>
                : m.famCreate.status ? <p>Creation was not confirmed. Check owned Fams and coin balance before further action.</p>
                : <button type="button" className="chip r-md mt-3 min-h-10 px-3" disabled={!!savingRoutine} onClick={() => void createFamFromAssistant(m)}>Review and create for {m.famCreate.expectedCost} coins</button>}
            </section>}
            {m.availabilityDays && <section className="mt-2 rounded-lg border border-line bg-surface/70 p-3" aria-label="Availability change confirmation">
              <strong>Update weekday availability</strong>
              <p className="text-xs">{m.availabilityDays.days.map(day => ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][day]).join(", ")} · {m.availabilityDays.profile.timeZone}</p>
              <ul className="mt-2 grid gap-1 text-xs">{m.availabilityDays.days.map(day => {
                const previous = m.availabilityDays!.previousProfile.weeklyWindows.filter(window => window.days.includes(day));
                return <li key={day}>{["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][day]}: {previous.length ? previous.map(window => `${window.start}–${window.end}`).join(", ") : "Unavailable"} → {m.availabilityDays!.windows.length ? m.availabilityDays!.windows.map(window => `${window.start}–${window.end}`).join(", ") : "Unavailable"}</li>;
              })}</ul>
              <p className="text-xs text-ink2">Other weekdays and date overrides are preserved. Date overrides take precedence over these weekly hours.</p>
              {m.availabilityDays.error && <p className="text-amber-700">{m.availabilityDays.error}</p>}
              {m.availabilityDays.status ? <p>{m.availabilityDays.status === "saved" ? "Availability saved." : "Save not confirmed. Check Assistant settings before further action."}</p>
                : <button type="button" className="chip r-md mt-3 min-h-10 px-3" disabled={!!savingRoutine} onClick={() => void saveAvailabilityFromAssistant(m)}>Review and save availability</button>}
            </section>}
            {m.availabilityProfileUpdate && <section className="mt-2 rounded-lg border border-line bg-surface/70 p-3" aria-label="Availability profile update preview">
              <strong>Review availability profile changes</strong>
              <p className="mt-1 text-xs text-ink2">Timezone: {m.availabilityProfileUpdate.currentProfile.timeZone} → {m.availabilityProfileUpdate.proposedProfile.timeZone}</p>
              <p className="text-xs text-ink2">Date overrides: {m.availabilityProfileUpdate.currentProfile.dateOverrides.length} → {m.availabilityProfileUpdate.proposedProfile.dateOverrides.length}; weekly windows are preserved.</p>
              <details className="mt-2 text-xs">
                <summary className="cursor-pointer underline">Review the complete current and proposed profile</summary>
                <div className="mt-2 grid gap-2">
                  <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded bg-surface p-2">Current: {JSON.stringify(m.availabilityProfileUpdate.currentProfile, null, 2)}</pre>
                  <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded bg-surface p-2">Proposed: {JSON.stringify(m.availabilityProfileUpdate.proposedProfile, null, 2)}</pre>
                </div>
              </details>
              {m.availabilityProfileUpdate.status === "saved" ? <p className="mt-2 text-emerald-600">Availability profile saved.</p>
                : m.availabilityProfileUpdate.status === "stale" ? <p className="mt-2 text-amber-700">{m.availabilityProfileUpdate.error}</p>
                  : m.availabilityProfileUpdate.status === "unknown" ? <div className="mt-2 grid gap-2"><p className="text-amber-700">Save outcome is unknown. Check the saved profile before trying again.</p>
                    <button type="button" className="chip r-md min-h-10 px-3" disabled={!!savingRoutine} onClick={() => void saveAvailabilityProfileUpdate(m, true)}>
                      {savingRoutine === "availability-profile" ? "Checking…" : "Check availability save status"}
                    </button></div>
                    : <button type="button" className="chip r-md mt-3 min-h-10 px-3" disabled={!!savingRoutine} onClick={() => void saveAvailabilityProfileUpdate(m)}>
                      {savingRoutine === "availability-profile" ? "Saving…" : "Confirm and save availability"}
                    </button>}
              {m.availabilityProfileUpdate.error && <p className="mt-2 text-xs text-amber-700">{m.availabilityProfileUpdate.error}</p>}
            </section>}
            {m.famLeave && <section className="mt-2 rounded-lg border border-line bg-surface/70 p-3" aria-label="Leave Fam confirmation">
              <strong>Leave {m.famLeave.famName}</strong>
              <p className="mt-1 text-xs text-ink2">You will need a new invitation to rejoin.</p>
              {m.famLeave.error && <p className="mt-2 text-xs text-amber-700">{m.famLeave.error}</p>}
              {m.famLeave.status === "left" ? <p className="mt-2">Membership removal confirmed.</p>
                : m.famLeave.status ? <p className="mt-2 text-amber-700">{m.famLeave.status === "unknown" ? "Outcome unknown. Check your Fam memberships before taking further action." : "Leaving was not confirmed. Check the Fam screen for current membership and permissions."}</p>
                : <button type="button" className="chip r-md mt-3 min-h-10 px-3" disabled={!!savingRoutine} onClick={() => void leaveFamFromAssistant(m)}>Review and leave Fam</button>}
            </section>}
            {m.famInvite && <section className="mt-2 rounded-lg border border-line bg-surface/70 p-3" aria-label="Fam invitation preview">
              <strong className="block">Invite to {m.famInvite.famName}</strong>
              <p className="mt-1 text-xs text-ink2">Send an invitation to @{m.famInvite.username}. They must accept before joining.</p>
              {m.famInvite.status === "sent" ? <p className="mt-2 text-emerald-600">Invitation sent.</p>
                : m.famInvite.status === "unknown" ? <p className="mt-2 text-amber-600">Outcome unknown. Check Fam invitations before retrying.</p>
                  : m.famInvite.status === "failed" ? <p className="mt-2 text-rose-600">The invite was not confirmed. Check the message above.</p>
                    : <button type="button" className="chip r-md mt-3 min-h-10 px-3 font-semibold"
                      disabled={!!sendingFamInvite} onClick={() => void sendFamInvite(m)}>
                      {sendingFamInvite === `${m.famInvite.famId}:${m.famInvite.username}` ? "Sending invite…" : "Send invite"}
                    </button>}
            </section>}
            {m.famGoal && <section className="mt-2 rounded-lg border border-line bg-surface/70 p-3" aria-label="Fam goal proposal">
              <strong className="block">Propose a goal for {m.famGoal.famName}</strong>
              <p className="mt-1 text-sm">{m.famGoal.description}</p>
              <p className="mt-1 text-xs text-ink2">Target: {m.famGoal.targetValue} · Fam members vote before it becomes active.</p>
              {m.famGoal.status === "submitted" ? <p className="mt-2 text-emerald-600">Goal proposal submitted for voting.</p>
                : m.famGoal.status === "unknown" ? <p className="mt-2 text-amber-600">Outcome unknown. Check Fam goals before retrying.</p>
                  : m.famGoal.status === "failed" ? <p className="mt-2 text-rose-600">The proposal was not confirmed. Check the message above.</p>
                    : <button type="button" className="chip r-md mt-3 min-h-10 px-3 font-semibold"
                      disabled={!!sendingFamGoal} onClick={() => void submitFamGoal(m)}>
                      {sendingFamGoal === `${m.famGoal.famId}:${m.famGoal.description}` ? "Submitting proposal…" : "Propose goal"}
                    </button>}
            </section>}
            {m.famGoalVote && <section className="mt-2 rounded-lg border border-line bg-surface/70 p-3" aria-label="Fam goal vote confirmation">
              <strong className="block">{m.famGoalVote.approve ? "Approve" : "Oppose"} goal in {m.famGoalVote.famName}</strong>
              <p className="mt-1 text-sm">{m.famGoalVote.description}</p>
              <p className="mt-1 text-xs text-ink2">Target: {m.famGoalVote.targetValue}{m.famGoalVote.approve ? " · Your vote could activate this goal if enough members approve." : ""}</p>
              {m.famGoalVote.status === "submitted" ? <p className="mt-2 text-emerald-600">Vote recorded{m.famGoalVote.activated ? "; goal activated." : "."}</p>
                : m.famGoalVote.status === "unknown" ? <p className="mt-2 text-amber-600">Outcome unknown. Check Fam goals before retrying.</p>
                  : m.famGoalVote.status === "failed" ? <p className="mt-2 text-rose-600">Vote was not confirmed. Check the message above.</p>
                    : <button type="button" className="chip r-md mt-3 min-h-10 px-3 font-semibold"
                      disabled={!!sendingFamGoalVote} onClick={() => void submitFamGoalVote(m)}>
                      {sendingFamGoalVote === m.famGoalVote.goalId ? "Submitting vote…" : `Confirm ${m.famGoalVote.approve ? "approval" : "opposition"}`}
                    </button>}
            </section>}
            {m.famGoalContribution && <section className="mt-2 rounded-lg border border-line bg-surface/70 p-3" aria-label="Fam goal contribution confirmation">
              <strong className="block">Contribute to {m.famGoalContribution.famName} goal</strong>
              <p className="mt-1 text-sm">{m.famGoalContribution.description}</p>
              <p className="mt-1 text-xs text-ink2">Add {m.famGoalContribution.amount} · progress {m.famGoalContribution.currentValue} → {m.famGoalContribution.projectedValue} of {m.famGoalContribution.targetValue}{m.famGoalContribution.projectedValue >= m.famGoalContribution.targetValue ? " · completes the goal" : ""}</p>
              {m.famGoalContribution.status === "submitted" ? <p className="mt-2 text-emerald-600">Contribution recorded{m.famGoalContribution.completed ? "; goal completed." : "."}</p>
                : m.famGoalContribution.status === "unknown" ? <div className="mt-2"><p className="text-amber-600">Outcome unknown. Retry with the same saved operation ID to safely recover its receipt.</p><button type="button" className="chip r-md mt-2 min-h-10 px-3 font-semibold" disabled={!!sendingFamContribution} onClick={() => void contributeToFamGoal(m)}>Retry safely</button></div>
                  : m.famGoalContribution.status === "failed" ? <p className="mt-2 text-rose-600">Contribution was not confirmed. Check the message above.</p>
                    : <button type="button" className="chip r-md mt-3 min-h-10 px-3 font-semibold"
                      disabled={!!sendingFamContribution} onClick={() => void contributeToFamGoal(m)}>
                      {sendingFamContribution === `goal:${m.famGoalContribution.goalId}` ? "Contributing…" : "Confirm contribution"}
                    </button>}
            </section>}
            {m.famChallenge && <section className="mt-2 rounded-lg border border-line bg-surface/70 p-3" aria-label="Fam challenge preview">
              <strong className="block">Challenge {m.famChallenge.opponentName} in {m.famChallenge.famName}</strong>
              <p className="mt-1 text-sm">{m.famChallenge.metric} · target {m.famChallenge.target}</p>
              {m.famChallenge.status === "sent" ? <p className="mt-2 text-emerald-600">Challenge sent; they must accept or decline.</p>
                : m.famChallenge.status === "unknown" ? <p className="mt-2 text-amber-600">Outcome unknown. Check Fam challenges before retrying.</p>
                  : m.famChallenge.status === "failed" ? <p className="mt-2 text-rose-600">Challenge was not confirmed. Check the message above.</p>
                    : <button type="button" className="chip r-md mt-3 min-h-10 px-3 font-semibold"
                      disabled={!!sendingFamChallenge} onClick={() => void sendFamChallenge(m)}>
                      {sendingFamChallenge === `${m.famChallenge.famId}:${m.famChallenge.opponentId}` ? "Sending challenge…" : "Send challenge"}
                    </button>}
            </section>}
            {m.famChallengeResponse && <section className="mt-2 rounded-lg border border-line bg-surface/70 p-3" aria-label="Fam challenge response confirmation">
              <strong className="block">{m.famChallengeResponse.action === "accept" ? "Accept" : "Decline"} challenge in {m.famChallengeResponse.famName}</strong>
              <p className="mt-1 text-sm">{m.famChallengeResponse.challengerName}: {m.famChallengeResponse.metric} · target {m.famChallengeResponse.target}</p>
              {m.famChallengeResponse.status === "resolved" ? <p className="mt-2 text-emerald-600">Your response was recorded.</p>
                : m.famChallengeResponse.status === "unknown" ? <p className="mt-2 text-amber-600">Outcome unknown. Check the challenge in Fam before trying again.</p>
                  : m.famChallengeResponse.status === "failed" ? <p className="mt-2 text-rose-600">Response was not confirmed. Check the message above.</p>
                    : <button type="button" className="chip r-md mt-3 min-h-10 px-3 font-semibold"
                      disabled={!!respondingFamChallenge} onClick={() => void respondToFamChallenge(m)}>
                      {respondingFamChallenge === m.famChallengeResponse.challengeId ? "Sending response…" : `Confirm ${m.famChallengeResponse.action}`}
                    </button>}
            </section>}
            {m.famChallengeContribution && <section className="mt-2 rounded-lg border border-line bg-surface/70 p-3" aria-label="Fam challenge contribution confirmation">
              <strong className="block">Contribute to {m.famChallengeContribution.metric} in {m.famChallengeContribution.famName}</strong>
              <p className="mt-1 text-xs text-ink2">Your progress {m.famChallengeContribution.currentValue} → {m.famChallengeContribution.projectedValue} of {m.famChallengeContribution.target} · other member {m.famChallengeContribution.otherValue} of {m.famChallengeContribution.target} · add {m.famChallengeContribution.amount}</p>
              <p className="mt-1 text-xs text-ink2">Reaching the target resolves the challenge and may award its configured reward.</p>
              {m.famChallengeContribution.status === "submitted" ? <p className="mt-2 text-emerald-600">Contribution recorded{m.famChallengeContribution.completed ? "; challenge completed." : "."}</p>
                : m.famChallengeContribution.status === "unknown" ? <div className="mt-2"><p className="text-amber-600">Outcome unknown. Retry with the same saved operation ID to safely recover its receipt.</p><button type="button" className="chip r-md mt-2 min-h-10 px-3 font-semibold" disabled={!!sendingFamContribution} onClick={() => void contributeToFamChallenge(m)}>Retry safely</button></div>
                  : m.famChallengeContribution.status === "failed" ? <p className="mt-2 text-rose-600">Contribution was not confirmed. Check the message above.</p>
                    : <button type="button" className="chip r-md mt-3 min-h-10 px-3 font-semibold"
                      disabled={!!sendingFamContribution} onClick={() => void contributeToFamChallenge(m)}>
                      {sendingFamContribution === `challenge:${m.famChallengeContribution.challengeId}` ? "Contributing…" : "Confirm contribution"}
                    </button>}
            </section>}
            {m.reminderCancel && <section className="mt-2 rounded-lg border border-line bg-surface/70 p-3" aria-label="Review reminder cancellation">
              <strong className="block">Cancel reminder: {m.reminderCancel.title}</strong>
              <p className="text-xs text-ink2">{new Date(m.reminderCancel.scheduledAt).toLocaleString()}{reminderDaysLabel(m.reminderCancel.repeatDays) ? ` · Every ${reminderDaysLabel(m.reminderCancel.repeatDays)}` : ""} · This device only</p>
              {supportsDeviceReminders() ? <button type="button" className="chip r-md mt-2 min-h-10 px-3 text-rosy" disabled={voiceState === "thinking"} onClick={() => {
                const preview = m.reminderCancel;
                if (!preview || reminderCancelBusy.current) return;
                setMessages(previous => previous.map(message => message === m ? { ...message, reminderCancel: undefined } : message));
                void cancelReminderFromRequest(preview.title, false, preview);
              }}>Confirm cancellation on this device</button> : <p className="mt-2 text-xs text-ink2">Open Karma on the Android device that scheduled this reminder. Nothing has been cancelled.</p>}
            </section>}
            {m.reminder && !m.reminder.cancelled && !m.reminder.cancellationRefreshRequired && <button type="button" className="chip r-md mt-2 min-h-10 px-3 text-xs text-rosy"
              onClick={() => void cancelReminderFromChat(m)}>{m.reminder.deviceCancelled ? "Retry reminder sync" : "Cancel on this device"}</button>}
            {m.reminder?.cancellationRefreshRequired && <p className="mt-2 text-xs text-ink2">Refresh reminders before trying again.</p>}
            {m.reminderList?.map(reminder => <div key={reminder.id} className="mt-2 rounded-lg border border-line px-2.5 py-2 text-xs">
              <strong className="block">{reminder.title}</strong>
              <span className="text-ink2">{reminderDaysLabel(reminder.repeatDays) ? `Every ${reminderDaysLabel(reminder.repeatDays)} · ${new Date(reminder.scheduledAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : new Date(reminder.scheduledAt).toLocaleString()} · {reminder.status.toLowerCase().replaceAll("_", " ")}{reminder.lastAction ? ` · ${reminder.lastAction}${reminder.snoozedUntil ? ` until ${new Date(reminder.snoozedUntil).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : ""}` : ""}</span>
              {reminder.deviceId && reminder.notificationId && !reminder.cancelled && !reminder.cancellationRefreshRequired && <button type="button" className="chip r-md mt-2 min-h-9 px-2.5 text-rosy"
                onClick={() => void cancelListedReminder(m, reminder)}>{reminder.deviceCancelled ? "Retry reminder sync" : "Cancel on this device"}</button>}
              {reminder.cancellationRefreshRequired && <span className="ml-2 text-ink2">Refresh required</span>}
              {reminder.cancelled && <span className="ml-2 text-ink2">{reminder.otherDevicesScheduled ? "Cancelled here · still scheduled on another device" : "Cancelled here"}</span>}
            </div>)}
            {m.offer && <button type="button" className="chip r-md my-1 min-h-11 px-3 text-left"
              disabled={voiceState === "thinking"} onClick={() => { if (m.offer) void sendMessage(m.offer.label); }}>
              {m.offer.label}
            </button>}
            {m.role === "assistant" && m.requestId && m.issue && !(m.issue === "empty-reply" && m.workflowStatus === "FAILED" && !m.outcomeUnknown) && <button type="button" className="chip r-md mt-2 min-h-9 px-2.5 text-xs"
              onClick={() => void checkWorkflowStatus(m)}>Check action status</button>}
            {m.choices?.map(choice => <button key={choice.taskId} type="button"
              className="chip r-md my-1 block min-h-11 w-full px-3 text-left"
              disabled={voiceState === "thinking"} onClick={() => void sendMessage(choice.title, false, choice)}>
              {choice.label}
            </button>)}
            {m.deleteProposal && <div className="mt-2 flex flex-wrap gap-2">
              <button type="button" className="chip r-md min-h-11 px-3 text-rosy" disabled={voiceState === "thinking"}
                onClick={() => { if (m.deleteProposal) void confirmDelete(m.deleteProposal); }}>Confirm deletion</button>
              <button type="button" className="chip r-md min-h-11 px-3" onClick={() => setMessages(previous =>
                previous.map(message => message === m ? { ...message, deleteProposal: undefined } : message))}>Cancel</button>
            </div>}
            {m.bulkMoveSummary && <section className="mt-2 rounded-lg border border-line bg-surface/70 p-3" aria-label="Bulk task move review">
              <strong className="block">Move {m.bulkMoveSummary.included.length} task{m.bulkMoveSummary.included.length === 1 ? "" : "s"} to {new Date(m.bulkMoveSummary.targetDate).toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" })}</strong>
              {m.bulkMoveSummary.included.length > 0 && <div className="mt-2"><span className="text-xs font-semibold text-ink2">Included</span>
                <ul className="mt-1 list-inside list-disc text-sm">{m.bulkMoveSummary.included.slice(0, 20).map(task => <li key={task.id}>{task.title}</li>)}</ul>
                {m.bulkMoveSummary.included.length > 20 && <p className="text-xs text-ink3">And {m.bulkMoveSummary.included.length - 20} more.</p>}
              </div>}
              {m.bulkMoveSummary.excluded.length > 0 && <div className="mt-2"><span className="text-xs font-semibold text-ink2">Left unchanged</span>
                <ul className="mt-1 list-inside list-disc text-sm">{m.bulkMoveSummary.excluded.slice(0, 20).map(task => <li key={task.id}>{task.title} — {task.reason === "excluded-title" ? "excluded by your instruction" : task.reason === "due-today" ? "due today" : "deadline has passed"}</li>)}</ul>
                {m.bulkMoveSummary.excluded.length > 20 && <p className="text-xs text-ink3">And {m.bulkMoveSummary.excluded.length - 20} more.</p>}
              </div>}
            </section>}
            {m.approvals?.filter(action => !action.applied).map(action => (
              <div key={action.approvalId} className="mt-2">
                <ApprovalChanges changes={action.changes} />
                <button type="button" className="underline disabled:opacity-60" disabled={!!approving || !!action.stale}
                  onClick={() => void approve(action.approvalId)}>{action.stale ? "Superseded by your newer request" : approving === action.approvalId ? "Applying changes…" : "Approve changes"}</button>
              </div>
            ))}
          </div>}
          </React.Fragment>
        ))}
      </div>

      {(!embedded || settingsContainer) && (embedded && settingsContainer ? createPortal(
      <div className="mobile-chat-settings">
      {embedded && <details className="relative px-3 py-2 text-xs">
        <summary>Voice and schedule settings</summary>
        <div className="mobile-chat-options">
          <label className="flex items-center gap-2 px-3 py-2 text-xs">
            <input type="checkbox" checked={sessionSyncEnabled} disabled={!sessionSyncLoaded} onChange={event => void changeSessionSync(event.target.checked)} /> Sync saved chats across devices
          </label>
          <p className="px-3 pb-2 text-[11px] text-ink3">Chat text is stored on Karma servers without end-to-end encryption. Turning sync off deletes server copies; this device keeps its local chats.</p>
          <label className="flex items-center gap-2 px-3 py-2 text-xs">
            <input type="checkbox" checked={followUp} disabled={voicePreferenceChanging || (embedded && supportsAssistantNotification() && !notificationReady)} onChange={event => void setFollowUpEnabled(event.target.checked)} /> Listen for follow-ups after voice replies
          </label>
          <label className="flex items-center justify-between gap-2 px-3 py-2 text-xs">Follow-up listening timeout
            <select className="chip r-md min-h-9 px-2" value={followUpTimeout} onChange={event => setFollowUpTimeout(normalizeFollowUpTimeout(Number(event.target.value)))}>
              {FOLLOW_UP_TIMEOUTS.map(timeout => <option key={timeout} value={timeout}>{timeout / 60_000} min</option>)}
            </select>
          </label>
          <label className="flex items-center justify-between gap-2 px-3 py-2 text-xs">Stop listening after
            <select className="chip r-md min-h-9 px-2" value={recognitionTimeoutMs} onChange={event => setRecognitionTimeoutMs(normalizeRecognitionTimeout(Number(event.target.value)))}>
              {RECOGNITION_TIMEOUTS_MS.map(timeout => <option key={timeout} value={timeout}>{timeout / 1000} sec</option>)}
            </select>
          </label>
          <label className="flex items-center justify-between gap-2 px-3 py-2 text-xs">Silence before sending
            <select className="chip r-md min-h-9 px-2" value={silenceTimeoutMs} onChange={event => setSilenceTimeoutMs(normalizeSilenceTimeout(Number(event.target.value)))}>
              {SILENCE_TIMEOUTS_MS.map(timeout => <option key={timeout} value={timeout}>{timeout / 1000} sec</option>)}
            </select>
          </label>
          {onlineAI && <div className="grid grid-cols-2 gap-2 px-3 pb-2">
            <label>Available from <input type="time" value={availableFrom} onChange={e => setAvailableFrom(e.target.value)} /></label>
            <label>Available until <input type="time" value={availableUntil} onChange={e => setAvailableUntil(e.target.value)} /></label>
          </div>}
        </div>
      </details>}
      {embedded && diagnosticsPanel}
      {!embedded && <label className="flex items-center gap-2 px-3 py-2 text-xs">
        <input type="checkbox" checked={sessionSyncEnabled} disabled={!sessionSyncLoaded} onChange={event => void changeSessionSync(event.target.checked)} /> Sync saved chats across devices
      </label>}
      {!embedded && <p className="px-3 pb-2 text-[11px] text-ink3">Chat text is stored on Karma servers without end-to-end encryption. Turning sync off deletes server copies; this device keeps its local chats.</p>}
      {!embedded && <label className="flex items-center gap-2 px-3 py-2 text-xs">
        <input type="checkbox" checked={followUp} disabled={voicePreferenceChanging || (embedded && supportsAssistantNotification() && !notificationReady)} onChange={event => void setFollowUpEnabled(event.target.checked)} /> Listen for follow-ups after voice replies
      </label>}
      {!embedded && <label className="flex items-center justify-between gap-2 px-3 py-2 text-xs">Follow-up listening timeout
        <select className="chip r-md min-h-9 px-2" value={followUpTimeout} onChange={event => setFollowUpTimeout(normalizeFollowUpTimeout(Number(event.target.value)))}>
          {FOLLOW_UP_TIMEOUTS.map(timeout => <option key={timeout} value={timeout}>{timeout / 60_000} min</option>)}
        </select>
      </label>}
      {!embedded && <label className="flex items-center justify-between gap-2 px-3 py-2 text-xs">Stop listening after
        <select className="chip r-md min-h-9 px-2" value={recognitionTimeoutMs} onChange={event => setRecognitionTimeoutMs(normalizeRecognitionTimeout(Number(event.target.value)))}>
          {RECOGNITION_TIMEOUTS_MS.map(timeout => <option key={timeout} value={timeout}>{timeout / 1000} sec</option>)}
        </select>
      </label>}
      {!embedded && <label className="flex items-center justify-between gap-2 px-3 py-2 text-xs">Silence before sending
        <select className="chip r-md min-h-9 px-2" value={silenceTimeoutMs} onChange={event => setSilenceTimeoutMs(normalizeSilenceTimeout(Number(event.target.value)))}>
          {SILENCE_TIMEOUTS_MS.map(timeout => <option key={timeout} value={timeout}>{timeout / 1000} sec</option>)}
        </select>
      </label>}
      {wakeAvailable && <details className="px-3 py-2 text-xs">
        <summary>{wakePhraseLabel} · {wakeState === "starting" ? "Starting" : wakeState === "preparing" ? "Preparing" : wakeState === "reconnecting" ? "Reconnecting" : wakeState === "listening" ? "Listening" : wakeEnabled ? "Enabled" : "Off"}</summary>
        {wakeState === "reconnecting" && <p role="status" className="my-2 text-ink2">Background listening hit a microphone error. Nova is retrying automatically.</p>}
        <p className="my-2 text-ink2">Choose Karma as your Android digital assistant once. Say the selected wake phrase while your phone is unlocked, then wait for the prompt. The Vosk fallback may download its offline model on first use.</p>
        {wakePhrase && <div className="grid gap-2 my-2">
          <label className="flex items-center justify-between gap-2">Wake phrase
            <select className="chip r-md min-h-9 px-2" value={wakePhrase} disabled={wakeEnabled || wakeProfileSaving || voiceState !== "idle" || wakeState.startsWith("calibrat")} onChange={event => void changeWakeProfile(event.target.value as WakePhrase, wakeSensitivity)}>
              <option value="kivo">Hey Kivo</option>
              <option value="zuno">Hey Zuno</option>
              <option value="nova">Hey Nova</option>
              <option value="taviko">Hey Taviko</option>
              <option value="mavelo">Hey Mavelo</option>
              <option value="taviro">Hey Taviro</option>
              <option value="paviko">Hey Paviko</option>
              <option value="zavelo">Hey Zavelo</option>
              <option value="kavuno">Hey Kavuno</option>
              <option value="raviko">Hey Raviko</option>
              <option value="temaro">Hey Temaro</option>
              <option value="naviko">Hey Naviko</option>
              <option value="maviko">Hey Maviko</option>
              <option value="tavuno">Hey Tavuno</option>
              <option value="kevano">Hey Kevano</option>
            </select>
          </label>
          <label className="flex items-center justify-between gap-2">Sherpa sensitivity
            <select className="chip r-md min-h-9 px-2" value={wakePhrase === "nova" ? "high" : wakeSensitivity} disabled={wakePhrase === "nova" || !sherpaAvailable || wakeEnabled || wakeProfileSaving || voiceState !== "idle" || wakeState.startsWith("calibrat")} onChange={event => void changeWakeProfile(wakePhrase, event.target.value as WakeSensitivity)}>
              <option value="balanced">Balanced</option><option value="conservative">Fewer false triggers</option><option value="high">More sensitive</option>
            </select>
          </label>
          <p className="text-ink2">{wakePhrase === "nova" ? "Hey Nova, Sorry and Stop use the same highest packaged Sherpa sensitivity. Other phrases keep their normal profiles." : "Turn off hands-free listening before changing these device settings. Higher sensitivity may cause accidental wakes. Vosk uses only the phrase setting."}</p>
        </div>}
        {androidWake.supported() && <VoicePermissionPanel disabled={wakeState.startsWith("calibrat") || voiceState !== "idle" || wakeProfileSaving} />}
        {wakePhrase && sherpaAvailable && <WakeCalibrationPanel key={userId} phrase={wakePhrase} status={wakeState}
          disabled={wakeEnabled || wakeProfileSaving || voiceState !== "idle" || wakeState.startsWith("calibrat")}
          onApply={changeWakeProfile} />}
        <button type="button" className="chip r-md min-h-11 px-3" disabled={wakeProfileSaving || wakeState.startsWith("calibrat")} onClick={() => void toggleWake()}>
          {wakeEnabled ? "Turn off hands-free assistant" : "Enable hands-free assistant"}
        </button>
        {wakeEnabled && ["model_error", "unavailable"].includes(wakeState) && <button type="button" className="chip r-md min-h-11 px-3" onClick={() => void retryWake()}>Retry background listening</button>}
        {(wakeError || ["model_error", "unavailable", "notifications_off"].includes(wakeState) || wakeFailureReason === "service_stopped_unexpectedly") && <p role="alert" className="mt-2 text-rosy">
          {wakeFailureMessage(wakeState, wakeFailureReason, wakeError) ?? "Could not access background listening on this device."}
        </p>}
      </details>}
      <label className="flex items-center gap-2 px-3 py-2 text-xs">
        <input type="checkbox" checked={onlineAI} onChange={event => void setOnlineAIEnabled(event.target.checked)} /> Use online AI for other requests
      </label>
      {onlineAIError && <p role="alert" className="px-3 text-xs text-rosy">{onlineAIError}</p>}
      {notificationControl}
      <OpenRouterSettings key={userId} userId={userId} onChange={receiveConnectionState} active={visible} />
      {!embedded && onlineAI && <details className="px-3 py-2 text-xs"><summary>Available hours today</summary>
        <label>From <input type="time" value={availableFrom} onChange={e => setAvailableFrom(e.target.value)} /></label>
        <label> until <input type="time" value={availableUntil} onChange={e => setAvailableUntil(e.target.value)} /></label>
      </details>}
      </div>, settingsContainer) : <div className="contents">
        <label className="flex items-center gap-2 px-3 py-2 text-xs"><input type="checkbox" checked={followUp} disabled={voicePreferenceChanging || (embedded && supportsAssistantNotification() && !notificationReady)} onChange={event => void setFollowUpEnabled(event.target.checked)} /> Listen for follow-ups after voice replies</label>
        <label className="flex items-center justify-between gap-2 px-3 py-2 text-xs">Follow-up listening timeout
          <select className="chip r-md min-h-9 px-2" value={followUpTimeout} onChange={event => setFollowUpTimeout(normalizeFollowUpTimeout(Number(event.target.value)))}>
            {FOLLOW_UP_TIMEOUTS.map(timeout => <option key={timeout} value={timeout}>{timeout / 60_000} min</option>)}
          </select>
        </label>
        <label className="flex items-center justify-between gap-2 px-3 py-2 text-xs">Stop listening after
          <select className="chip r-md min-h-9 px-2" value={recognitionTimeoutMs} onChange={event => setRecognitionTimeoutMs(normalizeRecognitionTimeout(Number(event.target.value)))}>
            {RECOGNITION_TIMEOUTS_MS.map(timeout => <option key={timeout} value={timeout}>{timeout / 1000} sec</option>)}
          </select>
        </label>
        <label className="flex items-center justify-between gap-2 px-3 py-2 text-xs">Silence before sending
          <select className="chip r-md min-h-9 px-2" value={silenceTimeoutMs} onChange={event => setSilenceTimeoutMs(normalizeSilenceTimeout(Number(event.target.value)))}>
            {SILENCE_TIMEOUTS_MS.map(timeout => <option key={timeout} value={timeout}>{timeout / 1000} sec</option>)}
          </select>
        </label>
        <label className="flex items-center gap-2 px-3 py-2 text-xs"><input type="checkbox" checked={sessionSyncEnabled} disabled={!sessionSyncLoaded} onChange={event => void changeSessionSync(event.target.checked)} /> Sync saved chats across devices</label>
        <p className="px-3 pb-2 text-[11px] text-ink3">When enabled, chat text is stored with your Karma account. Turning sync off deletes those server copies.</p>
        <label className="flex items-center gap-2 px-3 py-2 text-xs"><input type="checkbox" checked={onlineAI} onChange={event => void setOnlineAIEnabled(event.target.checked)} /> Use online AI for other requests</label>
        {onlineAIError && <p role="alert" className="px-3 text-xs text-rosy">{onlineAIError}</p>}
        {notificationControl}
      <OpenRouterSettings key={userId} userId={userId} onChange={receiveConnectionState} />
        {!embedded && diagnosticsPanel}
      </div>)}
      {!compact && !viewingBackground && <SarvamLanguageTools key={`${userId}:${sessionId}`} userId={userId} active={visible && (embedded || open)} enabled={onlineAI} voiceIdle={voiceState === "idle"} draft={input} latestReply={cleanSpokenText([...messages].reverse().find(message => message.role === "assistant")?.text ?? "", Infinity)} onDraft={value => setInput(value.slice(0, ASSISTANT_MESSAGE_MAX_LENGTH))} cancelRef={cancelCloudLanguageRef} />}
      <div className="field-chat-draft-tools">
        <span role="status">{chatNotice}</span>
        {sarvamFallback && <button type="button" className="chip r-md px-2 py-1 text-xs" onClick={() => { const fallback = sarvamFallback; setSarvamFallback(null); setChatNotice("Using native recognition for this turn."); if (fallback === "mic") { stopVoiceTurn(); beginFollowUpSession(); beginListening("listen", true); } else { const latest = [...messages].reverse().find(message => message.role === "assistant")?.text; if (latest) void speakText(cleanSpokenText(latest, 600)); } }}>Use native once</button>}
        {chatConflictIds.length > 0 && <button type="button" className="chip r-md px-2 py-1" disabled={voiceState === "thinking" || !!approving} onClick={preserveConflictingChats}>Keep separate local transcript{chatConflictIds.length > 1 ? "s" : ""}</button>}
        <button type="button" title="Copy draft" aria-label="Copy draft" disabled={!input} onClick={() => void copyText(input)}><Copy size={15} /></button>
        <button type="button" title="Paste into draft" aria-label="Paste into draft" onClick={() => void pasteDraft()}><ClipboardPaste size={16} /></button>
      </div>
      <input ref={documentInput} type="file" className="hidden" accept="image/jpeg,image/png,image/webp,application/pdf,.jpg,.jpeg,.png,.webp,.pdf"
        onChange={event => void selectTimetableDocument(event.currentTarget.files?.[0])} />
      {timetableDocument && <div className="flex items-center gap-2 px-3 py-1 text-xs text-ink2" role="status">
        <Paperclip size={14} /><span className="min-w-0 flex-1 truncate">{timetableDocument.name} · {timetableDocument.extraction === "on-device-ocr" ? "read on device" : "text extracted locally"}</span>
        <button type="button" aria-label="Remove timetable attachment" title="Remove attachment" onClick={() => setTimetableDocument(null)}><X size={14} /></button>
      </div>}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (voiceState === "speaking") stopVoiceTurn();
          void sendMessage(input);
        }}
        className="mobile-chat-composer flex items-center gap-1.5 border-t p-2"
      >
        <button
          type="button"
          onClick={() => documentInput.current?.click()}
          disabled={voiceState === "thinking" || extractingDocument}
          className="rounded-lg p-2"
          aria-label="Attach timetable image or PDF"
          title="Attach timetable image or PDF"
        >
          <Paperclip className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={() => providerPreferences.aiChatProvider === "sarvam" ? void toggleSarvamListening() : toggleMic()}
          disabled={voiceState === "thinking"}
          className="rounded-lg p-2"
          data-listening={voiceState === "listening"}
          aria-label={saarasRecording ? "Send recording" : voiceState === "listening" ? "Stop listening" : "Speak"}
          title={saarasRecording ? "Send recording" : voiceState === "listening" ? "Stop listening" : "Speak"}
        >
          {voiceState === "listening" ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
        </button>
        <textarea
          ref={composer}
          rows={3}
          value={input}
          maxLength={ASSISTANT_MESSAGE_MAX_LENGTH}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              e.currentTarget.form?.requestSubmit();
            }
          }}
          aria-label="Assistant command" placeholder="Ask or command..."
          className="min-w-0 flex-1"
        />
        {voiceState === "thinking" && <button type="button" title="Cancel request" aria-label="Cancel request"
          onClick={() => void cancelOnlineRequest()}><X size={16} /></button>}
        <button
          type="submit"
          disabled={voiceState === "thinking" || voiceState === "listening" || extractingDocument}
          className="rounded-lg p-2"
          title="Send"
        >
          <Send className="h-4 w-4" />
        </button>
      </form>
    </div>
  );
}
