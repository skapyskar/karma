import type { DiagnosticCursor } from "../voice/diagnosticCopy";
import { Capacitor, registerPlugin, type PluginListenerHandle } from "@capacitor/core";

type Message = { role: string; text: string; approvals?: Array<{ approvalId: string; applied?: boolean; stale?: boolean; changes?: Array<{ kind: string; title: string; input?: Record<string, unknown>; count?: number }> }> };
export function notificationSnapshot(messages: readonly Message[], state: string, conversationId = "") {
  const last = messages.at(-1);
  const pending = last?.role === "assistant" ? last.approvals?.filter(action => !action.applied && !action.stale) ?? [] : [];
  const lines = messages.filter(message => message.role === "user" || message.role === "assistant").slice(-2)
    .map(message => `${message.role === "user" ? "You" : "Skar"}: ${message.text}`.slice(0, 1200));
  const changes = pending.length === 1 ? pending[0].changes ?? [] : [];
  const scalar = (value: unknown): boolean => value === null || ["string", "number", "boolean"].includes(typeof value)
    || Array.isArray(value) && value.every(item => ["string", "number", "boolean"].includes(typeof item));
  const completePreview = changes.length > 0 && changes.every(change => change.title &&
    Object.values(change.input ?? {}).every(scalar));
  const preview = changes.map(change => `${change.kind.replaceAll("_", " ")}: ${change.title}${change.count ? ` (${change.count})` : ""}` +
    Object.entries(change.input ?? {}).filter(([key]) => !/(^id$|Id$|Ids$)/.test(key))
      .map(([key, value]) => ` · ${key.replace(/([a-z])([A-Z])/g, "$1 $2")}: ${Array.isArray(value) ? value.join(", ") : String(value)}`).join("")).join("\n");
  const lastLine = lines.at(-1) ?? "";
  const fits = lastLine.length + preview.length + 2 <= 1200;
  if (preview && lines.length) lines[lines.length - 1] = `${lastLine}\n${preview}`.slice(0, 1200);
  // Change identity includes pending proposal IDs; it is never an execution credential.
  const identity = JSON.stringify([conversationId, messages.length, lines, state, pending.map(action => action.approvalId)]);
  // Idle countdown follows message activity, not sync/status-only re-renders.
  const activityRevision = JSON.stringify([conversationId, messages.length, lines]);
  return { messages: lines, state, canApprove: state !== "thinking" && pending.length === 1 && completePreview && fits, revision: identity, activityRevision };
}
export type NotificationAction = { kind: "reply" | "approve" | "cancel" | "wake" | "wake-ready" | "visibility"; visible?: boolean; text?: string; revision?: string;
  scope?: string; command?: string; confidence?: number; correlationId?: string; actionId?: string; expiresAt?: number };
export type NativeDiagnosticEvent = { at: number; event: string; sequence: number; elapsedMs?: number; processId?: string };
export type NativeDiagnosticStatus = { runtimeAttached: boolean; wakeServiceActive: boolean; wakeEnabled: boolean;
  assistantRoleSelected: boolean; deviceLocked: boolean; notificationsAllowed: boolean; conversationVisible: boolean; conversationEnabled: boolean;
  followUpEnabled?: boolean; alwaysRecite?: boolean; backgroundReadActive?: boolean; speechServiceAttached?: boolean; speechOwner?: "none" | "ui" | "service"; speechBusy?: boolean };
export type NotificationOwner = { accountId: string; sessionNonce: string };
const plugin = registerPlugin<{
  configure(owner: NotificationOwner & { diagnosticsEnabled: boolean; followUpEnabled: boolean }): Promise<{ scope: string; visible: boolean; conversationEnabled: boolean; followUpEnabled?: boolean; alwaysRecite?: boolean }>;
  setVoicePreference(options: NotificationOwner & { name: "followUp" | "alwaysRecite"; enabled: boolean }): Promise<{ enabled: boolean }>;
  diagnostics(options: NotificationOwner & { operation: "read" | "consent" | "clear"; enabled?: boolean }): Promise<{ events: NativeDiagnosticEvent[]; status: NativeDiagnosticStatus; journal: DiagnosticCursor | null }>;
  setConversationPreference(options: NotificationOwner & { enabled: boolean }): Promise<{ enabled: boolean; visible: boolean }>;
  hideConversation(owner: NotificationOwner): Promise<void>;
  update(options: NotificationOwner & ReturnType<typeof notificationSnapshot>): Promise<void>;
  open(owner: NotificationOwner): Promise<void>;
  close(owner: NotificationOwner): Promise<void>;
  claimAction(options: NotificationOwner & { actionId: string; kind: string; accept: boolean }): Promise<{ accepted: boolean }>;
  rejectClaim(options: NotificationOwner & { actionId: string }): Promise<void>;
  addListener(event: "action", callback: (event: NotificationAction) => void): Promise<PluginListenerHandle>;
}>("KarmaAssistantNotification");
export const supportsAssistantNotification = () => Capacitor.getPlatform() === "android";
// Capacitor proxies do not enumerate methods, so expose each explicitly.
export const notificationBridge = {
  configure: (owner: NotificationOwner, diagnosticsEnabled: boolean, followUpEnabled = true) => plugin.configure({ ...owner, diagnosticsEnabled, followUpEnabled }),
  setVoicePreference: (owner: NotificationOwner, name: "followUp" | "alwaysRecite", enabled: boolean) => plugin.setVoicePreference({ ...owner, name, enabled }),
  diagnostics: (owner: NotificationOwner, operation: "read" | "consent" | "clear", enabled?: boolean) => plugin.diagnostics({ ...owner, operation, enabled }),
  setConversationPreference: (owner: NotificationOwner, enabled: boolean) => plugin.setConversationPreference({ ...owner, enabled }),
  hideConversation: (owner: NotificationOwner) => plugin.hideConversation(owner),
  update: (owner: NotificationOwner, snapshot: ReturnType<typeof notificationSnapshot>) => plugin.update({ ...owner, ...snapshot }),
  open: (owner: NotificationOwner) => plugin.open(owner),
  close: (owner: NotificationOwner) => plugin.close(owner),
  claimAction: (owner: NotificationOwner, actionId: string, kind: string, accept: boolean) => plugin.claimAction({ ...owner, actionId, kind, accept }),
  rejectClaim: (owner: NotificationOwner, actionId: string) => plugin.rejectClaim({ ...owner, actionId }),
  listen: (callback: (event: NotificationAction) => void) => plugin.addListener("action", callback),
};
