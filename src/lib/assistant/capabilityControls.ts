import type { Prisma } from "../../../prisma/generated/client";
import { normalizeRoutineName } from "./routinePolicy";

export type RoutineStateRequest = { name: string; enabled: boolean };
export type ProactiveRuleStateRequest = { name: string; enabled: boolean };
export type ProactiveRuleDeleteRequest = { name: string };
export type ProactiveRuleUpdateRequest = { name: string };
export type RoutineDeleteRequest = { name: string };
export type RoutineUpdateRequest = { name: string; newName?: string };

/** Only an explicit, standalone, named toggle can authorize the immediate write.
 * Never inherit intent from prior messages, a classifier, or another model result. */
export function explicitRoutineStateRequest(message: string): RoutineStateRequest | null {
  if (message.length > 180 || /[\r\n;:!?]|\b(?:if|unless|after|before|when|and|then|or|not|never|except|all|every|both|tomorrow|tonight|today|later|until|agar|jab|mat|nahi|nahin|aur|phir)\b|(?:अगर|जब|मत|नहीं|और|फिर)/iu.test(message)) return null;
  const text = message.trim().replace(/\.$/, "");
  const english = text.match(/^(?:please\s+)?(enable|disable|turn on|turn off)\s+(?:(?:my|the)\s+)?routine\s+(?:called\s+|named\s+)?(.+)$/i);
  if (english) {
    const name = english[2].trim().replace(/^["“]|["”]$/g, "").trim();
    if (!normalizeRoutineName(name) || /^(?:it|this|that|them|routine|routines)$/i.test(name)) return null;
    return { name, enabled: /^(?:enable|turn on)$/i.test(english[1]) };
  }
  const hinglish = text.match(/^(?:please\s+)?(?:routine\s+)?(.+?)\s+ko\s+(chalu|chaalu|band)\s+kar\s+do$/i);
  const hindi = text.match(/^(?:(?:meri|mere|mera)\s+|(?:मेरी|मेरे|मेरा)\s+)?(?:(?:routine|रूटीन)\s+)?(.+?)\s+(?:(?:routine|रूटीन)\s+)?(?:ko|को\s+)?(चालू|बंद)\s+कर\s+दो$/iu);
  const match = hinglish ?? hindi;
  if (!match) return null;
  const state = hinglish ? match[2].toLocaleLowerCase("en-US") : match[2];
  const name = match[1].trim().replace(/^["“]|["”]$/g, "").replace(/\s+(?:routine|रूटीन)$/iu, "").trim();
  if (!normalizeRoutineName(name) || /^(?:it|this|that|them|routine|routines)$/i.test(name)) return null;
  return { name, enabled: /^(?:chalu|chaalu|चालू)$/iu.test(state) };
}

export function routineStateMatchesRequest(args: Record<string, unknown>, message: string): boolean {
  const request = explicitRoutineStateRequest(message);
  return !!request && normalizeRoutineName(args.name) === normalizeRoutineName(request.name) && args.enabled === request.enabled;
}

export function normalizeProactiveRuleName(value: unknown): string {
  return typeof value === "string" ? value.normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase("en-US") : "";
}

