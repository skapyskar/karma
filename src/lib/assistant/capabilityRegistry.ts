import type { ToolSchema } from "./tools";
import type { AssistantContextDomain } from "./contextPolicy";
import { isValidRoutineAudioInput } from "./routineDeviceAction";

const proactiveRuleDefinitionSchema = { type: "object", required: ["name", "triggerType", "notificationTitle", "notificationBody", "timeZone",
  "triggerTime", "weekdays", "quietHoursStart", "quietHoursEnd", "maxPerDay", "expiresAt"], properties: {
  name: { type: "string", minLength: 3, maxLength: 80 },
  triggerType: { type: "string", enum: ["FOCUS_STARTED", "FOCUS_ENDED", "DAY_START", "DAY_END", "WEEK_REVIEW"] },
  notificationTitle: { type: "string", minLength: 1, maxLength: 80 }, notificationBody: { type: "string", minLength: 1, maxLength: 240 },
  timeZone: { type: "string", minLength: 1, maxLength: 80 }, triggerTime: { type: ["string", "null"] },
  weekdays: { type: "array", maxItems: 7, items: { type: "integer", minimum: 0, maximum: 6 } },
  quietHoursStart: { type: ["string", "null"] }, quietHoursEnd: { type: ["string", "null"] },
  maxPerDay: { type: "integer", minimum: 1, maximum: 5 }, expiresAt: { type: ["string", "null"] },
} } as const;
const weeklyAvailabilityProfileSchema = { type: "object", required: ["version", "timeZone", "weeklyWindows", "dateOverrides"], properties: {
  version: { type: "integer", const: 1 }, timeZone: { type: "string", minLength: 1, maxLength: 80 },
  weeklyWindows: { type: "array", maxItems: 56, items: { type: "object", required: ["days", "start", "end"], properties: {
    days: { type: "array", minItems: 1, maxItems: 7, items: { type: "integer", minimum: 0, maximum: 6 } },
    start: { type: "string", pattern: "^(?:[01]\\d|2[0-3]):[0-5]\\d$" }, end: { type: "string", pattern: "^(?:[01]\\d|2[0-3]):[0-5]\\d$" },
  } } },
  dateOverrides: { type: "array", maxItems: 120, items: { type: "object", required: ["date", "windows"], properties: {
    date: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" }, windows: { type: "array", maxItems: 8, items: { type: "object", required: ["start", "end"], properties: {
      start: { type: "string", pattern: "^(?:[01]\\d|2[0-3]):[0-5]\\d$" }, end: { type: "string", pattern: "^(?:[01]\\d|2[0-3]):[0-5]\\d$" },
    } } },
  } } },
} } as const;

export type CapabilityRisk = "read" | "low" | "significant" | "destructive";
export type CapabilityPolicy = "read" | "direct" | "preview" | "approval";
export interface CapabilityPreconditions {
  authenticatedAccount: true;
  validatedArguments: true;
  explicitCurrentRequest: true;
  requiredContextDomains: AssistantContextDomain[];
  confirmation: "none" | "separate-user-action";
  deviceClaimAndReceipt: boolean;
}

export interface AssistantCapability {
  id: string;
  version: 1;
  target: "server" | "device";
  offline: "unavailable" | "available";
  requiredPermissions: string[];
  /** User-data domains that must be explicitly selected for this capability. */
  contextDomains: AssistantContextDomain[];
  /** Shared execution gates, distinct from availability or model-selected schemas. */
  preconditions: CapabilityPreconditions;
  risk: CapabilityRisk;
  policy: CapabilityPolicy;
  reversible: boolean;
  /** Explicit opt-in only for complete, immediate, fully renderable personal
   * scope confirmation; never inherited by other capability classes. */
  scopeConfirmable?: boolean;
  /** Registry-owned display semantics for every omitted optional input. */
  scopeConfirmationDefaults?: Record<string, string>;
  scopeConfirmationPolicyNote?: string;
  scopeConfirmationDisallowedValues?: Record<string, Array<string | number | boolean | null>>;
  scopeConfirmationFieldFormats?: Record<string, "weekday-set">;
  /** A registered, conditional derived-date preview rule, never a direct effect. */
  scopeConfirmationScheduleDerivation?: "backlog-timed-pair";
  tool: ToolSchema;
  /** Canonical result shape for safe plan references; absent paths cannot be referenced. */
  outputSchema: Record<string, unknown>;
  outputSchemaStatus: "declared" | "opaque";
  recovery: "none" | "idempotent" | "compensate" | "receipt-reconcile" | "device-receipt";
}

export function deriveCapabilityPreconditions(input: Pick<AssistantCapability, "contextDomains" | "policy" | "target">): CapabilityPreconditions {
  return {
    authenticatedAccount: true,
    validatedArguments: true,
    explicitCurrentRequest: true,
    requiredContextDomains: [...input.contextDomains],
    confirmation: input.policy === "preview" || input.policy === "approval" ? "separate-user-action" : "none",
    deviceClaimAndReceipt: input.target === "device",
  };
}

const savedAssistantChangeOutputSchema = { anyOf: [
  { type: "object", required: ["kind", "taskId", "version", "title"], properties: {
    kind: { type: "string", enum: ["delete"] }, taskId: { type: "string" }, version: { type: "integer" }, title: { type: "string" },
    importVersion: { type: "integer" }, timeZone: { type: "string" },
  } },
  { type: "object", required: ["kind", "taskId", "version", "title", "count"], properties: {
    kind: { type: "string", enum: ["undo_progress"] }, taskId: { type: "string" }, version: { type: "integer" }, title: { type: "string" }, count: { type: "integer", minimum: 1 },
  } },
  { type: "object", required: ["kind", "taskId", "version", "title", "input"], properties: {
    kind: { type: "string", enum: ["update"] }, taskId: { type: "string" }, version: { type: "integer" }, title: { type: "string" }, input: { type: "object" },
  } },
  { type: "object", required: ["kind", "title", "input"], properties: {
    kind: { type: "string", enum: ["timetable"] }, title: { type: "string" },
    input: { type: "object", required: ["type", "tier", "start", "end"], properties: {
      type: { type: "string", enum: ["DAILY", "WEEKLY", "BACKLOG"] }, tier: { type: "string", enum: ["S", "A", "B", "C"] },
      venue: { type: ["string", "null"] }, start: { type: "string" }, end: { type: "string" },
    } },
  } },
] };
const assistantApprovalResultProperties = {
  approvalId: { type: "string" }, requiresConfirmation: { type: "boolean" },
  changes: { type: "array", maxItems: 60, items: savedAssistantChangeOutputSchema },
  alreadyApplied: { type: "boolean" }, appliedCount: { type: "integer", minimum: 0 }, error: { type: "string" },
};

