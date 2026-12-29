import { ACTION_PLAN_PROTOCOL, isBackgroundActionRequest } from "./backgroundActionPlan";
import { isBackgroundCompletionRequest } from "./backgroundCompletionPlan";
import { BACKGROUND_ANSWER_KEY, makeBackgroundAnswer } from "./backgroundAnswerRecovery";
import { validBackgroundTextHistory } from "./backgroundTextHistory";
import { activeDeviceLostResponse } from "@/lib/activeDeviceRequest";
import { type NextRequest, NextResponse } from "next/server";
import { requireUser } from "@/lib/api";
import { runAssistantTurn, runBackgroundTextTurn, type ConversationTurn } from "@/lib/assistant/provider";
import type { SceneContext } from "@/lib/assistant/tools";
import { checkRateLimit } from "@/lib/rate-limit";
import { prisma } from "@/lib/db";
import { openRouterCredentials } from "@/lib/assistant/openRouterConnection";
import { ASSISTANT_REQUEST_MAX_BYTES, validateAssistantRequest } from "@/lib/assistant/requestValidation";
import { memoryForOnlineContext } from "@/lib/assistant/memoryPolicy";
import { unsupportedSensitiveRequestReply } from "@/lib/assistant/securityPolicy";
import { onlineMemoryContextDomains } from "@/lib/assistant/contextPolicy";
import { beginAssistantWorkflow, classifyAssistantWorkflowOutcome, transitionAssistantWorkflow } from "@/lib/assistant/workflow";
import { assistantAdmissionIssue, AssistantAdmissionExpired, ASSISTANT_SERVER_BUDGET_MS } from "@/lib/assistant/requestDeadline";
import { validateWeeklyAvailabilityProfile } from "@/lib/assistant/weeklyAvailability";
import { assistantV2Enabled } from "./sarvamConfig";
import { clarificationTokenHash, makePendingV2Clarification, parseCategoricalClarificationChoice, type BoundV2Clarification } from "./v2Clarification";
import { admitV2ConversationTurn, persistV2ConversationClarification } from "./v2ClarificationStore";
import { parseScopeConfirmationChoice } from "./v2ScopeConfirmation";

