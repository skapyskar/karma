/** Ephemeral, per-conversation continuation handle. The token is never an
 * instruction or authority; the server alone interprets and consumes it. */
type Scope = { accountId: string; conversationId: string; epoch: number; requestId: string };
export type ClientClarification = Scope & { clarificationId: string; expiresAt: number; kind?: "scope-confirmation" };

export function readClientClarification(value: unknown, scope: Scope, now = Date.now()): ClientClarification | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const data = value as Record<string, unknown>;
  const expiresAt = typeof data.clarificationExpiresAt === "string" ? Date.parse(data.clarificationExpiresAt) : NaN;
  if (!/^[a-zA-Z0-9_-]{8,100}$/.test(scope.conversationId) ||
      typeof data.clarificationId !== "string" || !/^[a-f0-9]{64}$/.test(data.clarificationId) ||
      !Number.isFinite(expiresAt) || expiresAt <= now || expiresAt - now > 15 * 60_000) return null;
  return { ...scope, clarificationId: data.clarificationId, expiresAt,
    ...(data.clarificationKind === "scope-confirmation" && { kind: "scope-confirmation" as const }) };
}

export function consumeClientClarification(pending: ClientClarification | null, scope: Scope, now = Date.now()): string | undefined {
  // The caller clears its only reference before this pure comparison. A
  // recovered delivery or replay never restores a consumed token.
  return pending && pending.expiresAt > now && pending.accountId === scope.accountId &&
    pending.conversationId === scope.conversationId && pending.epoch === scope.epoch &&
    pending.requestId === scope.requestId ? pending.clarificationId : undefined;
}


/** An explicit visual confirmation is available only for the live, current
 * one-use scope handle. Never infer it from message prose or synced history. */
export function hasClientScopeConfirmation(pending: ClientClarification | null, scope: Scope, now = Date.now()): boolean {
  return pending?.kind === "scope-confirmation" && consumeClientClarification(pending, scope, now) !== undefined;
}