const CAPABILITY_EXECUTION_CONTRACTS: Record<string, Pick<AssistantCapability, "outputSchema" | "recovery">> = {
  "language.identify": { recovery: "none", outputSchema: { type: "object", properties: {
    language: { type: "string" }, script: { type: ["string", "null"] },
  } } },
  "language.translate": { recovery: "none", outputSchema: { type: "object", properties: {
    text: { type: "string", maxLength: 4000 },
  } } },
  "fam.memberships.read": { recovery: "none", outputSchema: { type: "object", properties: {
    found: { type: "boolean" }, ambiguous: { type: "boolean" }, memberships: { type: "array", items: { type: "object", properties: {
      id: { type: "string" }, name: { type: "string" }, role: { type: "string" },
      members: { type: "array", items: { type: "object", properties: { id: { type: "string" }, username: { type: ["string", "null"] },
        name: { type: ["string", "null"] }, isCurrentUser: { type: "boolean" } } } },
      goals: { type: "array", items: { type: "object", properties: { id: { type: "string" }, description: { type: "string" },
        targetValue: { type: "integer" }, currentValue: { type: "integer" }, status: { type: "string" }, myVote: { type: ["boolean", "null"] } } } },
      incomingChallenges: { type: "array", items: { type: "object", properties: { id: { type: "string" }, metric: { type: "string" },
        target: { type: "integer" }, status: { type: "string" }, challengerId: { type: "string" }, challengerName: { type: "string" } } } },
      activeChallenges: { type: "array", items: { type: "object", properties: { id: { type: "string" }, metric: { type: "string" },
        target: { type: "integer" }, status: { type: "string" }, challengerName: { type: "string" }, opponentName: { type: "string" },
        userProgress: { type: "integer" }, otherProgress: { type: "integer" } } } },
    } } },
  } } },
  "fam.analytics.read": { recovery: "none", outputSchema: { type: "object", properties: {
    famName: { type: "string" }, weeklyMomentum: { type: "array", maxItems: 7, items: { type: "integer" } },
    monthlyMomentum: { type: "array", maxItems: 30, items: { type: "integer" } },
    memberContribution: { type: "array", items: { type: "object", required: ["label", "total"], properties: { label: { type: "string" }, total: { type: "integer" } } } },
    habitDistribution: { type: "array", items: { type: "object", required: ["category", "count"], properties: { category: { type: "string" }, count: { type: "integer" } } } },
    needsClarification: { type: "boolean" }, famOptions: { type: "array", items: { type: "string" } }, message: { type: "string" }, error: { type: "string" },
  } } },
  "fam.achievements.read": { recovery: "none", outputSchema: { type: "object", properties: {
    famName: { type: "string" }, achievements: { type: "array", maxItems: 20, items: { type: "object", required: ["key", "label", "unlocked", "unlockedAt"], properties: {
      key: { type: "string" }, label: { type: "string" }, unlocked: { type: "boolean" }, unlockedAt: { type: ["string", "null"] },
    } } },
    needsClarification: { type: "boolean" }, famOptions: { type: "array", items: { type: "string" } }, message: { type: "string" }, error: { type: "string" },
  } } },
  "fam.activity.read": { recovery: "none", outputSchema: { type: "object", properties: {
    famName: { type: "string" }, activities: { type: "array", maxItems: 30, items: { type: "object", required: ["type", "message", "createdAt"], properties: {
      type: { type: "string" }, message: { type: "string" }, createdAt: { type: "string" },
    } } },
    hasMore: { type: "boolean" }, nextCursor: { type: "string", minLength: 0, maxLength: 232 },
    needsClarification: { type: "boolean" }, famOptions: { type: "array", items: { type: "string" } }, message: { type: "string" }, error: { type: "string" },
  } } },
  "fam.rank.read": { recovery: "none", outputSchema: { type: "object", properties: {
    famName: { type: "string" }, globalRank: { type: "object", required: ["rank", "totalFams", "score"], properties: {
      rank: { type: "integer", minimum: 1 }, totalFams: { type: "integer", minimum: 0 }, score: { type: "number" },
    } },
    needsClarification: { type: "boolean" }, famOptions: { type: "array", items: { type: "string" } }, message: { type: "string" }, error: { type: "string" },
  } } },
  "fam.rankings.read": { recovery: "none", outputSchema: { type: "object", required: ["scope", "offset", "limit", "total", "rankings"], properties: {
    scope: { type: "string", enum: ["global", "monthly", "all-time"] }, offset: { type: "integer", minimum: 0 }, limit: { type: "integer", minimum: 1, maximum: 20 }, total: { type: "integer", minimum: 0 },
    rankings: { type: "array", maxItems: 20, items: { type: "object", required: ["famId", "name", "icon", "score", "avgMomentum", "consistencyPct", "participationPct", "stabilityPct"], properties: {
      famId: { type: "string" }, name: { type: "string" }, icon: { type: ["string", "null"] }, score: { type: "number" }, avgMomentum: { type: "number" },
      consistencyPct: { type: "number" }, participationPct: { type: "number" }, stabilityPct: { type: "number" },
    } } },
  } } },
  "schedule.availability.days.propose": { recovery: "none", outputSchema: { type: "object", properties: {
    availabilityDaysProposal: { type: "object", properties: { previousProfile: { type: "object" }, profile: { type: "object" }, days: { type: "array", items: { type: "integer" } }, windows: { type: "array", items: { type: "object" } } } },
  } } },
  "schedule.availability.profile.preview": { recovery: "none", outputSchema: { type: "object", properties: {
    availabilityProfileProposal: { type: "object", required: ["expectedProfile", "currentProfile", "proposedProfile"], properties: {
      expectedProfile: { anyOf: [{ type: "null" }, weeklyAvailabilityProfileSchema] },
      currentProfile: weeklyAvailabilityProfileSchema, proposedProfile: weeklyAvailabilityProfileSchema,
    } }, error: { type: "string" },
  } } },
  "assistant.rules.create.preview": { recovery: "none", outputSchema: { type: "object", properties: {
    proactiveRuleCreateProposal: { type: "object", required: ["definition"], properties: { definition: proactiveRuleDefinitionSchema } },
    message: { type: "string" }, error: { type: "string" },
  } } },
  "fam.create.propose": { recovery: "none", outputSchema: { type: "object", properties: {
    famCreateProposal: { type: "object", properties: { name: { type: "string" }, description: { type: "string" }, icon: { type: "string" }, expectedCost: { type: "integer" } } },
  } } },
  "fam.invites.propose": { recovery: "none", outputSchema: { type: "object", properties: {
    famInviteProposal: { type: "object", required: ["famId", "famName", "username"], properties: { famId: { type: "string" }, famName: { type: "string" }, username: { type: "string" } } },
    error: { type: "string" },
  } } },
  "fam.goals.propose": { recovery: "none", outputSchema: { type: "object", properties: {
    famGoalProposal: { type: "object", required: ["famId", "famName", "description", "targetValue"], properties: {
      famId: { type: "string" }, famName: { type: "string" }, description: { type: "string" }, targetValue: { type: "number", exclusiveMinimum: 0 },
    } }, error: { type: "string" },
  } } },
  "fam.goals.vote.propose": { recovery: "none", outputSchema: { type: "object", properties: {
    famGoalVoteProposal: { type: "object", required: ["goalId", "famId", "famName", "description", "targetValue", "approve"], properties: {
      goalId: { type: "string" }, famId: { type: "string" }, famName: { type: "string" }, description: { type: "string" }, targetValue: { type: "number" }, approve: { type: "boolean" },
    } }, error: { type: "string" },
  } } },
  "fam.goals.contribute.propose": { recovery: "none", outputSchema: { type: "object", properties: {
    famGoalContributionProposal: { type: "object", required: ["goalId", "famId", "famName", "description", "currentValue", "targetValue", "amount", "projectedValue"], properties: {
      goalId: { type: "string" }, famId: { type: "string" }, famName: { type: "string" }, description: { type: "string" },
      currentValue: { type: "number" }, targetValue: { type: "number" }, amount: { type: "integer", minimum: 1 }, projectedValue: { type: "number" },
    } }, error: { type: "string" },
  } } },
  "fam.challenges.propose": { recovery: "none", outputSchema: { type: "object", properties: {
    famChallengeProposal: { type: "object", required: ["famId", "famName", "opponentId", "opponentName", "metric", "target"], properties: {
      famId: { type: "string" }, famName: { type: "string" }, opponentId: { type: "string" }, opponentName: { type: "string" }, metric: { type: "string" }, target: { type: "integer", minimum: 1 },
    } }, error: { type: "string" },
  } } },
  "fam.challenges.respond.propose": { recovery: "none", outputSchema: { type: "object", properties: {
    famChallengeResponseProposal: { type: "object", required: ["challengeId", "famName", "challengerName", "metric", "target", "action"], properties: {
      challengeId: { type: "string" }, famName: { type: "string" }, challengerName: { type: "string" }, metric: { type: "string" },
      target: { type: "integer", minimum: 1 }, action: { type: "string", enum: ["accept", "decline"] },
    } }, error: { type: "string" },
  } } },
  "fam.challenges.contribute.propose": { recovery: "none", outputSchema: { type: "object", properties: {
    famChallengeContributionProposal: { type: "object", required: ["challengeId", "famId", "famName", "metric", "target", "currentValue", "otherValue", "amount", "projectedValue", "userIsChallenger", "userName"], properties: {
      challengeId: { type: "string" }, famId: { type: "string" }, famName: { type: "string" }, metric: { type: "string" }, target: { type: "integer", minimum: 1 },
      currentValue: { type: "integer", minimum: 0 }, otherValue: { type: "integer", minimum: 0 }, amount: { type: "integer", minimum: 1 }, projectedValue: { type: "integer", minimum: 1 },
      userIsChallenger: { type: "boolean" }, userName: { type: "string" },
    } }, error: { type: "string" },
  } } },
  "fam.delete.propose": { recovery: "none", outputSchema: { type: "object", properties: {
    famDeleteProposal: { type: "object", properties: { famId: { type: "string" }, famName: { type: "string" } } },
  } } },
  "fam.invitations.respond.propose": { recovery: "none", outputSchema: { type: "object", properties: {
    famInvitationResponseProposal: { type: "object", properties: { inviteId: { type: "string" }, famId: { type: "string" }, famName: { type: "string" }, expiresAt: { type: "string" }, action: { type: "string", enum: ["accept", "decline"] } } },
  } } },
  "fam.invitations.read": { recovery: "none", outputSchema: { type: "object", properties: {
    invitations: { type: "array", items: { type: "object", properties: { inviteId: { type: "string" }, famId: { type: "string" }, famName: { type: "string" }, expiresAt: { type: "string" } } } }, mayBeTruncated: { type: "boolean" },
  } } },
  "fam.membership.remove.propose": { recovery: "none", outputSchema: { type: "object", properties: {
    famMemberRemovalProposal: { type: "object", properties: { famId: { type: "string" }, famName: { type: "string" }, memberId: { type: "string" }, memberName: { type: "string" } } },
  } } },
  "fam.membership.leave.propose": { recovery: "none", outputSchema: { type: "object", properties: {
    famLeaveProposal: { type: "object", properties: { famId: { type: "string" }, famName: { type: "string" } } },
  } } },
  "assistant.settings.read": { recovery: "none", outputSchema: { type: "object", properties: {
    aiChatProvider: { type: "string" }, onlineEnabled: { type: "boolean" }, autoPlayAssistantReplies: { type: "boolean" },
    memoryMode: { type: "string" }, sessionSyncEnabled: { type: "boolean" },
  } } },
  "productivity.history.read": { recovery: "none", outputSchema: { type: "object", required: ["days", "activity", "xp", "completedTasks", "current"], properties: {
    days: { type: "integer", minimum: 1, maximum: 112 },
    activity: { type: "array", items: { type: "object", required: ["date", "totalXP", "tasksDone", "streakAtEnd"], properties: {
      date: { type: "string" }, totalXP: { type: "integer" }, tasksDone: { type: "integer" }, streakAtEnd: { type: "integer" },
    } } },
    xp: { type: "integer" }, completedTasks: { type: "integer" },
    current: { anyOf: [{ type: "null" }, { type: "object", required: ["xp", "level", "rank", "coins", "streakDays", "levelProgress"], properties: {
      xp: { type: "integer" }, level: { type: "integer" }, rank: { type: "string" }, coins: { type: "integer" }, streakDays: { type: "integer" },
      levelProgress: { type: "object", required: ["level", "currentLevelXP", "neededLevelXP", "remaining", "percent"], properties: {
        level: { type: "integer" }, currentLevelXP: { type: "integer" }, neededLevelXP: { type: "integer" }, remaining: { type: "integer" }, percent: { type: "integer", minimum: 0, maximum: 100 },
      } },
    } }] },
  } } },
  "assistant.reminders.read": { recovery: "none", outputSchema: { type: "object", required: ["reminders", "mayBeTruncated", "deliveryDisclaimer"], properties: {
    reminders: { type: "array", maxItems: 100, items: { type: "object", required: ["title", "scheduledAt", "timeZone", "status", "repeatDays", "deviceSchedules"], properties: {
      title: { type: "string" }, scheduledAt: { type: "string" }, timeZone: { type: "string" }, status: { type: "string", enum: ["PENDING_DELIVERY", "SCHEDULED", "FAILED"] },
      repeatDays: { type: ["string", "null"] }, deviceSchedules: { type: "array", items: { type: "object", required: ["status", "scheduledAt", "lastAction", "lastActionAt", "snoozedUntil"], properties: {
        status: { type: "string" }, scheduledAt: { type: ["string", "null"] }, lastAction: { type: ["string", "null"] },
        lastActionAt: { type: ["string", "null"] }, snoozedUntil: { type: ["string", "null"] },
      } } },
    } } },
    mayBeTruncated: { type: "boolean" }, deliveryDisclaimer: { type: "string" },
  } } },
  "assistant.settings.autoplay.set": { recovery: "receipt-reconcile", outputSchema: { type: "object", properties: {
    autoPlayAssistantReplies: { type: "boolean" }, changed: { type: "boolean" }, effectiveOn: { type: "string", enum: ["next-assistant-turn"] },
  } } },
  "assistant.rules.read": { recovery: "none", outputSchema: { type: "object", properties: {
    rules: { type: "array", items: { type: "object", properties: { name: { type: "string" }, enabled: { type: "boolean" },
      triggerType: { type: "string" }, actionType: { type: "string" }, timeZone: { type: "string" }, version: { type: "integer" } } } },
    mayBeTruncated: { type: "boolean" },
  } } },
  "assistant.rules.enabled.set": { recovery: "receipt-reconcile", outputSchema: { type: "object", properties: {
    name: { type: "string" }, enabled: { type: "boolean" }, changed: { type: "boolean" }, version: { type: "integer" }, message: { type: "string" },
  } } },
  "assistant.rules.delete.preview": { recovery: "none", outputSchema: { type: "object", properties: {
    proactiveRuleDeleteProposal: { type: "object", properties: { id: { type: "string" }, name: { type: "string" }, version: { type: "integer" } } },
    ruleDeleteCandidates: { type: "array", maxItems: 20, items: { type: "object", properties: { name: { type: "string" } } } },
    message: { type: "string" },
  } } },
  "assistant.rules.update.preview": { recovery: "none", outputSchema: { type: "object", properties: {
    proactiveRuleUpdateProposal: { type: "object", required: ["id", "name", "version", "current", "proposed"], properties: {
      id: { type: "string" }, name: { type: "string" }, version: { type: "integer" },
      current: proactiveRuleDefinitionSchema, proposed: proactiveRuleDefinitionSchema,
    } },
    ruleUpdateCandidates: { type: "array", maxItems: 20, items: { type: "object", properties: { name: { type: "string" } } } },
    message: { type: "string" }, error: { type: "string" },
  } } },
  "assistant.rules.create": { recovery: "receipt-reconcile", outputSchema: { type: "object", properties: {
    id: { type: "string" }, name: { type: "string" }, triggerType: { type: "string" }, enabled: { type: "boolean" },
    version: { type: "integer" }, message: { type: "string" },
  } } },
  "assistant.settings.provider.set": { recovery: "receipt-reconcile", outputSchema: { type: "object", properties: {
    aiChatProvider: { type: "string", enum: ["openrouter", "sarvam"] }, changed: { type: "boolean" }, effectiveOn: { type: "string", enum: ["next-assistant-turn"] },
  } } },
  "assistant.memory.read": { recovery: "none", outputSchema: { type: "object", properties: {
    enabled: { type: "boolean" }, mayBeTruncated: { type: "boolean" }, preferences: { type: "array", items: { type: "object", properties: {
      content: { type: "string" }, scope: { type: "string" },
    } } },
  } } },
  "assistant.routines.details": { recovery: "none", outputSchema: { type: "object", properties: {
    name: { type: "string" }, enabled: { type: "boolean" }, version: { type: "integer" }, definitionValid: { type: "boolean" },
  } } },
  "assistant.routines.run.preview": { recovery: "none", outputSchema: { type: "object", properties: {
    routineCandidates: { type: "array", maxItems: 5, items: { type: "object", required: ["name", "enabled"], properties: { name: { type: "string" }, enabled: { type: "boolean" } } } },
    moreCandidates: { type: "boolean" }, disabledRoutine: { type: "object", required: ["name"], properties: { name: { type: "string" } } },
    message: { type: "string" },
    routineRunProposal: { type: "object", required: ["id", "name", "version", "preview"], properties: {
      id: { type: "string" }, name: { type: "string" }, version: { type: "integer" },
      preview: { type: "array", maxItems: 8, items: { type: "object", required: ["order", "capabilityId", "description", "risk", "policy", "input", "requiredPermissions"], properties: {
        order: { type: "integer", minimum: 1 }, capabilityId: { type: "string" }, description: { type: "string" },
        risk: { type: "string", enum: ["read", "low", "significant", "destructive"] }, policy: { type: "string", enum: ["read", "direct", "preview", "approval"] },
        input: { type: "object" }, requiredPermissions: { type: "array", items: { type: "string" } },
      } } },
    } },
  } } },
  "assistant.routines.draft": { recovery: "none", outputSchema: { type: "object", required: ["routineDraft"], properties: {
    routineDraft: { type: "object", required: ["name", "steps", "preview"], properties: {
      name: { type: "string" },
      steps: { type: "array", items: { type: "object", required: ["capabilityId", "input"], properties: {
        capabilityId: { type: "string", enum: ["context.application.read", "productivity.history.read", "tasks.create", "tasks.priority.resolve", "focus.start", "audio.music.control", "focus.break-reminder"] },
        input: { type: "object" },
      } } },
      preview: { type: "array", items: { type: "object", required: ["order", "capabilityId", "description", "risk", "policy", "input", "requiredPermissions"], properties: {
        order: { type: "integer", minimum: 1 }, capabilityId: { type: "string" }, description: { type: "string" },
        risk: { type: "string", enum: ["read", "low", "significant", "destructive"] },
        policy: { type: "string", enum: ["read", "direct", "preview", "approval"] }, input: { type: "object" },
        requiredPermissions: { type: "array", items: { type: "string" } },
      } } },
    } },
  } } },
  "assistant.routines.delete.preview": { recovery: "none", outputSchema: { type: "object", properties: {
    routineDeleteProposal: { type: "object", properties: { id: { type: "string" }, name: { type: "string" }, version: { type: "integer" } } },
  } } },
  "assistant.routines.update.preview": { recovery: "none", outputSchema: { type: "object", properties: {
    routineUpdateProposal: { type: "object", properties: { id: { type: "string" }, currentName: { type: "string" }, currentVersion: { type: "integer" },
      name: { type: "string" }, steps: { type: "array", items: { type: "object" } }, preview: { type: "array", items: { type: "object" } } } },
  } } },
  "assistant.routines.history": { recovery: "none", outputSchema: { type: "object", properties: {
    runs: { type: "array", items: { type: "object", properties: { name: { type: "string" }, version: { type: "integer" },
      status: { type: "string" }, createdAt: { type: "string" }, } } }, mayBeTruncated: { type: "boolean" },
  } } },
  "assistant.workflow.status.read": { recovery: "none", outputSchema: { type: "object", properties: {
    workflows: { type: "array", items: { type: "object", properties: { workflowId: { type: "string" }, requestId: { type: "string" },
      status: { type: "string" }, createdAt: { type: "string" }, updatedAt: { type: "string" },
      steps: { type: "array", items: { type: "object", properties: { capabilityId: { type: "string" }, state: { type: "string" } } } },
    } } }, mayBeTruncated: { type: "boolean" },
  } } },
  "assistant.workflow.cancel.request": { recovery: "idempotent", outputSchema: { type: "object", properties: {
    requestId: { type: "string" }, status: { type: "string" }, cancellationConfirmed: { type: "boolean" },
    cancellationRequested: { type: "boolean" }, message: { type: "string" },
  } } },
  "assistant.workflow.resume.approved": { recovery: "receipt-reconcile", outputSchema: { type: "object", properties: {
    requestId: { type: "string" }, status: { type: "string" }, resumed: { type: "boolean" },
    reason: { type: ["string", "null"] }, message: { type: "string" },
  } } },
  "assistant.routines.enabled.set": { recovery: "receipt-reconcile", outputSchema: { type: "object", properties: {
    name: { type: "string" }, enabled: { type: "boolean" }, version: { type: "integer" }, changed: { type: "boolean" },
  } } },
  "assistant.reminders.cancel.preview": { recovery: "none", outputSchema: { type: "object", properties: {
    reminderCancelPreview: { type: "object", properties: { id: { type: "string" }, title: { type: "string" }, scheduledAt: { type: "string" } } },
    message: { type: "string" },
  } } },
  "assistant.routines.list": { recovery: "none", outputSchema: { type: "object", properties: {
    routines: { type: "array", items: { type: "object", properties: {
      name: { type: "string" }, enabled: { type: "boolean" }, version: { type: "integer" },
    } } }, hasMore: { type: "boolean" }, nextOffset: { type: "integer" }, mayBeTruncated: { type: "boolean" },
  } } },
  "schedule.availability.read": { recovery: "none", outputSchema: { type: "object", properties: {
    configured: { type: "boolean" }, timeZone: { type: "string" }, days: { type: "integer" },
    windows: { type: "array", items: { type: "object", properties: { start: { type: "string" }, end: { type: "string" } } } },
    mayBeTruncated: { type: "boolean" },
  } } },
  "tasks.search": { recovery: "none", outputSchema: { type: "object", properties: {
    tasks: { type: "array", items: { type: "object", properties: {
      id: { type: "string" }, title: { type: "string" }, version: { type: "integer" },
      tier: { type: "string" }, category: { type: "string" }, type: { type: "string" },
      frequency: { type: "integer" }, completedFrequency: { type: "integer" },
      isCompleted: { type: "boolean" }, titleTruncated: { type: "boolean" },
      descriptionTruncated: { type: "boolean" }, venueTruncated: { type: "boolean" },
      virtualHabitOccurrence: { type: "boolean" }, occurrenceDate: { type: "string" },
    } } },
    hasMore: { type: "boolean" }, nextOffset: { type: "integer" },
  } } },
  "tasks.details.read": { recovery: "none", outputSchema: { type: "object", properties: {
    found: { type: "boolean" }, ambiguous: { type: "boolean" }, message: { type: "string" },
    task: { type: "object", properties: { title: { type: "string" }, description: { type: ["string", "null"] },
      descriptionTruncated: { type: "boolean" }, venue: { type: ["string", "null"] }, venueTruncated: { type: "boolean" },
      type: { type: "string" }, tier: { type: "string" }, category: { type: "string" },
      plannedDate: { type: "string" }, scheduledDate: { type: ["string", "null"] }, deadline: { type: ["string", "null"] },
      repeatDays: { type: ["string", "null"] }, allocatedDuration: { type: ["integer", "null"] }, frequency: { type: "integer" },
      completedFrequency: { type: "integer" }, isCompleted: { type: "boolean" }, isSkipped: { type: "boolean" }, version: { type: "integer" } } },
    rewardHistory: { type: "object", properties: {
      events: { type: "array", items: { type: "object", properties: { id: { type: "string" }, day: { type: "string" },
        tier: { type: "string" }, ticks: { type: "integer" }, xp: { type: "integer" }, coins: { type: "integer" }, finished: { type: "boolean" } } } },
      totalEvents: { type: "integer" }, hasMore: { type: "boolean" },
      nextCursor: { type: "object", required: ["day", "id"], properties: { day: { type: "string" }, id: { type: "string" } } },
    } },
    matches: { type: "array", items: { type: "object" } },
  } } },
  "tasks.create": { recovery: "compensate", outputSchema: { type: "object", properties: {
    id: { type: "string" }, title: { type: "string" }, version: { type: "integer" },
  } } },
  "tasks.duplicate": { recovery: "compensate", outputSchema: { type: "object", properties: {
    id: { type: "string" }, title: { type: "string" }, version: { type: "integer" }, type: { type: "string" },
  } } },
  "tasks.complete": { recovery: "receipt-reconcile", outputSchema: { type: "object", properties: {
    success: { type: "boolean" }, task: { type: "object", properties: {
      id: { type: "string" }, title: { type: "string" }, version: { type: "integer" },
    } }, xpGained: { type: "number" }, coinsGained: { type: "number" }, newStreak: { type: "integer" },
  } } },
  "tasks.habit.occurrence.set": { recovery: "idempotent", outputSchema: { type: "object", properties: {
    success: { type: "boolean" }, alreadyApplied: { type: "boolean" }, task: { type: "object", properties: {
      id: { type: "string" }, title: { type: "string" }, isSkipped: { type: "boolean" }, version: { type: "integer" },
    } },
  } } },
  "assistant.reminders.create": { recovery: "receipt-reconcile", outputSchema: { type: "object", properties: {
    saved: { type: "boolean" }, reused: { type: "boolean" }, title: { type: "string" },
    scheduledAt: { type: "string" }, timeZone: { type: "string" }, scheduleState: { type: "string" },
  } } },
  "tasks.update": { recovery: "receipt-reconcile", outputSchema: { type: "object", properties: assistantApprovalResultProperties } },
  "tasks.delete": { recovery: "none", outputSchema: { type: "object", properties: assistantApprovalResultProperties } },
  "tasks.progress.undo": { recovery: "none", outputSchema: { type: "object", properties: assistantApprovalResultProperties } },
  "schedule.plan.apply": { recovery: "none", outputSchema: { type: "object", properties: assistantApprovalResultProperties } },
  "tasks.bulk_move.preview": { recovery: "none", outputSchema: { type: "object", properties: {
    ...assistantApprovalResultProperties,
    bulkMoveSummary: { type: "object", required: ["included", "excluded", "targetDate"], properties: {
      included: { type: "array", maxItems: 30, items: { type: "object", required: ["id", "title"], properties: { id: { type: "string" }, title: { type: "string" } } } },
      excluded: { type: "array", items: { type: "object", required: ["id", "title", "reason"], properties: {
        id: { type: "string" }, title: { type: "string" }, reason: { type: "string", enum: ["excluded-title", "due-today", "past-deadline"] },
      } } }, targetDate: { type: "string" },
    } },
  } } },
  "actions.undo.last": { recovery: "none", outputSchema: { type: "object", properties: {
    ...assistantApprovalResultProperties,
    undone: { type: "boolean" }, reason: { type: "string" },
  } } },
  "context.application.read": { recovery: "none", outputSchema: { type: "object", required: ["screen", "activeDate", "today"], properties: {
    screen: { type: "string" }, activeDate: { type: "string" }, today: { type: "string" }, timeZone: { type: "string" },
    selectedTask: { anyOf: [{ type: "null" }, { type: "object", properties: {
      id: { type: "string" }, title: { type: "string" }, description: { type: ["string", "null"] }, venue: { type: ["string", "null"] }, category: { type: "string" }, tier: { type: "string" }, type: { type: "string" },
      isCompleted: { type: "boolean" }, isSkipped: { type: "boolean" }, scheduledDate: { type: ["string", "null"] }, plannedStartTime: { type: ["string", "null"] }, plannedEndTime: { type: ["string", "null"] },
      deadline: { type: ["string", "null"] }, deadlineTime: { type: ["string", "null"] }, allocatedDuration: { type: ["integer", "null"] }, frequency: { type: "integer" }, completedFrequency: { type: "integer" },
    } }] },
    pendingTasks: { type: "array", maxItems: 40, items: { type: "object", required: ["id", "title"], properties: {
      id: { type: "string" }, title: { type: "string" }, description: { type: ["string", "null"] }, venue: { type: ["string", "null"] }, category: { type: "string" }, tier: { type: "string" }, type: { type: "string" },
      deadline: { type: ["string", "null"] }, scheduledDate: { type: ["string", "null"] }, plannedStartTime: { type: ["string", "null"] }, plannedEndTime: { type: ["string", "null"] }, deadlineTime: { type: ["string", "null"] },
      allocatedDuration: { type: ["integer", "null"] }, frequency: { type: "integer" }, completedFrequency: { type: "integer" },
    } } }, pendingTasksMayBeTruncated: { type: "boolean" },
    scheduledCommitments: { type: "array", maxItems: 120, items: { type: "object", required: ["title", "type"], properties: {
      title: { type: "string" }, description: { type: ["string", "null"] }, venue: { type: ["string", "null"] }, type: { type: "string" }, repeatDays: { type: ["string", "null"] },
      plannedStartTime: { type: ["string", "null"] }, plannedEndTime: { type: ["string", "null"] },
    } } }, scheduledCommitmentsMayBeTruncated: { type: "boolean" },
    availability: { type: "object", properties: { start: { type: "string" }, end: { type: "string" } } }, pendingSyncCount: { type: "integer", minimum: 0 },
    user: { type: "object", properties: { xp: { type: "integer" }, level: { type: "integer" }, coins: { type: "integer" }, streakDays: { type: "integer" }, rank: { type: "string" },
      levelProgress: { type: "object", properties: { level: { type: "integer" }, currentLevelXP: { type: "integer" }, neededLevelXP: { type: "integer" }, remaining: { type: "integer" }, percent: { type: "integer", minimum: 0, maximum: 100 } } } },
  } } } },
  "schedule.plan.preview": { recovery: "none", outputSchema: { type: "object", properties: {
    previewOnly: { type: "boolean", enum: [true] }, windows: { type: "array", maxItems: 14, items: { type: "object", required: ["start", "end"], properties: { start: { type: "string" }, end: { type: "string" } } } },
    proposedSchedule: { type: "array", maxItems: 100, items: { type: "object", required: ["taskId", "title", "tier", "start", "end", "durationMinutes"], properties: {
      taskId: { type: "string" }, title: { type: "string" }, tier: { type: "string" }, start: { type: "string" }, end: { type: "string" }, durationMinutes: { type: "integer", minimum: 1 }, preferenceMatched: { type: "boolean" },
    } } },
    unscheduled: { type: "array", maxItems: 100, items: { type: "object", required: ["taskId", "title", "reason"], properties: { taskId: { type: "string" }, title: { type: "string" }, reason: { type: "string" } } } },
    focusRecommendations: { type: "array", maxItems: 100, items: { type: "object", required: ["taskId", "title", "minutes", "scheduledStart"], properties: {
      taskId: { type: "string" }, title: { type: "string" }, minutes: { type: "integer", minimum: 1 }, scheduledStart: { type: "string" },
    } } },
    breakMinutes: { type: "integer", minimum: 0 }, days: { type: "integer", minimum: 1, maximum: 14 }, timeZone: { type: "string" }, additionalTasksMayExist: { type: "boolean" }, error: { type: "string" },
  } } },
  "schedule.timetable.preview": { recovery: "none", outputSchema: { type: "object", properties: assistantApprovalResultProperties } },
  "schedule.vellore_timetable.preview": { recovery: "none", outputSchema: { type: "object", properties: assistantApprovalResultProperties } },
};