/** Dedicated route wrappers select the mode; body and headers cannot enable tools. */
export async function handleAssistantChat(req: NextRequest, mode: "interactive" | "background-text") {
  const textOnly = mode === "background-text";
  const started = Date.now();
  const serverDeadline = started + ASSISTANT_SERVER_BUDGET_MS;
  const timing: Record<string, number> = {};
  const mark = (stage: string) => { timing[stage] = Date.now() - started; };
  const auth = await requireUser().catch(() => null);
  if (!auth) return NextResponse.json({ error: "Karma could not check your session. Try again.", issue: "session-unavailable" }, { status: 503 });
  if (auth.error) return auth.error;
  if (req.headers.get("X-Karma-Account") !== auth.user.id) {
    return NextResponse.json({ error: "Session account changed. Sign in again to continue." }, { status: 403 });
  }

  mark("authenticatedMs");
  const rl = checkRateLimit(`assistant:${auth.user.id}`, 30, 60_000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Rate limit exceeded. Please wait before sending more assistant requests." },
      { status: 429 }
    );
  }

  const contentLength = Number(req.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > ASSISTANT_REQUEST_MAX_BYTES) {
    return NextResponse.json({ error: "Assistant request is too large." }, { status: 413 });
  }
  const rawBody = await req.text().catch(() => "");
  const parsed = validateAssistantRequest(rawBody);
  if (!parsed.valid) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const scopeReplyText = parsed.value.message.trim();
  const scopeProtocolReply = ["CONFIRM SCOPE", "CANCEL SCOPE"].includes(scopeReplyText.toUpperCase());
  if (scopeProtocolReply && !parsed.value.clarificationId) {
    return NextResponse.json({error:"There is no current scope confirmation to use. Please restate the complete request. Nothing was changed.",issue:"scope-confirmation-choice-required"},{status:400});
  }
  if (textOnly && (parsed.value.requireV2 || parsed.value.conversationId || parsed.value.clarificationId)) {
    return NextResponse.json({ error: "V2 planner requirements and clarification continuation are available only in interactive chat." }, { status: 400 });
  }
  const completionPlan = parsed.value.backgroundPurpose === "completion-plan-v1";
  const actionPlan = parsed.value.backgroundPurpose === ACTION_PLAN_PROTOCOL;
  const backgroundMode = actionPlan ? ACTION_PLAN_PROTOCOL : completionPlan ? "completion-plan-v1" : "background-text-v1";
  const recoverAnswer = parsed.value.recoverAnswer === true;
  if (recoverAnswer && (!textOnly || actionPlan || completionPlan)) {
    return NextResponse.json({ error: "Answer recovery is available only for background text, not action proposals." }, { status: 400 });
  }
  if (actionPlan && (!textOnly || parsed.value.history.length !== 0 || !isBackgroundActionRequest(parsed.value.message))) {
    return NextResponse.json({ error: "Action interpretation requires the dedicated background endpoint, a bounded supported request and no history." }, { status: 400 });
  }
  if (completionPlan && (!textOnly || parsed.value.history.length !== 0 || !isBackgroundCompletionRequest(parsed.value.message))) {
    return NextResponse.json({ error: "Completion interpretation requires the dedicated background endpoint and no history." }, { status: 400 });
  }
  if (textOnly && (parsed.value.message.length > 4000 || !validBackgroundTextHistory(parsed.value.history) || parsed.value.attachment || parsed.value.scene !== undefined || parsed.value.startBefore === undefined)) {
    return NextResponse.json({ error: "Background text requires a bounded question, request deadline, and at most one preceding explicit online text exchange; no app context or attachment.", issue: "invalid-background-text" }, { status: 400 });
  }
  const deadlineResponse = () => {
    const issue = assistantAdmissionIssue(parsed.value.startBefore);
    if (issue === "clock-skew") return NextResponse.json({ error: "Check automatic date and time on your device before sending a new request.", issue }, { status: 400 });
    return NextResponse.json({ error: "This attempt expired before a new AI execution began. If you sent this request earlier, check its saved action status.", issue: "request-expired" }, { status: 408 });
  };
  if (assistantAdmissionIssue(parsed.value.startBefore) || req.signal.aborted) return deadlineResponse();
  const sensitiveAction = unsupportedSensitiveRequestReply({ message: parsed.value.message,
    history: parsed.value.history.map(turn => turn.content), attachmentText: parsed.value.attachment?.text });
  if (sensitiveAction) return NextResponse.json({ error: sensitiveAction, issue: "sensitive-action-blocked" }, { status: 400 });
  let memoryEnabled = false;
  let savedAvailabilityProfile: ReturnType<typeof validateWeeklyAvailabilityProfile> = null;
  let selectedChatProvider: "openrouter" | "sarvam" = "openrouter";
  try {
    const preferences = await prisma.assistantSettings.findUnique({ where: { userId: auth.user.id }, select: { onlineEnabled: true, memoryEnabled: true, availabilityProfile: true, aiChatProvider: true } });
    selectedChatProvider = preferences?.aiChatProvider === "sarvam" ? "sarvam" : "openrouter";
    memoryEnabled = !textOnly && preferences?.memoryEnabled === true;
    if (!preferences?.onlineEnabled) {
      return NextResponse.json({ error: "Online AI is off. Turn it on in Assistant settings before sending this request.", issue: "online-disabled" }, { status: 403 });
    }
    if (!textOnly && preferences.availabilityProfile != null) {
      const availabilityProfile = validateWeeklyAvailabilityProfile(preferences.availabilityProfile);
      if (!availabilityProfile) return NextResponse.json({ error: "Your saved weekly availability is invalid. Fix it in Assistant settings before planning.", issue: "availability-invalid" }, { status: 409 });
      savedAvailabilityProfile = availabilityProfile;
    }
  } catch {
    return NextResponse.json({ error: "Could not verify your online AI setting. No request was sent.", issue: "settings-unavailable" }, { status: 503 });
  }

  const inputScene = parsed.value.scene as SceneContext | undefined;
  // A rollout flag authorizes V2 server-side, but pre-V2 clients cannot
  // attest task freshness or carry an interactive continuation. Preserve
  // their established path. Current clients with unknown cached mode
  // still signal compatibility through the conversation or clean scene.
  const v2ClientCompatible = !textOnly && Boolean(parsed.value.requireV2 ||
    parsed.value.conversationId || inputScene?.taskStateChecked === true);
  const v2PlannerEnabled = v2ClientCompatible && assistantV2Enabled(selectedChatProvider, auth.user.id);
  if (parsed.value.requireV2 && !v2PlannerEnabled) {
    return NextResponse.json({ error: "The online planner changed before this request could be sent. Refresh Assistant settings and try again.", issue: "planner-mode-changed" }, { status: 409 });
  }
  if (parsed.value.clarificationId && (!v2PlannerEnabled || parsed.value.attachment)) {
    return NextResponse.json({ error: "This clarification cannot be continued in the current chat mode. Please restate the complete request.", issue: "clarification-unavailable" }, { status: 409 });
  }
  let savedPreferences: Array<{ id: string; content: string; scope: string }> = [];
  try {
    // V2 lets the planner interpret relevance from the consented preference
    // subset; legacy domain regexes must not route memory into its context.
    const domains = onlineMemoryContextDomains(parsed.value.history, parsed.value.message, v2PlannerEnabled);
    if (memoryEnabled) {
      const memories = await prisma.assistantMemory.findMany({
        where: { userId: auth.user.id, kind: "preference", OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
        select: { id: true, content: true, scope: true }, orderBy: { updatedAt: "desc" }, take: 30,
      });
      savedPreferences = memoryForOnlineContext(memories, domains, true);
    }
  } catch {
    return NextResponse.json({ error: "Could not verify saved preference settings. No assistant request was sent.", issue: "memory-unavailable" }, { status: 503 });
  }

  mark("settingsAndMemoryMs");
  const start = Date.parse(inputScene?.availability?.start ?? "");
  const end = Date.parse(inputScene?.availability?.end ?? "");
  let timeZone = savedAvailabilityProfile?.timeZone ?? (typeof inputScene?.timeZone === "string" ? inputScene.timeZone.slice(0, 100) : "UTC");
  try { new Intl.DateTimeFormat("en", { timeZone }).format(); } catch { timeZone = "UTC"; }
  const availabilityWindows = Array.isArray(inputScene?.availabilityWindows)
    ? inputScene.availabilityWindows.slice(0, 14).flatMap(window => {
      if (!window || typeof window.start !== "string" || typeof window.end !== "string") return [];
      const windowStart = Date.parse(window.start);
      const windowEnd = Date.parse(window.end);
      if (!Number.isFinite(windowStart) || !Number.isFinite(windowEnd) || windowEnd <= windowStart || windowEnd - windowStart > 86_400_000) return [];
      return [{ start: new Date(windowStart).toISOString(), end: new Date(windowEnd).toISOString() }];
    }).sort((a, b) => Date.parse(a.start) - Date.parse(b.start))
    : [];
  for (let index = 1; index < availabilityWindows.length; index++) {
    if (Date.parse(availabilityWindows[index].start) < Date.parse(availabilityWindows[index - 1].end)) {
      availabilityWindows.splice(index, 1);
      index--;
    }
  }
  const scene: SceneContext = textOnly ? { screen: recoverAnswer ? "background-text-recovery-v1" : backgroundMode, timeZone: "UTC" } : {
    screen: typeof inputScene?.screen === "string" ? inputScene.screen.slice(0, 40) : "overview",
    selectedTaskId: typeof inputScene?.selectedTaskId === "string" ? inputScene.selectedTaskId.slice(0, 100) : null,
    activeDate: typeof inputScene?.activeDate === "string" ? inputScene.activeDate.slice(0, 40) : null,
    pendingSyncCount: Number.isSafeInteger(inputScene?.pendingSyncCount) ? inputScene?.pendingSyncCount : undefined,
    ...(inputScene?.taskStateChecked === true ? { taskStateChecked: true } : {}),
    timeZone,
    availability: availabilityWindows[0] ?? (start < end && end - start <= 86_400_000
      ? { start: new Date(start).toISOString(), end: new Date(end).toISOString() } : undefined),
    availabilityWindows: availabilityWindows.length ? availabilityWindows : undefined,
    availabilityProfile: savedAvailabilityProfile ?? undefined,
  };
  let pendingProposals: Array<{ workflowId: string; requestId: string; status: string; updatedAt: string; planDigest: string; capabilityIds: string[] }> = [];
  if (v2PlannerEnabled) {
    try {
      const workflows = await prisma.assistantWorkflow.findMany({ where: { userId: auth.user.id,
        status: { in: ["AWAITING_APPROVAL", "WAITING_DEVICE", "AUTHORIZED", "OUTCOME_UNKNOWN"] },
        updatedAt: { gte: new Date(Date.now() - 24 * 60 * 60_000) } },
        select: { id: true, requestId: true, status: true, updatedAt: true, steps: { select: { capabilityId: true } } },
        orderBy: { updatedAt: "desc" }, take: 5 });
      if (workflows.length) {
        const planEvents = await prisma.assistantWorkflowEvent.findMany({ where: { workflowId: { in: workflows.map(item => item.id) },
          code: "workflow_plan_validated" }, select: { workflowId: true, detailsJson: true }, orderBy: { createdAt: "desc" } });
        const latestPlan = new Map<string, string>();
        for (const event of planEvents) {
          const details = event.detailsJson;
          const digest = details && typeof details === "object" && !Array.isArray(details)
            ? (details as Record<string, unknown>).fingerprint : null;
          if (!latestPlan.has(event.workflowId) && typeof digest === "string" && /^[a-f0-9]{64}$/.test(digest)) latestPlan.set(event.workflowId, digest);
        }
        pendingProposals = workflows.flatMap(item => {
          const planDigest = latestPlan.get(item.id);
          return planDigest ? [{ workflowId: item.id, requestId: item.requestId, status: item.status,
            updatedAt: item.updatedAt.toISOString(), planDigest, capabilityIds: item.steps.map(step => step.capabilityId) }] : [];
        });
      }
    } catch {
      return NextResponse.json({ error: "Could not verify pending assistant clarification context. No request was sent.", issue: "pending-context-unavailable" }, { status: 503 });
    }
  }
  let personal: ReturnType<typeof openRouterCredentials> | undefined;
  try {
    const connection = await prisma.assistantConnection.findUnique({ where: { userId: auth.user.id } });
    if (connection) personal = openRouterCredentials(auth.user.id, connection);
  } catch (error) {
    // Deployments still applying the additive migration can serve the existing shared provider.
    if (!(error && typeof error === "object" && "code" in error && error.code === "P2021")) {
      return NextResponse.json({ error: "Could not load your OpenRouter connection. Reconnect it in Assistant settings." }, { status: 503 });
    }
  }
  mark("connectionMs");
  if (assistantAdmissionIssue(parsed.value.startBefore) || req.signal.aborted || Date.now() >= serverDeadline) return deadlineResponse();
  let workflowId: string | undefined;
  try {
    const begun = await beginAssistantWorkflow({ userId: auth.user.id, requestId: parsed.value.requestId,
      message: parsed.value.attachment ? `${parsed.value.message}\n${parsed.value.attachment.text}` : parsed.value.message,
      history: parsed.value.history, scene: parsed.value.conversationId ? { ...scene, conversationId: parsed.value.conversationId,
        ...(parsed.value.clarificationId ? { clarificationHash: clarificationTokenHash(parsed.value.clarificationId) } : {}) } : scene,
      startBefore: Math.min(parsed.value.startBefore ?? serverDeadline, serverDeadline) });
    if (!begun.created) {
      if (!begun.conflict && begun.workflow.status === "CANCELLED") return NextResponse.json({ error: "This request was cancelled before it could execute.", issue: "request-cancelled", workflowId: begun.workflow.id, status: "CANCELLED" }, { status: 409 });
      return NextResponse.json({ error: begun.conflict ? "This request ID was already used for different assistant input." :
        "This assistant request already exists. Check its saved workflow status before retrying.",
        issue: begun.conflict ? "request-id-reused" : "workflow-exists", workflowId: begun.workflow.id, status: begun.workflow.status }, { status: 409 });
    }
    workflowId = begun.workflow.id;
    if (assistantAdmissionIssue(parsed.value.startBefore) || req.signal.aborted || Date.now() >= serverDeadline) {
      await transitionAssistantWorkflow(auth.user.id, workflowId, "FAILED", "admission_expired", { issue: "request-expired" });
      return deadlineResponse();
    }
    const startedProvider = await transitionAssistantWorkflow(auth.user.id, workflowId, "EXECUTING", "provider_turn_started");
    if (!startedProvider) return NextResponse.json({ error: "The saved workflow no longer permits execution. Check its status.", issue: "workflow-exists", workflowId }, { status: 409 });
    if (assistantAdmissionIssue(parsed.value.startBefore) || req.signal.aborted || Date.now() >= serverDeadline) {
      await transitionAssistantWorkflow(auth.user.id, workflowId, "FAILED", "admission_expired", { issue: "request-expired" });
      return deadlineResponse();
    }
    let boundClarification: BoundV2Clarification | undefined;
    if (v2PlannerEnabled && parsed.value.conversationId) {
      const admitted=await admitV2ConversationTurn({
        accountId:auth.user.id,sessionId:parsed.value.conversationId,workflowId,
        currentRequestId:parsed.value.requestId,clarificationId:parsed.value.clarificationId,now:new Date(),
      });
      if (!admitted.admitted || parsed.value.clarificationId && (!admitted.boundClarification ||
          Date.parse(admitted.boundClarification.expiresAt)<=Date.now())) {
        await transitionAssistantWorkflow(auth.user.id,workflowId,"FAILED","clarification_unavailable",{issue:"clarification-unavailable"});
        return NextResponse.json({error:"This clarification expired, was already used, or belongs to another chat. Please restate the complete request.",issue:"clarification-unavailable",workflowId}, {status:409});
      }
      const claimed=admitted.boundClarification;
      if (claimed) {
        // Security policy must also inspect the server-authored bound context,
        // without treating it as history-based authorization.
        const sensitiveContinuation=unsupportedSensitiveRequestReply({message:parsed.value.message,
          history:[claimed.priorRequest,claimed.question]});
        if (sensitiveContinuation) {
          await transitionAssistantWorkflow(auth.user.id,workflowId,"FAILED","clarification_sensitive_action_blocked",{issue:"sensitive-action-blocked"});
          return NextResponse.json({error:sensitiveContinuation,issue:"sensitive-action-blocked",workflowId},{status:400});
        }
        if (claimed.categorical && parseCategoricalClarificationChoice(claimed.categorical,parsed.value.message) === null) {
          await transitionAssistantWorkflow(auth.user.id,workflowId,"FAILED","categorical_clarification_unresolved",{issue:"categorical-clarification-choice-required"});
          return NextResponse.json({error:"That answer did not specify exactly one listed option. No action was started. Please restate the complete request.",issue:"categorical-clarification-choice-required",workflowId},{status:400});
        }
        if (claimed.scopeConfirmation && scopeReplyText === "CANCEL SCOPE") {
          // The authenticated one-use handle was consumed/redacted by the
          // generation transaction above. Cancel is never an AI turn.
          const cancelled = await transitionAssistantWorkflow(auth.user.id,workflowId,"COMPLETED","scope_confirmation_cancelled");
          if (!cancelled) return NextResponse.json({error:"The saved workflow changed. Check its status before retrying.",issue:"workflow-exists",workflowId},{status:409});
          return NextResponse.json({success:true,reply:"Scope confirmation cancelled. Nothing was changed.",toolResults:[],workflowId,
            workflowStatus:"COMPLETED",assistantDiagnostics:{provider:selectedChatProvider,planner:"v2"}},
            {headers:{"Cache-Control":"private, no-store"}});
        }
        if (claimed.scopeConfirmation && !parseScopeConfirmationChoice(claimed.scopeConfirmation,parsed.value.message)) {
          await transitionAssistantWorkflow(auth.user.id,workflowId,"FAILED","scope_confirmation_unresolved",{issue:"scope-confirmation-choice-required"});
          return NextResponse.json({error:"Scope confirmation requires the exact reply CONFIRM SCOPE. No action was started. Please restate the complete request.",issue:"scope-confirmation-choice-required",workflowId},{status:400});
        }
        boundClarification=claimed;
      }
      if (assistantAdmissionIssue(parsed.value.startBefore) || req.signal.aborted || Date.now() >= serverDeadline) {
        await transitionAssistantWorkflow(auth.user.id,workflowId,"FAILED","admission_expired",{issue:"request-expired"});
        return deadlineResponse();
      }
    }
    if (scopeProtocolReply && !boundClarification?.scopeConfirmation) {
      await transitionAssistantWorkflow(auth.user.id,workflowId,"FAILED","scope_confirmation_unavailable",{issue:"scope-confirmation-choice-required"});
      return NextResponse.json({error:"There is no current scope confirmation to use. Please restate the complete request. Nothing was changed.",issue:"scope-confirmation-choice-required",workflowId},{status:400});
    }
    mark("providerStartedMs");
    const serverTimeout = AbortSignal.timeout(Math.max(1, serverDeadline - Date.now()));
    const response = textOnly ? await runBackgroundTextTurn(parsed.value.message, personal, AbortSignal.any([req.signal, serverTimeout]), parsed.value.history, actionPlan ? ACTION_PLAN_PROTOCOL : completionPlan, selectedChatProvider) : await runAssistantTurn(
      auth.user.id, parsed.value.message, scene, parsed.value.history as ConversationTurn[], personal, AbortSignal.any([req.signal, serverTimeout]),
      parsed.value.requestId, savedPreferences, workflowId,
      parsed.value.attachment,
      selectedChatProvider,
      { semanticDiscovery: true, v2ClientCompatible, pendingIntents: [], pendingProposals,
        ...(boundClarification && { boundClarification }),
        ...(parsed.value.sourceLanguageCode && { sourceLanguageCode: parsed.value.sourceLanguageCode }) },
    );
    mark("providerFinishedMs");
    if (serverTimeout.aborted && !req.signal.aborted && response.issue === "cancelled") {
      response.issue = "provider-timeout";
      response.reply = "The online assistant reached its execution deadline. Check saved action status before retrying.";
    }
    const outcome = classifyAssistantWorkflowOutcome(response);
    const { pendingIntent, ...publicResponse } = response;
    let clarification: { clarificationId:string; clarificationExpiresAt:string; clarificationKind?:"scope-confirmation" } | undefined;
    if (pendingIntent && v2PlannerEnabled && workflowId && parsed.value.conversationId &&
        !parsed.value.attachment && (!boundClarification || (!!pendingIntent.scopeConfirmation && !boundClarification.scopeConfirmation)) &&
        outcome.state === "COMPLETED" &&
        !response.toolResults.length && response.reply===pendingIntent.question && !req.signal.aborted && !serverTimeout.aborted) {
      try {
        const prepared=makePendingV2Clarification({accountId:auth.user.id,sessionId:parsed.value.conversationId,
          priorTurnId:parsed.value.requestId,priorRequest:parsed.value.message,pending:pendingIntent,now:new Date()});
        if (!prepared) throw new Error("invalid clarification");
        const saved=await persistV2ConversationClarification({accountId:auth.user.id,sessionId:parsed.value.conversationId,
          workflowId,details:JSON.parse(JSON.stringify(prepared.details))});
        if (!saved) {
          await transitionAssistantWorkflow(auth.user.id,workflowId,"FAILED","clarification_superseded",{issue:"clarification-unavailable"});
          return NextResponse.json({error:"A newer turn replaced this clarification. Please restate the complete request if needed.",issue:"clarification-unavailable",workflowId},{status:409});
        }
        clarification={clarificationId:prepared.clarificationId,clarificationExpiresAt:prepared.clarificationExpiresAt,
          ...(prepared.details.scopeConfirmation && {clarificationKind:"scope-confirmation" as const})};
      } catch {
        await transitionAssistantWorkflow(auth.user.id,workflowId,"FAILED","pending_intent_persistence_failed",{issue:"pending-context-unavailable"});
        return NextResponse.json({error:"Karma could not save this clarification safely. Please ask again.",issue:"pending-context-unavailable"},{status:503});
      }
    } else if (pendingIntent && v2PlannerEnabled) {
      // Old clients, an attached document, or an unresolved continuation
      // cannot issue another generic clarification. A scope confirmation
      // may be issued once after a different bound clarification; never loop.
      const hindi = parsed.value.sourceLanguageCode === "hi-IN" || /[\u0900-\u097f]/u.test(parsed.value.message);
      if (pendingIntent.scopeConfirmation) publicResponse.reply = hindi
        ? "इस अनुरोध की पुष्टि सुरक्षित रूप से सहेजी नहीं जा सकती। कृपया पूरा अनुरोध फिर भेजें। अभी कोई बदलाव नहीं हुआ।"
        : "This scope confirmation cannot be saved safely. Please restate the complete request. Nothing was changed.";
      else publicResponse.reply += hindi ? " कृपया अगला संदेश पूरा अनुरोध दोबारा लिखकर भेजें।"
        : " Please include your complete corrected request in the next message.";
    }
    const recovery = recoverAnswer && outcome.state === "COMPLETED" ? makeBackgroundAnswer(parsed.value.requestId, response, Date.now()) : null;
    const recorded = await transitionAssistantWorkflow(auth.user.id, workflowId, outcome.state, "provider_turn_finished",
      recovery ? { ...outcome.summary, [BACKGROUND_ANSWER_KEY]: recovery } : outcome.summary);
    const workflow = await prisma.assistantWorkflow.findFirst({ where: { id: workflowId, userId: auth.user.id }, select: { status: true } });
    if (!recorded && workflow?.status !== outcome.state) return NextResponse.json({ error: "The saved workflow changed while the provider was responding. Check action status.", issue: "workflow-exists", workflowId, status: workflow?.status }, { status: 409 });
    const toolResults = publicResponse.toolResults.filter(result => result.tool !== "get_scene");
    mark("completedMs");
    // Fixed route metadata records the selected provider and actual planner
    // branch, not the provider's raw model response or request data.
    const assistantDiagnostics = { provider: selectedChatProvider,
      planner: textOnly ? "background" : v2PlannerEnabled ? "v2" : "legacy" };
    console.info(JSON.stringify({ event: "assistant.turn.timing", requestId: parsed.value.requestId,
      historyMessages: parsed.value.history.length, ...assistantDiagnostics, ...timing, status: workflow?.status ?? outcome.state, issue: outcome.summary.issue }));
    return NextResponse.json({ success: true, ...(textOnly && { mode: backgroundMode, requestId: parsed.value.requestId }), ...publicResponse, ...(clarification && { ...clarification }), assistantDiagnostics, workflowId, workflowStatus: workflow?.status ?? outcome.state, toolResults },
      textOnly || clarification ? { headers: { "Cache-Control": "private, no-store" } } : undefined);
  } catch (error) {
    if (error instanceof AssistantAdmissionExpired) return deadlineResponse();
    const lost = activeDeviceLostResponse(error);
    if (lost) return lost;
    if (workflowId) await transitionAssistantWorkflow(auth.user.id, workflowId, "OUTCOME_UNKNOWN", "provider_turn_exception").catch(() => false);
    console.error("Assistant turn failed", error instanceof Error ? error.name : "Unknown error");
    return NextResponse.json({ error: "Karma could not finish the assistant request. Try again.",
      issue: "server-error" }, { status: 503 });
  }
}
