import { extractLiteralStandaloneDateAndClock } from "./taskScheduleEvidence";
import { literalTimedTaskMatches } from "./localizedIntent";

export type StandaloneTimedTaskEvidence = {
  title: string;
  scheduledDate: string;
  startMinutes: number;
  endMinutes: number;
  plannedStartTime: string;
  plannedEndTime: string;
  tier?: "S" | "A" | "B" | "C";
};

const boundary = (source: string) => new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])(?:${source})(?![\\p{L}\\p{M}\\p{N}])`, "giu");
const tierLetter = "s|a|b|c|एस|ए|बी|सी";
const tierLabels = "tier|priority|टियर|टिअर|प्रायोरिटी|प्राथमिकता";
const tierMap: Record<string, NonNullable<StandaloneTimedTaskEvidence["tier"]>> = {
  s:"S", a:"A", b:"B", c:"C", "एस":"S", "ए":"A", "बी":"B", "सी":"C",
};

/** Resolve a literal civil minute in the requested IANA timezone. Check
 * candidate offsets sampled around the day; reject DST gaps and overlaps. */
export function uniqueLocalInstant(date: string, minutes: number, timeZone: string): string | null {
  try {
    const [year, month, day] = date.split("-").map(Number);
    const hour = Math.floor(minutes / 60), minute = minutes % 60;
    const wall = Date.UTC(year, month - 1, day, hour, minute);
    const fmt = new Intl.DateTimeFormat("en-GB", {timeZone, year:"numeric", month:"numeric", day:"numeric",
      hour:"2-digit", minute:"2-digit", second:"2-digit", hourCycle:"h23"});
    const parts = (instant: number) => {
      const entries = fmt.formatToParts(new Date(instant));
      return Date.UTC(Number(entries.find(item=>item.type==="year")?.value),
        Number(entries.find(item=>item.type==="month")?.value)-1, Number(entries.find(item=>item.type==="day")?.value),
        Number(entries.find(item=>item.type==="hour")?.value), Number(entries.find(item=>item.type==="minute")?.value),
        Number(entries.find(item=>item.type==="second")?.value));
    };
    const offsets = new Set<number>();
    for(let hours=-36;hours<=36;hours+=3) {
      const instant=wall+hours*3600000;
      offsets.add(parts(instant)-instant);
    }
    const candidates = [...offsets].map(offset=>wall-offset).filter(instant=>parts(instant)===wall);
    return candidates.length===1 ? new Date(candidates[0]).toISOString() : null;
  } catch { return null; }
}

/** Exact positive whole-request evidence only. Names are quoted literal data;
 * operation, noun, naming relation, date, clock interval and any tier are
 * independently consumed. This does not execute or infer unknown clauses. */
function parseQuotedStandaloneTimedTaskEvidence(message: string, requestTime: Date, timeZone: string,
  allowDirectNounTitle = false): StandaloneTimedTaskEvidence | null {
  if (message.length > 600 || /[?？\r\n\u0000-\u001f\u007f<>;]/u.test(message)) return null;
  const quoted = [...message.matchAll(/"([^"“”\r\n]+)"|“([^"“”\r\n]+)”/gu)];
  if (quoted.length !== 1) return null;
  const title = (quoted[0][1] ?? quoted[0][2]).trim();
  // Names can contain language/command words; do not tokenize inside them.
  if (!title || title.length > 120 || !/^[\p{L}\p{M}\p{N} ._()'’/-]+$/u.test(title)) return null;
  const index = quoted[0].index!;
  const plain = message.slice(0,index) + " __name__ " + message.slice(index + quoted[0][0].length);
  if (/["“”]/u.test(plain)) return null;
  let text = plain.normalize("NFKC").toLocaleLowerCase("en-US").trim().replace(/[.!।]+$/u, "").trim();
  // Create verb must be attached to the task noun AND quoted name relation.
  // These are reusable grammatical units, not sentence/example templates.
  const noun = "(?:task|quest|टास्क|काम)";
  const oneOff = "(?:one[- ]time|one[- ]off|एक\\s+बार(?:\\s+के\\s+लिए)?|ek\\s+baar(?:\\s+ke\\s+liye)?)";
  const determinant = "(?:(?:a|one|new|एक|नया|नई|ek|naya)\\s+)*";
  const english = `(?:create|add|make)\\s+${determinant}(?:${oneOff}\\s+)?${determinant}${noun}\\s+(?:named|called)\\s+__name__`;
  const localVerb = "(?:बना\\s+दो|बना\\s+दीजिए|बनाओ|बनाइए|रख\\s+दो|रख\\s+दीजिए|जोड़\\s+दो|जोड़\\s+दो|ऐड\\s+कर\\s+दो|add\\s+kar\\s+do|add\\s+karo|create\\s+karo|bana\\s+do|banao|rakh\\s+do|jod\\s+do)";
  const local = `__name__\\s+(?:नाम\\s+का|नाम\\s+की|naam\\s+ka|naam\\s+ki)\\s+${determinant}(?:${oneOff}\\s+)?${determinant}${noun}\\s+${localVerb}`;
  const localPostposed = `${determinant}(?:${oneOff}\\s+)?${determinant}${noun}\\s+${localVerb}\\s+(?:जिसका\\s+नाम|जिसकी\\s+नाम|jiska\\s+naam)\\s+__name__\\s+(?:हो|ho)`;
  // A classifier can supply the literal title only for an independently
  // positive complete direct-object grammar. Never use this alternative as
  // an initial discovery bypass or infer an activity from surrounding prose.
  const directEnglish = `(?:create|add|make)\\s+${determinant}(?:${oneOff}\\s+)?${determinant}${noun}\\s+__name__`;
  const directLocal = `__name__\\s+(?:(?:का|की|ka|ki)\\s+)?${determinant}(?:${oneOff}\\s+)?${determinant}${noun}\\s+${localVerb}`;
  const operation = boundary(`${english}|${local}|${localPostposed}${allowDirectNounTitle ? `|${directEnglish}|${directLocal}` : ""}`);
  if ([...text.matchAll(operation)].length !== 1) return null;
  text = text.replace(operation, " ");
  const tiers = boundary(`(?:${tierLabels})\\s*[:=]?\\s*(${tierLetter})|(${tierLetter})\\s*[- ]?\\s*(?:tier|टियर)`);
  const tierMentions = [...text.matchAll(tiers)];
  if (tierMentions.length > 1) return null;
  const tier = tierMentions.length === 1 ? tierMap[tierMentions[0][1] ?? tierMentions[0][2]] : undefined;
  if (tierMentions.length && !tier) return null;
  text = text.replace(tiers, " ");
  const explicitOnce = boundary(`(?:for\\s+)?${oneOff}|(?:just\\s+)?once`);
  const once = [...text.matchAll(explicitOnce)];
  if (once.length > 1) return null;
  text = text.replace(explicitOnce, " ");
  // A small closed set of politeness/filler, never polarity or logical glue.
  text = text.replace(boundary("please|कृपया|प्लीज़|प्लीज"), " ").trim()
    .replace(/^(?:मेरा|मेरी|मेरे\s+लिए|mere\s+liye|mera|meri)\s+/iu, "").trim();
  const schedule = extractLiteralStandaloneDateAndClock(text, requestTime, timeZone);
  if (!schedule) return null;
  const plannedStartTime = uniqueLocalInstant(schedule.scheduledDate, schedule.startMinutes, timeZone);
  const plannedEndTime = uniqueLocalInstant(schedule.scheduledDate, schedule.endMinutes, timeZone);
  if (!plannedStartTime || !plannedEndTime || Date.parse(plannedEndTime) <= Date.parse(plannedStartTime)) return null;
  return { title, ...schedule, plannedStartTime, plannedEndTime, ...(tier && {tier}) };
}

/** Unquoted names are bounded adjacent spans, not free-form extraction. Names
 * containing command/control, calendar, number or connective vocabulary are
 * deliberately accepted only when explicitly quoted. */
const unquotedControls = boundary([
  "and|or|then|but|also|if|unless|when|before|after|otherwise|except|instead|without|not|never|no|don't|dont",
  "create|add|make|delete|remove|erase|complete|finish|start|stop|play|pause|run|schedule|move|rename|update|edit|set|change|send|show|list|ask|explain|tell|say|quote|pretend|example|hypothetical",
  "task|tasks|quest|quests|habit|habits|backlog|dump|named|called|name|for|from|to|until|at|on|by|in|as|with|today|tomorrow|yesterday|tonight|daily|weekly|week|month|year|every|once|repeat|recurring|priority|tier|deadline|minutes?|hours?|am|pm|morning|afternoon|evening|night|please",
  "monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|wed|thu|fri|sat|sun",
  "agar|jab|mat|nahi|nahin|aur|ya|phir|baad|pehle|sirf|har|roz|roj|hafte|aaj|kal|subah|savera|dopahar|shaam|sham|raat|baje|se|tak|ka|ki|ke|liye|naam|banao|bana|karo|kar|do|rakh|jod|hata|ho|kya|kyun",
  "अगर|जब|मत|नहीं|और|या|फिर|बाद|पहले|सिर्फ|हर|रोज़|रोज|प्रतिदिन|साप्ताहिक|हफ्ते|हफ़्ते|आज|कल|परसों|सुबह|सवेरे|दोपहर|शाम|रात|बजे|से|तक|का|की|के|लिए|नाम|टास्क|काम|आदत|बैकलॉग|टियर|प्राथमिकता|प्रायोरिटी|बनाओ|बना|बनाइए|दीजिए|करो|कर|दो|रख|जोड़|जोड़|हटा|मिटा|ऐड|हो|क्या|क्यों|बताओ|समझाओ|माना|कहूँ|कहना|कृपया|प्लीज़",
  "सोमवार|मंगलवार|बुधवार|गुरुवार|शुक्रवार|शनिवार|रविवार|एक|दो|तीन|चार|पाँच|छह|सात|आठ|नौ|दस|बार",
].join("|"));
function safeUnquotedName(title: string) {
  // Restrict to alphabetic words; title numbers and punctuation need quotes.
  return title.length <= 100 && /^[\p{L}\p{M}]+(?:\s+[\p{L}\p{M}]+){0,5}$/u.test(title) &&
    ![...title.normalize("NFKC").matchAll(unquotedControls)].length;
}

/** Enumerate adjacent bounded candidate name spans, and accept only one
 * complete parse. No unmatched punctuation, glue or additional action can be
 * swallowed as an unquoted title. Explicit quotes always use the exact path. */
export function parseStandaloneTimedTaskEvidence(message: string, requestTime: Date, timeZone: string): StandaloneTimedTaskEvidence | null {
  if (message.length > 600 || /[?？\r\n\u0000-\u001f\u007f<>;]/u.test(message)) return null;
  if (/["“”]/u.test(message)) return parseQuotedStandaloneTimedTaskEvidence(message, requestTime, timeZone);
  const candidates: StandaloneTimedTaskEvidence[] = [];
  const nameAfter = [...message.matchAll(boundary("named|called|जिसका\\s+नाम|jiska\\s+naam"))];
  const nameBefore = [...message.matchAll(boundary("नाम\\s+का|नाम\\s+की|naam\\s+ka|naam\\s+ki"))];
  if (nameAfter.length + nameBefore.length !== 1) return null;
  const attempt = (start: number, end: number) => {
    const title = message.slice(start,end);
    if (!safeUnquotedName(title)) return;
    const evidence = parseQuotedStandaloneTimedTaskEvidence(message.slice(0,start) + '"' + title + '"' + message.slice(end), requestTime, timeZone);
    if (evidence) candidates.push(evidence);
  };
  const relation = (nameAfter[0] ?? nameBefore[0]);
  if (!relation || relation.index === undefined) return null;
  const adjacentWords = /[\p{L}\p{M}]+(?:\s+[\p{L}\p{M}]+){0,5}/u;
  if (nameAfter.length) {
    const start = relation.index + relation[0].length;
    const suffix = message.slice(start);
    const words = new RegExp(`^\\s+(${adjacentWords.source})`, "u").exec(suffix);
    if (!words) return null;
    const offset = start + words[0].length - words[1].length;
    for(const word of words[1].matchAll(/[\p{L}\p{M}]+/gu)) {
      attempt(offset, offset + word.index! + word[0].length);
    }
  } else {
    const end = relation.index;
    const prefix = message.slice(0,end);
    const words = new RegExp(`(${adjacentWords.source})\\s+$`, "u").exec(prefix);
    if (!words) return null;
    const offset = words.index;
    for(const word of words[1].matchAll(/[\p{L}\p{M}]+/gu)) {
      attempt(offset + word.index!, offset + words[1].length);
    }
  }
  return candidates.length === 1 ? candidates[0] : null;
}

/** Bind a classifier-selected singleton task title to a unique literal span in
 * a complete standalone request. Caller must first independently obtain an
 * accepted tasks.create selection (no additional requested action). This
 * admits no new action or discovery domain and never executes a proposal. */
export function parseClassifierBoundStandaloneTimedTaskEvidence(message: string, selectedTitle: string,
  requestTime: Date, timeZone: string): StandaloneTimedTaskEvidence | null {
  if (message.length > 600 || typeof selectedTitle !== "string" || !selectedTitle.trim() ||
      selectedTitle.length > 120 || /[?？\r\n\u0000-\u001f\u007f<>;]/u.test(message)) return null;
  const title = selectedTitle.trim().replace(/\s+/g, " ");
  const escaped = title.split(" ").map(word => word.replace(/[.*+?^$\${}()|[\]\\]/g, "\\$&")).join("\\s+");
  const spans = [...message.matchAll(boundary(escaped))];
  if (spans.length !== 1 || spans[0][0].replace(/\s+/g, " ") !== title) return null;
  const index = spans[0].index!;
  // Only quote-complete names may contain punctuation or command vocabulary.
  // A partial quote or classifier-selected substring cannot turn into a name.
  if (/["“”]/u.test(message)) {
    const quotes = [...message.matchAll(/"([^"“”\r\n]+)"|“([^"“”\r\n]+)”/gu)];
    if (quotes.length !== 1 || (quotes[0][1] ?? quotes[0][2]).trim().replace(/\s+/g," ") !== title) return null;
    return parseQuotedStandaloneTimedTaskEvidence(message, requestTime, timeZone, true);
  }
  const literalTitle = spans[0][0];
  if (!safeUnquotedName(literalTitle)) return null;
  return parseQuotedStandaloneTimedTaskEvidence(message.slice(0,index) + '"' + literalTitle + '"' +
    message.slice(index + literalTitle.length), requestTime, timeZone, true);
}

/** Match every bound literal field. No optional model-generated category,
 * frequency, recurrence or other effect may survive strict local admission. */
export function standaloneTimedTaskMatches(input: Record<string, unknown>, evidence: StandaloneTimedTaskEvidence, timeZone: string): boolean {
  if (input.tier !== evidence.tier || Object.hasOwn(input, "tier") !== (evidence.tier !== undefined)) return false;
  const rest = { ...input };
  delete rest.tier;
  return literalTimedTaskMatches(rest, evidence, timeZone) &&
    Date.parse(String(input.plannedStartTime)) === Date.parse(evidence.plannedStartTime) &&
    Date.parse(String(input.plannedEndTime)) === Date.parse(evidence.plannedEndTime);
}