const weekdayIndex: Record<string, number> = {
  sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2,
  wed: 3, wednesday: 3, thu: 4, thur: 4, thurs: 4, thursday: 4,
  fri: 5, friday: 5, sat: 6, saturday: 6,
};

/** Normalize natural and model-emitted weekday names to the app's Sunday=0 contract. */
export function normalizeWeekdaySet(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const text = value.trim().toLowerCase().replace(/\bthrough\b|\bto\b/g, "-").replace(/\s*-\s*/g, "-")
    .replace(/\band\b/g, ",").replace(/[;|]/g, ",");
  const days = new Set<number>();
  for (const raw of text.split(/[\s,]+/).filter(Boolean)) {
    const token = raw.replace(/[.]$/, "");
    if (token === "weekdays") { [1, 2, 3, 4, 5].forEach(day => days.add(day)); continue; }
    if (token === "weekends") { [0, 6].forEach(day => days.add(day)); continue; }
    const range = token.split(/[-–]/);
    const resolve = (part: string) => /^\d$/.test(part) && Number(part) <= 6 ? Number(part) : weekdayIndex[part];
    const start = resolve(range[0]);
    if (start === undefined) return null;
    if (range.length === 1) { days.add(start); continue; }
    if (range.length !== 2) return null;
    const end = resolve(range[1]);
    if (end === undefined || end < start) return null;
    for (let day = start; day <= end; day++) days.add(day);
  }
  return days.size ? [...days].sort((a, b) => a - b).join(",") : null;
}

