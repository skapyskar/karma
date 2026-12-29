import { calendarDateKeyInTimeZone } from "../dates";

/** Literal duration/date evidence for explicit single-action requests. This is
 * not a workflow generator: the provider must still choose a registered tool. */
const digits = (text: string) => text.replace(/[०-९]/gu, digit => String(digit.charCodeAt(0) - 0x0966));
const tidy = (text: string) => digits(text.normalize("NFKC")).trim().replace(/[.!।]+$/u, "").trim();
const unsafe = /[?\r\n<>;]|\b(?:if|unless|when|after|then|and|or|not|never|agar|jab|mat|nahi|nahin|aur|phir)\b|(?:अगर|जब|मत|नहीं|और|फिर|बाद में|पहले|कभी)/iu;
const duration = /(\d{1,3})\s*(घंट(?:ा|े|ों)|मिनट|ghant(?:a|e)|minutes?|mins?|hours?|hrs?)/iu;
const minutesFrom = (count: string, unit: string) => Number(count) * (/^(?:घंट|ghant|hour|hr)/iu.test(unit) ? 60 : 1);
const validMinutes = (value: number) => Number.isSafeInteger(value) && value >= 1 && value <= 180;

/** Accept a whole, positive timer-start clause. A single location-only
 * preface (e.g. "I am at the gym") is context, not a task attachment. */
export function explicitLocalizedTimerMinutes(message: string): number | null {
  if (message.length > 400 || unsafe.test(message)) return null;
  let text = tidy(message).toLowerCase();
  text = text.replace(/^(?:मैं|मै)\s+अभी\s+[\p{L}\p{M}\s]{1,65}\s+(?:में|पर)\s+(?:आया हुआ|आई हुई|आ गया|आ गई|बैठा|बैठी)?\s*(?:हूँ|हूं|है)\s*[,।]\s*/u, "");
  text = text.replace(/^(?:प्लीज़|प्लीज|कृपया|please)\s+/iu, "");
  const hindi = /^(\d{1,3})\s*(घंट(?:ा|े|ों)|मिनट|ghant(?:a|e)|minutes?|mins?|hours?|hrs?)\s*(?:का|के लिए|ka|ke liye)\s*(?:टाइमर|फोकस(?: सेशन| टाइमर)?|timer|focus(?: session| timer)?)\s*(?:को\s+)?(?:चला दो|चला दीजिए|चालू कर दो|शुरू कर दो|शुरू कर दीजिए|chala do|shuru kar do|start karo|start kar do)$/iu.exec(text);
  const english = /^(?:start|begin|run)\s+(?:a\s+)?(\d{1,3})[- ]*(hours?|hrs?|minutes?|mins?)[- ]+(?:focus(?: session| timer)?|timer)$/i.exec(text);
  const match = hindi ?? (english && (/^(?:hour|hr)/i.test(english[2]) || /\s+timer$/i.test(text) && !/\bfocus\b/i.test(text)) ? english : null);
  if (!match) return null;
  const minutes = minutesFrom(match[1], match[2]);
  return validMinutes(minutes) ? minutes : null;
}

type Turn = { role: "user" | "assistant"; content: string };
/** Current explicit start confirmation plus adjacent user-authored duration.
 * Assistant prose identifies the question, never supplies authorization or
 * a duration. A generic yes, old history, or a changed duration cannot bind. */
export function confirmedLocalizedTimerMinutes(message: string, history: readonly Turn[]): number | null {
  if (message.length > 150 || unsafe.test(message)) return null;
  const current = tidy(message).toLowerCase();
  if (!/^(?:(?:जी\s+)?(?:हाँ|हां)\s*[, ]+)?(?:शुरू कर दो|चालू कर दो|शुरू कर दीजिए)\s+(?:फोकस(?: सेशन| टाइमर)?|टाइमर)(?:\s+को)?$/u.test(current) &&
      !/^(?:yes[, ]+)(?:start|begin)\s+(?:the\s+)?(?:focus(?: session| timer)?|timer)$/i.test(current)) return null;
  const question = history.at(-1), prior = history.at(-2);
  if (question?.role !== "assistant" || prior?.role !== "user" || question.content.length > 600 || !question.content.includes("?")) return null;
  const minutes = explicitLocalizedTimerMinutes(prior.content);
  if (minutes === null || !/(?:फोकस|टाइमर|\bfocus\b|\btimer\b)/iu.test(question.content) ||
      !/(?:पुष्टि|चाहते हैं|चाहती हैं|क्या आप|\bconfirm\b|\bwould you like\b|\bdo you want\b)/iu.test(question.content) ||
      /(?:कर दिया|हो गया|\bstarted\b|\balready running\b)/iu.test(question.content)) return null;
  const matches = [...digits(question.content).matchAll(new RegExp(duration.source, "giu"))];
  return matches.length > 0 && matches.every(match => minutesFrom(match[1], match[2]) === minutes) ? minutes : null;
}

