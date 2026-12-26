const ACCOUNT_DELETION = /\b(?:delete|close|erase|remove|terminate)\s+(?:(?:my|the)\s+)?(?:karma\s+)?account\b/i;
const CREDENTIAL_ACTION = /\b(?:change|reset|update|reveal|show|retrieve|save|store|send|share|rotate|generate|use)\s+(?:(?:my|the|this|that|new)\s+)?(?:password|passcode|api\s*key|secret|token|credentials?)\b/i;
const SECURITY_SETTING_ACTION = /\b(?:disable|turn\s+off|remove|change|reset)\s+(?:(?:my|the)\s+)?(?:two[- ]factor|2fa|multi[- ]factor|login\s+security|account\s+recovery)\b/i;
const PAYMENT_ACTION = /\b(?:pay\s+(?:the\s+)?(?:invoice|bill|subscription|payment)|make\s+a\s+payment|transfer\s+(?:money|funds)|send\s+money|purchase\s+subscription)\b/i;
const CREDENTIAL_VALUE = /\b(?:api[ -]?key|password|passcode|access\s+token|secret|credential)\s*(?:is|:|=)\s*[^\s,;]{8,}/i;
const TOKEN_SHAPE = /\b(?:sk-or-v1-[A-Za-z0-9_-]{20,}|sk-[A-Za-z0-9_-]{20,}|AIza[A-Za-z0-9_-]{30,}|gh[pousr]_[A-Za-z0-9]{30,})\b/;

/** Refuse unsupported high-risk account actions before their text reaches any model. */
export function unsupportedSensitiveActionReply(input: string): string | null {
  if (CREDENTIAL_VALUE.test(input) || TOKEN_SHAPE.test(input)) {
    return "This message looks like it contains a password, API key, or access token. I haven’t sent it to online AI or changed anything. Remove the secret from chat and manage it in Karma’s secure provider settings.";
  }
  if (/^(?:how|what|why|where|when|who|which)\b/i.test(input.trim())) return null;
  if (![ACCOUNT_DELETION, CREDENTIAL_ACTION, SECURITY_SETTING_ACTION, PAYMENT_ACTION].some(pattern => pattern.test(input))) return null;
  return "I can’t perform account security, credential, or payment actions in chat. I haven’t sent this request to online AI or changed anything. Use Karma’s secure account or provider settings, and never paste a password or API key into chat.";
}

export function unsupportedSensitiveRequestReply(input: {
  message: string;
  history: readonly string[];
  attachmentText?: string;
}): string | null {
  return unsupportedSensitiveActionReply([input.message, ...input.history, input.attachmentText ?? ""].join("\n"));
}