/** Canonicalize recurrence arguments before validation, persistence, and idempotency hashing. */
export function normalizeCapabilityArguments(toolName: string, input: Record<string, unknown>): Record<string, unknown> {
  let normalized = input;
  if (["preview_routine_run", "draft_routine"].includes(toolName)) {
    const aliases = ["routineName", "routine_name", "routine"];
    const alias = aliases.find(key => typeof input[key] === "string");
    if (input.name === undefined && alias) {
      normalized = { ...normalized, name: String(input[alias]).trim().replace(/\s+/g, " ") };
      delete normalized[alias];
    }
    if (typeof normalized.name === "string") {
      normalized = { ...normalized, name: normalized.name.trim().replace(/\s+/g, " ") };
    }
    return normalized;
  }
  if (toolName === "search_tasks") {
    if (Number.isInteger(input.limit)) {
      normalized = { ...normalized, limit: Math.min(20, Math.max(1, input.limit as number)) };
    }
    if (Number.isInteger(input.offset)) {
      normalized = { ...normalized, offset: Math.min(1000, Math.max(0, input.offset as number)) };
    }
    const status = typeof input.status === "string" ? input.status.trim().toLowerCase() : "";
    if (["backlog", "dump"].includes(status) && (input.list === undefined || input.list === "backlog")) {
      normalized = { ...normalized, list: "backlog" };
      delete normalized.status;
    }
    return normalized;
  }
  if (!["create_task", "update_task"].includes(toolName)) return input;
  const status = typeof input.status === "string" ? input.status.trim().toLowerCase() : "";
  if (["backlog", "dump"].includes(status) && input.type === undefined) {
    normalized = { ...normalized, type: "BACKLOG" };
    delete normalized.status;
  }
  if (typeof input.repeatDays === "string") {
    const repeatDays = normalizeWeekdaySet(input.repeatDays);
    if (repeatDays) normalized = { ...normalized, repeatDays };
  }
  // A concrete recurrence set is authoritative: it cannot describe a one-off DAILY task.
  if (typeof normalized.repeatDays === "string" && normalized.repeatDays.length > 0 && normalized.type === "DAILY") {
    normalized = { ...normalized, type: "WEEKLY" };
  }
  return normalized;
}