export type LiteralTimedTask = { title: string; scheduledDate: string; startMinutes: number; endMinutes: number };
/** Explicit Hindi one-off task and same-day clock range. Only accept a complete
 * request with a named activity, positive future/ongoing wording, one task and
 * an unambiguous day part. Other forms continue through ordinary semantic discovery. */
export function explicitHindiTimedTask(message: string, now: Date, timeZone: string): LiteralTimedTask | null {
  if (message.length > 600 || unsafe.test(message) || /(?:था|थी|थे|बीता|पिछले|हर दिन|रोज़|रोज|साप्ताहिक|टियर|बैकलॉग)/u.test(message)) return null;
  const match = /^मुझे\s+(आज|कल)\s+([\p{L}\p{M}\p{N} .()_-]{1,100}?)\s+है\s+(सुबह|दोपहर|शाम|रात)(?:\s+को)?\s+(\d{1,2})(?::(\d{2}))?\s*(?:बजे\s*)?से\s+(\d{1,2})(?::(\d{2}))?\s*बजे\s*तक(?:\s+के लिए)?\s*[,।]?\s*(?:(?:प्लीज़|प्लीज|कृपया)\s+)?(?:उसका|इसका|इसके लिए)\s+(?:एक|1)\s+(?:टास्क|task)\s+(?:बना दीजिए|बना दो|बनाइए|बनाओ)$/iu.exec(tidy(message));
  if (!match) return null;
  const [, day, title, period, startHour, startMinute, endHour, endMinute] = match;
  // Day-part ranges must not cross noon/midnight implicitly. No invented date.
  const clock = (hour: string, minute: string | undefined) => {
    const h = Number(hour), m = Number(minute ?? 0);
    if (h < 1 || h > 12 || m < 0 || m > 59) return null;
    if (period === "सुबह" && h === 12 || period === "रात" && (h < 7 || h > 11) || period === "दोपहर" && h > 5 && h !== 12 || period === "शाम" && (h < 4 || h > 11)) return null;
    return (h % 12 + (period === "सुबह" ? 0 : 12)) * 60 + m;
  };
  const startMinutes = clock(startHour, startMinute), endMinutes = clock(endHour, endMinute);
  if (startMinutes === null || endMinutes === null || endMinutes <= startMinutes || !title.trim()) return null;
  try {
    const key = calendarDateKeyInTimeZone(now, timeZone);
    const date = new Date(`${key}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() + (day === "कल" ? 1 : 0));
    return { title: title.trim(), scheduledDate: date.toISOString().slice(0, 10), startMinutes, endMinutes };
  } catch { return null; }
}

export function literalTimedTaskMatches(input: Record<string, unknown>, evidence: LiteralTimedTask, timeZone: string): boolean {
  // Date-only tasks use canonical YYYY-MM-DD; slot instants must resolve to the
  // exact local clock and day. Do not accept deferred, missing or extra fields.
  if (Object.keys(input).some(key => !["title", "type", "scheduledDate", "plannedStartTime", "plannedEndTime"].includes(key)) ||
      input.title !== evidence.title || (input.type ?? "DAILY") !== "DAILY" || input.scheduledDate !== evidence.scheduledDate) return false;
  try {
    const day = evidence.scheduledDate;
    const localClock = (value: unknown) => {
      if (typeof value !== "string" || !/(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) return null;
      const instant = new Date(value);
      if (!Number.isFinite(instant.getTime()) || instant.getUTCSeconds() || instant.getUTCMilliseconds() || calendarDateKeyInTimeZone(instant, timeZone) !== day) return null;
      const parts = new Intl.DateTimeFormat("en-GB", {timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23"}).formatToParts(instant);
      return Number(parts.find(part => part.type === "hour")?.value) * 60 + Number(parts.find(part => part.type === "minute")?.value);
    };
    return localClock(input.plannedStartTime) === evidence.startMinutes && localClock(input.plannedEndTime) === evidence.endMinutes;
  } catch { return false; }
}