/** Admit only one explicit, standalone toggle of an exact saved rule name. */
export function explicitProactiveRuleStateRequest(message: string): ProactiveRuleStateRequest | null {
  if (message.length > 180 || /[\r\n;:!?]|\b(?:if|unless|after|before|when|and|then|or|not|never|except|all|every|both|tomorrow|tonight|today|later|until|agar|jab|mat|nahi|nahin|aur|phir)\b|(?:अगर|जब|मत|नहीं|और|फिर)/iu.test(message)) return null;
  const text = message.trim().replace(/\.$/, "");
  const english = text.match(/^(?:please\s+)?(enable|disable|turn on|turn off)\s+(?:(?:my|the)\s+)?(?:(?:(?:proactive|notification|assistant)\s+)?rules?\s+)(?:called\s+|named\s+)?(.+)$/i);
  if (english) {
    const name = english[2].trim().replace(/^['\"“]|['\"”]$/g, "").trim();
    if (!normalizeProactiveRuleName(name) || /^(?:it|this|that|them|rule|rules)$/i.test(name)) return null;
    return { name, enabled: /^(?:enable|turn on)$/i.test(english[1]) };
  }
  const stop = text.match(/^(?:please\s+)?stop reminding me about\s+(.+)$/i);
  if (stop) {
    const name = stop[1].trim().replace(/^['\"“]|['\"”]$/g, "").trim();
    return normalizeProactiveRuleName(name) ? { name, enabled: false } : null;
  }
  const hinglish = text.match(/^(?:please\s+)?(?:(?:rule|rules|notification|notifications)\s+)?(.+?)\s+ko\s+(chalu|chaalu|band)\s+kar\s+do$/i);
  const hindi = text.match(/^(?:(?:meri|mere|mera)\s+|(?:मेरी|मेरे|मेरा)\s+)?(?:(?:proactive|notification|assistant)\s+|(?:प्रोएक्टिव|नोटिफ़िकेशन|सहायक)\s+)?(.+?)\s+(?:(?:rule|नियम)\s+)?को\s+(चालू|बंद)\s+कर\s+दो$/iu);
  const match = hinglish ?? hindi;
  if (!match) return null;
  const state = hinglish ? match[2].toLocaleLowerCase("en-US") : match[2];
  const name = match[1].trim().replace(/^['\"“]|['\"”]$/g, "").replace(/\s+(?:rule|नियम)$/iu, "").trim();
  return normalizeProactiveRuleName(name) && !/^(?:it|this|that|them|rule|rules)$/i.test(name)
    ? { name, enabled: /^(?:chalu|chaalu|चालू)$/iu.test(state) } : null;
}

export function proactiveRuleStateMatchesRequest(args: Record<string, unknown>, message: string): boolean {
  const request = explicitProactiveRuleStateRequest(message);
  return !!request && normalizeProactiveRuleName(args.name) === normalizeProactiveRuleName(request.name) && args.enabled === request.enabled;
}

/** A delete request only authorizes an exact-name read-only preview; removal
 * remains behind the visible confirmation control and account/version check. */
export function explicitProactiveRuleDeleteRequest(message: string): ProactiveRuleDeleteRequest | null {
  if (message.length > 180 || /[\r\n;:!?]|\b(?:if|unless|after|before|when|and|then|or|not|never|except|all|every|both|tomorrow|tonight|today|later|until|agar|jab|mat|nahi|nahin|aur|phir)\b|(?:अगर|जब|मत|नहीं|और|फिर)/iu.test(message)) return null;
  const text = message.trim().replace(/[.]$/, "");
  const english = text.match(/^(?:please\s+)?(?:delete|remove)\s+(?:(?:my|the)\s+)?(?:(?:proactive|notification|assistant)\s+)?rules?\s+(?:called\s+|named\s+)?(.+)$/i);
  if (english) {
    const name = english[1].trim().replace(/^['\"“]|['\"”]$/g, "").trim();
    return normalizeProactiveRuleName(name) && !/^(?:it|this|that|them|rule|rules)$/i.test(name) ? { name } : null;
  }
  const hinglish = text.match(/^(?:please\s+)?(?:(?:notification|assistant)\s+)?(?:rule\s+)?(.+?)\s+ko\s+(?:delete|remove)\s+kar\s+do$/i);
  const hindi = text.match(/^(?:(?:meri|mere|mera)\s+|(?:मेरी|मेरे|मेरा)\s+)?(?:(?:notification|assistant)\s+|(?:नोटिफ़िकेशन|सहायक)\s+)?(?:rule\s+|नियम\s+)?(.+?)\s+(?:(?:rule\s+)?ko|को)\s+(?:delete|remove|डिलीट|हटा)\s+(?:kar\s+do|कर\s+दो)$/iu);
  const match = hinglish ?? hindi;
  if (!match) return null;
  const name = match[1].trim().replace(/^['\"“]|['\"”]$/g, "").replace(/\s+(?:rule|नियम)$/iu, "").trim();
  return normalizeProactiveRuleName(name) && !/^(?:it|this|that|them|rule|rules)$/iu.test(name) ? { name } : null;
}

export function proactiveRuleDeleteMatchesRequest(args: Record<string, unknown>, message: string): boolean {
  const request = explicitProactiveRuleDeleteRequest(message);
  return !!request && normalizeProactiveRuleName(args.name) === normalizeProactiveRuleName(request.name);
}

/** A standalone named edit request authorizes a visible preview only. The full
 * proposed definition is shown before the separate version-checked save. */
export function explicitProactiveRuleUpdateRequest(message: string): ProactiveRuleUpdateRequest | null {
  if (message.length > 180 || /[\r\n;:!?]|\b(?:if|unless|after|before|when|and|then|or|not|never|except|all|every|both|tomorrow|tonight|today|later|until|agar|jab|mat|nahi|nahin|aur|phir)\b|(?:अगर|जब|मत|नहीं|और|फिर)/iu.test(message)) return null;
  const text = message.trim().replace(/\.$/, "");
  const english = text.match(/^(?:please\s+)?(?:edit|update|change|modify)\s+(?:(?:my|the)\s+)?(?:(?:proactive|notification|assistant)\s+)?rules?\s+(?:called\s+|named\s+)?["“']([^"”']{2,80})["”']\s+.+$/i);
  const indic = text.match(/^(?:please\s+)?(?:(?:notification|assistant)\s+|(?:नोटिफ़िकेशन|सहायक)\s+)?(?:rule\s+|नियम\s+)?["“']([^"”']{2,80})["”']\s+(?:ko|को)\s+(?:update|edit|change|modify|badal|बदल|अपडेट|एडिट)\s+.+$/iu);
  const name = (english?.[1] ?? indic?.[1] ?? "").trim();
  return normalizeProactiveRuleName(name) && !/^(?:it|this|that|them|rule|rules|नियम)$/iu.test(name) ? { name } : null;
}

export function proactiveRuleUpdateMatchesRequest(args: Record<string, unknown>, message: string): boolean {
  const request = explicitProactiveRuleUpdateRequest(message);
  const updates = args.updates && typeof args.updates === "object" && !Array.isArray(args.updates)
    ? args.updates as Record<string, unknown> : null;
  return !!request && normalizeProactiveRuleName(args.name) === normalizeProactiveRuleName(request.name) &&
    !!updates && Object.keys(updates).length > 0;
}

export function updateProactiveRuleEnabledState(client: Pick<Prisma.TransactionClient, "assistantRule">,
  userId: string, snapshot: { id: string; version: number; enabled: boolean }, enabled: boolean) {
  return client.assistantRule.updateMany({ where: { id: snapshot.id, userId, version: snapshot.version,
    enabled: snapshot.enabled, deletedAt: null }, data: { enabled, version: { increment: 1 } } });
}

/** Routine deletion is destructive: admit only one explicit, standalone named request.
 * This parser authorizes a preview only; the mutation still needs the visible confirm button. */
export function explicitRoutineDeleteRequest(message: string): RoutineDeleteRequest | null {
  if (message.length > 180 || /[\r\n;:!?]|\b(?:if|unless|after|before|when|and|then|or|not|never|except|all|every|both|tomorrow|tonight|today|later|until|agar|jab|mat|nahi|nahin|aur|phir)\b|(?:अगर|जब|मत|नहीं|और|फिर)/iu.test(message)) return null;
  const text = message.trim().replace(/[.]$/, "");
  const english = text.match(/^(?:please\s+)?(?:delete|remove)\s+(?:(?:my|the)\s+)?routine\s+(?:called\s+|named\s+)?(.+)$/i);
  if (english) {
    const name = english[1].trim().replace(/^["“]|["”]$/g, "").trim();
    if (!normalizeRoutineName(name) || /^(?:it|this|that|them|routine|routines)$/i.test(name)) return null;
    return { name };
  }
  const hinglish = text.match(/^(?:please\s+)?(?:routine\s+)?(.+?)\s+ko\s+(?:delete|remove)\s+kar\s+do$/i);
  const hindi = text.match(/^(?:(?:meri|mere|mera)\s+|(?:मेरी|मेरे|मेरा)\s+)?(?:(?:routine|रूटीन)\s+)?(.+?)\s+(?:(?:routine|रूटीन)\s+)?(?:(?:ko|को)\s+)?(?:delete|remove|डिलीट|हटा)\s+(?:kar\s+do|कर\s+दो)$/iu);
  const match = hinglish ?? hindi;
  if (!match) return null;
  const name = match[1].trim().replace(/^["“]|["”]$/g, "").replace(/\s+(?:routine|रूटीन)$/iu, "").trim();
  if (!normalizeRoutineName(name) || /^(?:it|this|that|them|routine|routines)$/i.test(name)) return null;
  return { name };
}

export function routineDeleteMatchesRequest(args: Record<string, unknown>, message: string): boolean {
  const request = explicitRoutineDeleteRequest(message);
  return !!request && normalizeRoutineName(args.name) === normalizeRoutineName(request.name);
}

/** Accept only a standalone, explicitly named routine edit request. This admits a
 * proposal, never a write; the full versioned definition still needs UI approval. */
export function explicitRoutineUpdateRequest(message: string): RoutineUpdateRequest | null {
  if (message.length > 220 || /[\r\n;:!?]|\b(?:if|unless|after|before|when|and|then|or|not|never|except|all|every|both|tomorrow|tonight|today|later|until|agar|jab|mat|nahi|nahin|aur|phir)\b|(?:अगर|जब|मत|नहीं|और|फिर)/iu.test(message)) return null;
  const text = message.trim().replace(/[.]$/, "");
  const rename = text.match(/^(?:please\s+)?rename\s+(?:(?:my|the)\s+)?routine\s+["“]?(.+?)["”]?\s+to\s+["“]?(.+?)["”]?$/i)
    ?? text.match(/^(?:routine|रूटीन)\s+["“]?(.+?)["”]?\s+(?:ka\s+naam|का\s+नाम)\s+["“]?(.+?)["”]?\s+(?:kar\s+do|कर\s+दो)$/iu);
  if (rename) {
    const name = rename[1].trim(); const newName = rename[2].trim();
    if (normalizeRoutineName(name) && normalizeRoutineName(newName) && !/^(?:it|this|that|them)$/i.test(name)) return { name, newName };
    return null;
  }
  const english = text.match(/^(?:please\s+)?(?:edit|update|change)\s+(?:(?:my|the)\s+)?routine\s+(?:called\s+|named\s+)?(.+?)\s+(?:to|with|by)\s+.+$/i);
  if (english) {
    const name = english[1].trim().replace(/^['"“]|['"”]$/g, "").trim();
    if (normalizeRoutineName(name)) return { name };
  }
  const hinglish = text.match(/^(?:please\s+)?(?:routine\s+)?(.+?)\s+(?:routine\s+)?ko\s+(?:edit|update|change)\s+(?:karke|kar\s+ke)\s+.+$/i);
  const hindi = text.match(/^(?:(?:meri|mere|mera)\s+|(?:मेरी|मेरे|मेरा)\s+)?(?:(?:routine|रूटीन)\s+)?(.+?)\s+(?:(?:routine|रूटीन)\s+)?(?:ko|को)\s+(?:edit|update|change|बदल(?:ो|कर\s+दो)|बदल\s+दो)\s+.+$/iu);
  const match = hinglish ?? hindi;
  if (!match) return null;
  const name = match[1].trim().replace(/^['"“]|['"”]$/g, "").replace(/\s+(?:routine|रूटीन)$/iu, "").trim();
  return normalizeRoutineName(name) ? { name } : null;
}

export function routineUpdateMatchesRequest(args: Record<string, unknown>, message: string): boolean {
  const request = explicitRoutineUpdateRequest(message);
  return !!request && normalizeRoutineName(args.name) === normalizeRoutineName(request.name) &&
    (!request.newName || (args.newName === request.newName && args.steps === undefined));
}

/** Compare the complete state snapshot before the toggle. A definition update,
 * deletion or concurrent toggle invalidates this operation. No routine is run. */
export function updateRoutineEnabledState(client: Pick<Prisma.TransactionClient, "assistantRoutine">,
  userId: string, snapshot: { id: string; version: number; enabled: boolean }, enabled: boolean) {
  return client.assistantRoutine.updateMany({ where: { id: snapshot.id, userId, version: snapshot.version,
    enabled: snapshot.enabled, deletedAt: null }, data: { enabled } });
}

export { reminderCancelPreview } from "./reminderCancelPreview";