type AssistantCapabilityMetadata = Omit<AssistantCapability, "tool" | "outputSchema" | "outputSchemaStatus" | "recovery" | "preconditions">;

export const ASSISTANT_CAPABILITY_METADATA: Record<string, AssistantCapabilityMetadata> = {
  identify_language: { id: "language.identify", version: 1, target: "server", offline: "unavailable", requiredPermissions: ["online-ai", "sarvam-provider"], contextDomains: ["language"], risk: "read", policy: "read", reversible: false },
  translate_text: { id: "language.translate", version: 1, target: "server", offline: "unavailable", requiredPermissions: ["online-ai", "sarvam-provider"], contextDomains: ["language"], risk: "read", policy: "read", reversible: false },
  get_assistant_settings: { id: "assistant.settings.read", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["settings"], risk: "read", policy: "read", reversible: false },
  set_reply_autoplay: { id: "assistant.settings.autoplay.set", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["settings"], risk: "low", policy: "direct", reversible: false },
  list_proactive_rules: { id: "assistant.rules.read", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["settings"], risk: "read", policy: "read", reversible: false },
  set_proactive_rule_enabled: { id: "assistant.rules.enabled.set", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["settings"], risk: "low", policy: "direct", reversible: false },
  preview_proactive_rule_delete: { id: "assistant.rules.delete.preview", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["settings"], risk: "read", policy: "preview", reversible: false },
  preview_proactive_rule_update: { id: "assistant.rules.update.preview", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["settings"], risk: "read", policy: "preview", reversible: false },
  preview_proactive_rule_create: { id: "assistant.rules.create.preview", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["settings"], risk: "read", policy: "preview", reversible: false },
  create_proactive_rule: { id: "assistant.rules.create", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["settings"], risk: "low", policy: "direct", reversible: false },
  set_ai_chat_provider: { id: "assistant.settings.provider.set", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["settings"], risk: "low", policy: "direct", reversible: false },
  list_saved_preferences: { id: "assistant.memory.read", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["settings"], risk: "read", policy: "read", reversible: false },
  get_routine_details: { id: "assistant.routines.details", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["routines"], risk: "read", policy: "read", reversible: false },
  get_routine_history: { id: "assistant.routines.history", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["routines"], risk: "read", policy: "read", reversible: false },
  get_workflow_status: { id: "assistant.workflow.status.read", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["workflows"], risk: "read", policy: "read", reversible: false },
  cancel_assistant_workflow: { id: "assistant.workflow.cancel.request", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["workflows"], risk: "significant", policy: "direct", reversible: false },
  resume_assistant_workflow: { id: "assistant.workflow.resume.approved", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["workflows"], risk: "significant", policy: "direct", reversible: false },
  set_routine_enabled: { id: "assistant.routines.enabled.set", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["routines"], risk: "low", policy: "direct", reversible: false },
  preview_routine_delete: { id: "assistant.routines.delete.preview", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["routines"], risk: "read", policy: "preview", reversible: false },
  preview_routine_update: { id: "assistant.routines.update.preview", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["routines"], risk: "read", policy: "preview", reversible: false },
  preview_reminder_cancel: { id: "assistant.reminders.cancel.preview", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["reminders"], risk: "read", policy: "preview", reversible: false },
  list_routines: { id: "assistant.routines.list", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["routines"], risk: "read", policy: "read", reversible: false },
  get_availability: { id: "schedule.availability.read", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["schedule"], risk: "read", policy: "read", reversible: false },
  draft_routine: { id: "assistant.routines.draft", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["routines"], risk: "read", policy: "preview", reversible: false },
  preview_routine_run: { id: "assistant.routines.run.preview", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["routines"], risk: "read", policy: "preview", reversible: false },
  preview_vellore_timetable: { id: "schedule.vellore_timetable.preview", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["schedule"], risk: "significant", policy: "preview", reversible: true },
  preview_timetable: { id: "schedule.timetable.preview", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["schedule"], risk: "significant", policy: "preview", reversible: true },
  get_scene: { id: "context.application.read", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["application"], risk: "read", policy: "read", reversible: false },
  search_tasks: { id: "tasks.search", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["tasks"], risk: "read", policy: "read", reversible: false,
    scopeConfirmable: true, scopeConfirmationDefaults: {query:"no filter",list:"all",status:"open",tier:"no filter",category:"no filter",sortBy:"priority",limit:"10",offset:"0"},
    scopeConfirmationPolicyNote: "Excludes skipped; query matches title, notes and venue. Date filters use displayed date/timezone.", scopeConfirmationDisallowedValues: {list:["overdue"]} },
  get_task_details: { id: "tasks.details.read", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["tasks"], risk: "read", policy: "read", reversible: false },
  get_productivity: { id: "productivity.history.read", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["productivity"], risk: "read", policy: "read", reversible: false },
  list_reminders: { id: "assistant.reminders.read", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["reminders"], risk: "read", policy: "read", reversible: false },
  create_reminder: { id: "assistant.reminders.create", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["reminders"], risk: "low", policy: "direct", reversible: false },
  create_task: { id: "tasks.create", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["tasks"], risk: "low", policy: "direct", reversible: true,
    scopeConfirmable: true, scopeConfirmationDefaults: {onlyIfAbsent:"false",description:"none",venue:"none",type:"DAILY",tier:"C",category:"LIFE",allocatedDuration:"none",frequency:"1",
      plannedStartTime:"none",plannedEndTime:"none",scheduledDate:"displayed local date if DAILY, otherwise none",
      plannedDate:"scheduled date if set, otherwise current instant when created",deadline:"none",deadlineTime:"none",repeatDays:"none"},
    scopeConfirmationPolicyNote: "Creates one task with initial XP/repetition state and no completed progress.", scopeConfirmationDisallowedValues: {scheduledDate:[""],plannedDate:[""]}, scopeConfirmationFieldFormats: {repeatDays:"weekday-set"} },
  duplicate_task: { id: "tasks.duplicate", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["tasks"], risk: "low", policy: "direct", reversible: true },
  update_task: { id: "tasks.update", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["tasks"], risk: "significant", policy: "approval", reversible: true,
    scopeConfirmable: true, scopeConfirmationDefaults: {title:"unchanged",description:"unchanged",venue:"unchanged",type:"unchanged, except eligible BACKLOG scheduling becomes DAILY",
      tier:"unchanged",category:"unchanged",plannedDate:"follows changed scheduledDate, or eligible BACKLOG timed pair; otherwise unchanged",scheduledDate:"follows changed plannedDate, or eligible BACKLOG timed pair; otherwise unchanged",plannedStartTime:"unchanged",plannedEndTime:"unchanged",deadline:"unchanged",deadlineTime:"unchanged",frequency:"unchanged",repeatDays:"unchanged",allocatedDuration:"unchanged"},
    scopeConfirmationPolicyNote: "One exact saved task must resolve uniquely. Date updates couple plannedDate and scheduledDate; plannedDate takes precedence when both supplied. Clearing a date unschedules it and sets plannedDate to the current instant. All actual changes require separate approval.", scopeConfirmationFieldFormats: {repeatDays:"weekday-set"}, scopeConfirmationScheduleDerivation: "backlog-timed-pair" },
  preview_bulk_move: { id: "tasks.bulk_move.preview", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["tasks"], risk: "significant", policy: "approval", reversible: true },
  delete_task: { id: "tasks.delete", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["tasks"], risk: "destructive", policy: "approval", reversible: false },
  complete_task: { id: "tasks.complete", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["tasks"], risk: "significant", policy: "direct", reversible: true },
  uncomplete_task: { id: "tasks.progress.undo", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["tasks"], risk: "significant", policy: "approval", reversible: true },
  set_habit_occurrence: { id: "tasks.habit.occurrence.set", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["tasks"], risk: "low", policy: "direct", reversible: false },
  plan_schedule: { id: "schedule.plan.preview", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["schedule"], risk: "read", policy: "preview", reversible: false },
  apply_schedule_plan: { id: "schedule.plan.apply", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["schedule"], risk: "significant", policy: "approval", reversible: true },
  get_fam_info: { id: "fam.memberships.read", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["fam"], risk: "read", policy: "read", reversible: false },
  get_fam_analytics: { id: "fam.analytics.read", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["fam"], risk: "read", policy: "read", reversible: false },
  get_fam_achievements: { id: "fam.achievements.read", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["fam"], risk: "read", policy: "read", reversible: false },
  get_fam_activity: { id: "fam.activity.read", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["fam"], risk: "read", policy: "read", reversible: false },
  get_fam_rank: { id: "fam.rank.read", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["fam"], risk: "read", policy: "read", reversible: false },
  get_fam_rankings: { id: "fam.rankings.read", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["fam"], risk: "read", policy: "read", reversible: false },
  propose_fam_member_removal: { id: "fam.membership.remove.propose", version: 1, target: "server", offline: "unavailable", requiredPermissions: ["fam.member.remove"], contextDomains: ["fam"], risk: "destructive", policy: "preview", reversible: false },
  propose_fam_invitation_response: { id: "fam.invitations.respond.propose", version: 1, target: "server", offline: "unavailable", requiredPermissions: ["fam.invitation.respond"], contextDomains: ["fam"], risk: "significant", policy: "preview", reversible: false },
  list_fam_invitations: { id: "fam.invitations.read", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["fam"], risk: "read", policy: "read", reversible: false },
  propose_fam_delete: { id: "fam.delete.propose", version: 1, target: "server", offline: "unavailable", requiredPermissions: ["fam.delete"], contextDomains: ["fam"], risk: "destructive", policy: "preview", reversible: false },
  propose_fam_create: { id: "fam.create.propose", version: 1, target: "server", offline: "unavailable", requiredPermissions: ["fam.create"], contextDomains: ["fam"], risk: "significant", policy: "preview", reversible: false },
  propose_availability_days: { id: "schedule.availability.days.propose", version: 1, target: "server", offline: "unavailable", requiredPermissions: ["availability.update"], contextDomains: ["schedule"], risk: "significant", policy: "preview", reversible: false },
  propose_availability_profile_update: { id: "schedule.availability.profile.preview", version: 1, target: "server", offline: "unavailable", requiredPermissions: ["availability.update"], contextDomains: ["schedule"], risk: "significant", policy: "preview", reversible: false },
  propose_fam_leave: { id: "fam.membership.leave.propose", version: 1, target: "server", offline: "unavailable", requiredPermissions: ["fam.membership.leave"], contextDomains: ["fam"], risk: "significant", policy: "preview", reversible: false },
  propose_fam_invite: { id: "fam.invites.propose", version: 1, target: "server", offline: "unavailable", requiredPermissions: ["fam.invite.create"], contextDomains: ["fam"], risk: "significant", policy: "preview", reversible: false },
  propose_fam_goal: { id: "fam.goals.propose", version: 1, target: "server", offline: "unavailable", requiredPermissions: ["fam.goal.propose"], contextDomains: ["fam"], risk: "significant", policy: "preview", reversible: false },
  propose_fam_goal_vote: { id: "fam.goals.vote.propose", version: 1, target: "server", offline: "unavailable", requiredPermissions: ["fam.goal.vote"], contextDomains: ["fam"], risk: "significant", policy: "preview", reversible: false },
  propose_fam_goal_contribution: { id: "fam.goals.contribute.propose", version: 1, target: "server", offline: "unavailable", requiredPermissions: ["fam.goal.contribute"], contextDomains: ["fam"], risk: "significant", policy: "preview", reversible: false },
  propose_fam_challenge: { id: "fam.challenges.propose", version: 1, target: "server", offline: "unavailable", requiredPermissions: ["fam.challenge.propose"], contextDomains: ["fam"], risk: "significant", policy: "preview", reversible: false },
  propose_fam_challenge_response: { id: "fam.challenges.respond.propose", version: 1, target: "server", offline: "unavailable", requiredPermissions: ["fam.challenge.respond"], contextDomains: ["fam"], risk: "significant", policy: "preview", reversible: false },
  propose_fam_challenge_contribution: { id: "fam.challenges.contribute.propose", version: 1, target: "server", offline: "unavailable", requiredPermissions: ["fam.challenge.contribute"], contextDomains: ["fam"], risk: "significant", policy: "preview", reversible: false },
  undo_last_action: { id: "actions.undo.last", version: 1, target: "server", offline: "unavailable", requiredPermissions: [], contextDomains: ["tasks"], risk: "significant", policy: "approval", reversible: true },
};

/** Build the validated model tool list and the coverage inventory from one source. */
export function registerAssistantCapabilities(tools: ToolSchema[]): AssistantCapability[] {
  const ids = new Set<string>();
  const names = new Set<string>();
  return tools.map(tool => {
    const metadata = ASSISTANT_CAPABILITY_METADATA[tool.name];
    if (!metadata) throw new Error(`Assistant tool has no policy metadata: ${tool.name}`);
    if (ids.has(metadata.id) || names.has(tool.name)) throw new Error(`Duplicate assistant capability: ${tool.name}`);
    ids.add(metadata.id);
    names.add(tool.name);
    const executionContract = CAPABILITY_EXECUTION_CONTRACTS[metadata.id];
    return { ...metadata, ...executionContract, tool, preconditions: deriveCapabilityPreconditions(metadata),
      outputSchema: executionContract?.outputSchema ?? { type: "object", additionalProperties: true,
        description: "Opaque result shape; result references are unavailable until an explicit result schema is registered." },
      outputSchemaStatus: executionContract?.outputSchema ? "declared" : "opaque",
      recovery: executionContract?.recovery ?? "none" };
  });
}

/** Registry-driven V2 executes each capability with only its own declared
 * domain. Legacy scene/routine reads may deliberately have broader scoped
 * context, so retain their existing contract while projecting exactly the
 * application-context output for V2 catalogue and graph validation. */
export function capabilitiesForV2Planning(capabilities: AssistantCapability[]): AssistantCapability[] {
  return capabilities.map(capability => capability.id === "context.application.read" ? {
    ...capability,
    tool: { ...capability.tool, description: "Read the current application screen, active date, today and timezone. This capability does not read saved tasks, habits, schedule commitments, XP or Fam data; use each dedicated read capability for those records." },
    outputSchema: { type: "object", required: ["screen", "activeDate", "today"], properties: {
      screen: { type: "string" }, activeDate: { type: "string" }, today: { type: "string" }, timeZone: { type: "string" },
    } },
  } : capability);
}

/** Semantic discovery may expose additional read schemas, never new mutation,
 * approval, preview or device capabilities. Existing request-intent admission
 * must be applied before this scope filter. */
export function capabilitiesForDiscoveredContext(capabilities: AssistantCapability[],
  baseline: AssistantContextDomain[], discovered: AssistantContextDomain[], semanticWriteCapabilityIds: readonly string[] = []): AssistantCapability[] {
  const explicitlySelected = new Set(semanticWriteCapabilityIds);
  return capabilities.filter(capability => capabilityAvailableInContext(capability,
    (capability.policy === "read" && capability.target !== "device") || explicitlySelected.has(capability.id) ? discovered : baseline));
}

/** Keep user-data read tools unavailable unless the matching context was selected. */
export function toolsForContext(
  capabilities: AssistantCapability[],
  domains: AssistantContextDomain[],
): ToolSchema[] {
  return capabilities.filter(capability => capabilityAvailableInContext(capability, domains))
    .map(({ tool }) => tool);
}

export function capabilityAvailableInContext(
  capability: AssistantCapability | undefined,
  domains: AssistantContextDomain[] | undefined,
): boolean {
  if (!capability) return false;
  const selected = new Set(domains ?? []);
  // Legacy scoped discovery historically includes the account scene for any
  // selected data domain. V2 supplies the explicit application domain itself.
  if (capability.tool.name === "get_scene" && selected.size > 0) return true;
  return capability.contextDomains.every(domain => selected.has(domain));
}

function validateValue(schema: Record<string, unknown>, value: unknown, path: string): string | null {
  if (Array.isArray(schema.anyOf)) {
    const options = schema.anyOf.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"));
    if (options.some(option => validateValue(option, value, path) === null)) return null;
    return `${path} does not match any allowed shape`;
  }
  const type = schema.type;
  if (type === "object") {
    if (!value || typeof value !== "object" || Array.isArray(value)) return `${path} must be an object`;
    const record = value as Record<string, unknown>;
    const properties = schema.properties && typeof schema.properties === "object"
      ? schema.properties as Record<string, Record<string, unknown>> : {};
    const required = Array.isArray(schema.required) ? schema.required.filter((item): item is string => typeof item === "string") : [];
    for (const key of required) if (!Object.hasOwn(record, key)) return `${path}.${key} is required`;
    for (const [key, item] of Object.entries(record)) {
      if (!Object.hasOwn(properties, key)) return `${path}.${key} is not allowed`;
      const error = validateValue(properties[key], item, `${path}.${key}`);
      if (error) return error;
    }
    return null;
  }
  if (type === "array") {
    if (!Array.isArray(value)) return `${path} must be an array`;
    const minItems = typeof schema.minItems === "number" ? schema.minItems : 0;
    if (value.length < minItems) return `${path} needs at least ${minItems} item${minItems === 1 ? "" : "s"}`;
    const maxItems = typeof schema.maxItems === "number" ? schema.maxItems : 100;
    if (value.length > maxItems) return `${path} has too many items`;
    const itemSchema = schema.items && typeof schema.items === "object" ? schema.items as Record<string, unknown> : null;
    if (itemSchema) for (let index = 0; index < value.length; index++) {
      const error = validateValue(itemSchema, value[index], `${path}[${index}]`);
      if (error) return error;
    }
    return null;
  }
  if (type === "string") {
    if (typeof value !== "string") return `${path} must be a string`;
    const minimum = typeof schema.minLength === "number" ? schema.minLength : 1;
    if (value.trim().length < minimum) return `${path} must contain at least ${minimum} character${minimum === 1 ? "" : "s"}`;
    const maximum = typeof schema.maxLength === "number" ? schema.maxLength : 500;
    if (value.length > maximum) return `${path} is too long`;
    if (Array.isArray(schema.enum) && !schema.enum.includes(value)) return `${path} is not an allowed value`;
    if (typeof schema.pattern === "string" && !new RegExp(schema.pattern).test(value)) return `${path} has an invalid format`;
    return null;
  }
  if (type === "number" || type === "integer") {
    if (typeof value !== "number" || !Number.isFinite(value)) return `${path} must be a number`;
    if ((type === "integer" || schema.integer === true) && !Number.isSafeInteger(value)) return `${path} must be an integer`;
    if (typeof schema.minimum === "number" && value < schema.minimum) return `${path} is below its minimum`;
    if (typeof schema.exclusiveMinimum === "number" && value <= schema.exclusiveMinimum) return `${path} must be greater than its minimum`;
    if (typeof schema.maximum === "number" && value > schema.maximum) return `${path} exceeds its maximum`;
    return null;
  }
  if (type === "boolean" && typeof value !== "boolean") return `${path} must be a boolean`;
  return null;
}

export function validateCapabilityInput(capability: AssistantCapability | undefined, input: unknown,
  options: { allowDeferredMusicTrack?: boolean } = {}): { valid: true } | { valid: false; error: string } {
  if (!capability) return { valid: false, error: "Unknown assistant capability" };
  const error = validateValue(capability.tool.parameters as unknown as Record<string, unknown>, input, "arguments");
  if (!error && capability.id === "schedule.availability.days.propose" && input && typeof input === "object" && !Array.isArray(input)) {
    const days = (input as Record<string, unknown>).days;
    if (Array.isArray(days) && new Set(days).size !== days.length) return { valid: false, error: "Choose distinct weekdays." };
  }
  const deferredMusicTrack = options.allowDeferredMusicTrack && !!input && typeof input === "object" &&
    !Array.isArray(input) && (input as Record<string, unknown>).channel === "music" &&
    (input as Record<string, unknown>).action === "select" &&
    (input as Record<string, unknown>).trackName === "validated-result-reference";
  if (!error && capability.id === "audio.music.control" && !deferredMusicTrack && !isValidRoutineAudioInput(input)) {
    return { valid: false, error: "device control arguments do not match the selected channel" };
  }
  return error ? { valid: false, error } : { valid: true };
}

/** Validate task dates and paired schedule bounds before any DB access. */
export function validateTaskScheduleArguments(toolName: string, args: Record<string, unknown>): string | null {
  if (toolName !== "create_task" && toolName !== "update_task") return null;
  if (toolName === "create_task" && Object.hasOwn(args, "onlyIfAbsent") && args.onlyIfAbsent !== true) return "onlyIfAbsent must be true when supplied";
  for (const key of ["scheduledDate", "plannedDate", "deadline", "deadlineTime", "plannedStartTime", "plannedEndTime"]) {
    const value = args[key];
    if (value === undefined || value === "") continue;
    if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) return `arguments.${key} must be a valid date or time`;
    if (["plannedStartTime", "plannedEndTime"].includes(key) && !/(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) {
      return `arguments.${key} must include an explicit timezone offset`;
    }
  }
  const suppliedStart = Object.hasOwn(args, "plannedStartTime");
  const suppliedEnd = Object.hasOwn(args, "plannedEndTime");
  if (suppliedStart !== suppliedEnd) return "plannedStartTime and plannedEndTime must be supplied or cleared together";
  if (suppliedStart && ((args.plannedStartTime === "") !== (args.plannedEndTime === ""))) {
    return "plannedStartTime and plannedEndTime must both be set or both cleared";
  }
  const hasStart = suppliedStart && args.plannedStartTime !== "";
  if (hasStart && Date.parse(String(args.plannedEndTime)) <= Date.parse(String(args.plannedStartTime))) {
    return "plannedEndTime must be later than plannedStartTime";
  }
  if (args.repeatDays !== undefined && args.repeatDays !== "") {
    const days = String(args.repeatDays).split(",");
    if (!/^[0-6](,[0-6]){0,6}$/.test(String(args.repeatDays)) || new Set(days).size !== days.length) {
      return "repeatDays must contain unique weekday numbers from 0 through 6";
    }
  }
  return null;
}

/** Metadata for local/offline primitives. These entries describe the existing
 * client paths; they are intentionally never included in online plan schemas. */
const opaqueOutput = { type: "object", additionalProperties: true,
  description: "Local result is opaque to the online planner; no result references are available." } as const;
const object = (properties: Record<string, unknown> = {}) => ({ type: "object", additionalProperties: false, properties });
const text = { type: "string", minLength: 1, maxLength: 200 } as const;

export const LOCAL_ASSISTANT_CAPABILITIES = [
  { id: "tasks.resolve-title-clarification.offline", mode: "local-device", risk: "read", policy: "rank-candidates-and-require-explicit-selection", status: "implemented", inputSchema: object({ query: text }), outputSchema: opaqueOutput, limitations: ["Cached task candidates may be stale.", "Suggestions require explicit user selection and never execute a mutation."] },
  { id: "assistant.briefing.render.local", mode: "local-android-notification-template", risk: "read", policy: "explicit-user-template-and-account-scoped-cache", status: "partial", inputSchema: object({ template: { type: "string", enum: ["{TODAY_BRIEFING}"] } }), outputSchema: opaqueOutput, limitations: ["Expands only an explicitly inserted day-start notification template.", "Uses the signed-in account's cached task projection."] },
  { id: "assistant.sensitive-actions.refuse", mode: "client-and-server-guard", risk: "significant", policy: "deny-before-provider", status: "partial", inputSchema: object(), outputSchema: opaqueOutput, limitations: ["A guard, not an invocable action.", "No secure re-authenticated account/payment execution exists."] },
  { id: "assistant.navigation.open", mode: "local-ui", risk: "read", policy: "explicit-intent", status: "implemented", inputSchema: object({ destination: text }), outputSchema: opaqueOutput, limitations: ["Explicit destinations only; availability depends on the current layout."] },
  { id: "tasks.search.offline", mode: "local-device", risk: "read", policy: "explicit-intent", status: "implemented", inputSchema: object({ query: { type: "string", maxLength: 200 }, list: { type: "string", enum: ["all", "today", "tomorrow", "overdue", "backlog", "habits"] }, status: { type: "string", enum: ["open", "completed", "all"] }, tier: { type: "string", enum: ["S", "A", "B", "C"] }, category: { type: "string", enum: ["DEV", "ACADEMICS", "HEALTH", "LIFE"] }, sortBy: { type: "string", enum: ["priority", "deadline", "schedule", "title", "newest"] } }), outputSchema: opaqueOutput, limitations: ["Searches the currently cached local projection and returns at most eight matches."] },
  { id: "tasks.duplicate.offline", mode: "local-device", risk: "low", policy: "exact-unique-title-preflight-and-account-scoped-outbox", status: "implemented-bounded", inputSchema: object({ requests: { type: "array", minItems: 1, maxItems: 4, items: object({ title: text, destination: { type: "string", enum: ["BACKLOG", "DAILY", "WEEKLY"] } }) } }), outputSchema: opaqueOutput, limitations: ["Requires explicit named source tasks from the cached account projection.", "All requested copies are preflighted and queued as one local task-creation batch.", "Model-selected cross-domain steps are not available offline."] },
  { id: "tasks.edit-fields.offline", mode: "local-device", risk: "low", policy: "exact-title-version-bound-task-outbox", status: "implemented-bounded", inputSchema: object({ target: text, updates: object({ venue: { type: ["string", "null"], maxLength: 200 }, allocatedDuration: { type: ["integer", "null"], minimum: 1, maximum: 1440 }, frequency: { type: "integer", minimum: 1, maximum: 50 }, scheduledDate: { type: ["string", "null"], format: "date-time" }, deadlineTime: { type: ["string", "null"], format: "date-time" } }) }), outputSchema: opaqueOutput, limitations: ["Updates only manually editable fields through the account-scoped outbox.", "Scheduled-day edits apply only to DAILY tasks; cached task versions can be stale and are checked by the outbox adapter.", "The bounded local parser requires one explicitly named task and one direct field update."] },
  { id: "tasks.recommend-next.offline", mode: "local-device", risk: "read", policy: "account-scoped-cached-projection", status: "implemented", inputSchema: object(), outputSchema: opaqueOutput, limitations: ["Ranks cached open work; results can be stale and are advisory."] },
  { id: "productivity.summary.offline", mode: "local-device", risk: "read", policy: "account-scoped-cached-profile", status: "implemented", inputSchema: object(), outputSchema: opaqueOutput, limitations: ["Reports cached profile totals and labels them as last synced."] },
  { id: "schedule.list.weekday.offline", mode: "local-device", risk: "read", policy: "explicit-intent", status: "implemented", inputSchema: object({ weekday: { type: "integer", minimum: 0, maximum: 6 }, nextWeek: { type: "boolean" } }), outputSchema: opaqueOutput, limitations: ["Reads the cached projection; weekday language support is bounded."] },
  { id: "habits.create.offline", mode: "local-device", risk: "low", policy: "explicit-intent", status: "implemented", inputSchema: object({ title: text, list: { type: "string", enum: ["daily habit", "weekly habit"] }, repeatDays: { type: "string", maxLength: 20 } }), outputSchema: opaqueOutput, limitations: ["Creates a recurrence template through the local outbox; cached state can be stale."] },
  { id: "habits.repeat-days.update.offline", mode: "local-device", risk: "low", policy: "exact-task-match-and-explicit-days", status: "implemented", inputSchema: object({ target: text, repeatDays: { type: "string", minLength: 1, maxLength: 20 } }), outputSchema: opaqueOutput, limitations: ["Updates only an explicitly named existing weekly habit."] },
  { id: "habits.occurrence.skip.restore.offline", mode: "local-device", risk: "low", policy: "exact-task-match-and-scheduled-date-within-90-days", status: "implemented", inputSchema: object({ target: text, action: { type: "string", enum: ["skip", "restore"] }, occurrenceDate: { type: "string", format: "date" } }), outputSchema: opaqueOutput, limitations: ["Targets one scheduled weekly-habit occurrence and does not complete the habit."] },
  { id: "appearance.theme.select", mode: "local-ui", risk: "low", policy: "explicit-catalog-match", status: "implemented", inputSchema: object({ theme: text }), outputSchema: opaqueOutput, limitations: ["Requires an exact shipped theme name or ID and changes this device only."] },
  { id: "appearance.local-toggles", mode: "local-ui", risk: "low", policy: "explicit-single-action", status: "implemented", inputSchema: object({ setting: { type: "string", enum: ["wallpaper", "characterAnimations"] }, enabled: { type: "boolean" } }), outputSchema: opaqueOutput, limitations: ["Controls only local wallpaper visibility or character animation."] },
  { id: "sync.outbox.inspect", mode: "local-device workflow", risk: "read", policy: "explicit-intent", status: "implemented", inputSchema: object(), outputSchema: opaqueOutput, limitations: ["Reads at most eight conflict rows from the current device; exact identifiers are usable only through the same approved workflow."] },
  { id: "sync.conflict.resolve", mode: "local-device workflow", risk: "significant", policy: "explicit-workflow-approval", status: "implemented", inputSchema: object({ clientMutationId: { type: "string", minLength: 8, maxLength: 100 }, resolution: { type: "string", enum: ["keep_server", "force_local", "discard_rejected"] } }), outputSchema: opaqueOutput, limitations: ["Requires an exact ID from a prior conflict inspection and explicit choice; force-local may remain pending until server sync. Discarding a rejected change removes only its failed local outbox entry and does not claim server acceptance."] },
  { id: "assistant.sessions.sync", mode: "account-server-sync", risk: "significant", policy: "explicit-opt-in", status: "partial", inputSchema: object(), outputSchema: opaqueOutput, limitations: ["Optional authenticated sync; approval controls and task-choice buttons are not synchronized."] },
  { id: "schedule.timetable.document.extract", mode: "local-client", risk: "read", policy: "local-extraction", status: "implemented", inputSchema: object({ documentName: text }), outputSchema: opaqueOutput, limitations: ["Extracts locally supplied timetable content; never grants execution authority."] },
  { id: "assistant.audio.control", mode: "local-device", risk: "low", policy: "explicit-single-action", status: "partial", inputSchema: object({ command: { type: "string", enum: ["play", "pause", "next", "previous", "status", "volume", "seek", "shuffle", "repeat", "ambience"] }, value: { type: "string", maxLength: 200 } }), outputSchema: opaqueOutput, limitations: ["Offline controls use local state; shared provider controls use request-bound device receipts."] },
  { id: "assistant.focus.endCue", mode: "local-android", risk: "low", policy: "explicit-opt-in", status: "partial", inputSchema: object({ enabled: { type: "boolean" } }), outputSchema: opaqueOutput, limitations: ["One fixed Focus-end cue; Android permission and delivery are device-dependent."] },
  { id: "assistant.reminders.create", mode: "local-android", risk: "low", policy: "explicit", status: "partial", inputSchema: object({ title: text, scheduledAt: { type: "string", format: "date-time" }, timeZone: { type: "string", maxLength: 100 }, repeatDays: { type: "array", items: { type: "integer", minimum: 0, maximum: 6 } } }), outputSchema: opaqueOutput, limitations: ["Android native scheduling only; OS delivery is not proven by an app receipt."] },
  { id: "assistant.routines.manage", mode: "server", risk: "low", policy: "explicit-confirmation", status: "partial", inputSchema: object({ action: { type: "string", enum: ["draft", "save", "edit", "run"] }, name: text }), outputSchema: opaqueOutput, limitations: ["Routine writes and runs remain on their existing versioned server/UI confirmation paths."] },
  { id: "assistant.focus.timer.control", mode: "local-device", risk: "low", policy: "explicit-command", status: "partial", inputSchema: object({ command: { type: "string", enum: ["start", "pause", "resume", "stop", "reset", "status", "adjust"] }, minutes: { type: "integer", minimum: 1, maximum: 999 }, taskId: { type: "string", maxLength: 100 } }), outputSchema: opaqueOutput, limitations: ["Browser state is app-local; Android notification timing is OS-dependent."] },
  { id: "assistant.task-deadline.notifications.local", mode: "local-android-notifications", risk: "low", policy: "explicit-opt-in-and-device-permission", status: "implemented-device-reconciliation; delivery-unverified", inputSchema: object({ enabled: { type: "boolean" }, leadMinutes: { type: "array", items: { type: "integer", minimum: 0, maximum: 10080 } } }), outputSchema: opaqueOutput, limitations: ["Local reconciliation handles stable notification IDs; OS delivery and reboot recovery are unverified."] },
  { id: "assistant.contextual.suggestions.local", mode: "event-driven-local-notifications", risk: "read", policy: "explicit-opt-in-quiet-hours-dedupe-daily-cap", status: "implemented-bounded; delivery-unverified", inputSchema: object({ enabled: { type: "boolean" } }), outputSchema: opaqueOutput, limitations: ["Advisory only, event-driven, deduplicated and capped; cached state can be stale."] },
  { id: "assistant.interpretation.structured.offline", mode: "deterministic-local-intent-clauses", risk: "low", policy: "complete-understanding-and-exact-targets-required", status: "implemented-bounded-grammar", inputSchema: object({ request: { type: "string", maxLength: 4000 } }), outputSchema: opaqueOutput, limitations: ["Local bounded parser only; ambiguous, negated, unsupported or partially understood mutation compounds fail closed."] },
  { id: "assistant.workflow.continuation.cancel.local", mode: "local-device", risk: "low", policy: "explicit-exact-command", status: "implemented-foreground-exact-command", inputSchema: object({ requestId: { type: "string", minLength: 8, maxLength: 100 } }), outputSchema: opaqueOutput, limitations: ["Foreground active-session cancellation only; does not undo queued or admitted actions."] },
] as const;

export type LocalAssistantCapability = typeof LOCAL_ASSISTANT_CAPABILITIES[number];
