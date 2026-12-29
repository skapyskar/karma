/** Read-only, bounded presentation of already-authorized successful scoped results.
 * Not an intent classifier, semantic reviewer, or substitute for executing a read.
 * Only the explicitly projected fields below may reach the deterministic reply. */
export interface CompletedScopedRead { capabilityId: string; result: unknown; input?: unknown }
interface RenderOptions { timeZone?: string; languageCode?: string }
type Obj = Record<string, unknown>;
const MAX_REPLY = 6000;
const MAX_ROWS = 20;
const obj = (v: unknown): Obj | null => v !== null && typeof v === "object" && !Array.isArray(v) ? v as Obj : null;
const int = (v: unknown): v is number => Number.isSafeInteger(v) && Number(v) >= 0;
const oneOf = (v: unknown, options: readonly string[]): v is string => typeof v === "string" && options.includes(v);
// Never reinterpret saved titles as headings, executable markdown, or extra rows.
// Reject unusual presentation delimiters rather than altering the exact title.
const plain = (v: unknown, max = 200): v is string => typeof v === "string" && v.length > 0 && v.length <= max &&
  v.trim().length > 0 && !/(?:https?:\/\/|www\.|\]\()/i.test(v) && !/[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069`<>]|\*\*/u.test(v);
function date(v: unknown): Date | null {
  if (!(v instanceof Date) && (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z)?$/.test(v))) return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isFinite(d.getTime()) && (typeof v !== "string" || d.toISOString().slice(0, 10) === v.slice(0, 10)) ? d : null;
}
const day = (v: unknown) => date(v)?.toISOString().slice(0, 10) ?? null;
function localTime(v: unknown, timeZone?: string) {
  const d = date(v);
  if (!d || !timeZone || !plain(timeZone, 80)) return null;
  try { return new Intl.DateTimeFormat("en-GB", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d); }
  catch { return null; }
}
const TIERS = ["S", "A", "B", "C"];
const TYPES = ["DAILY", "WEEKLY", "BACKLOG"];
const LISTS = ["all", "today", "tomorrow", "overdue", "backlog", "habits", "daily"];
const STATUSES = ["all", "open", "completed"];
const CATEGORIES = ["DEV", "ACADEMICS", "HEALTH", "LIFE"];
function labels(options: RenderOptions) {
  const hi = /^hi(?:-|$)/i.test(options.languageCode ?? "");
  return (english: string, hindi: string) => hi ? hindi : english;
}
type Label = ReturnType<typeof labels>;
function scopeLabel(input: unknown, t: Label): string {
  const row = obj(input);
  if (!row) return "";
  const parts = [oneOf(row.list, LISTS) ? `${t("List", "सूची")}: ${row.list}` : "",
    oneOf(row.status, STATUSES) ? `${t("Status", "स्थिति")}: ${row.status}` : "",
    oneOf(row.tier, TIERS) ? `${t("Tier", "टियर")}: ${row.tier}` : "",
    oneOf(row.category, CATEGORIES) ? `${t("Category", "श्रेणी")}: ${row.category}` : "",
    day(row.date) ? `${t("Date", "तारीख")}: ${day(row.date)}` : ""];
  return parts.filter(Boolean).join("; ");
}
function taskLine(row: Obj, options: RenderOptions, t: Label, details = false): string | null {
  if (!plain(row.title) || row.titleTruncated === true || !oneOf(row.type, TYPES) || !oneOf(row.tier, TIERS) || typeof row.isCompleted !== "boolean") return null;
  const facts = [row.type, `${t("Tier", "टियर")} ${row.tier}`, row.isCompleted ? t("Completed", "पूरा") : row.isSkipped === true ? t("Skipped", "छोड़ा गया") : t("Open", "बाकी")];
  if (oneOf(row.category, CATEGORIES)) facts.push(row.category);
  const scheduledDay = day(row.occurrenceDate ?? row.scheduledDate);
  if (scheduledDay) facts.push(`${row.virtualHabitOccurrence === true ? t("Habit occurrence", "आदत का दिन") : t("Scheduled", "निर्धारित")}: ${scheduledDay}`);
  else if (details && row.scheduledDate === null && row.type !== "WEEKLY") facts.push(t("No saved scheduled date", "कोई सहेजी गई नियत तारीख नहीं"));
  if (row.type === "WEEKLY" && typeof row.repeatDays === "string" && /^[0-6](?:,[0-6]){0,6}$/.test(row.repeatDays)) {
    const shortDays = [t("Sun", "रवि"), t("Mon", "सोम"), t("Tue", "मंगल"), t("Wed", "बुध"), t("Thu", "गुरु"), t("Fri", "शुक्र"), t("Sat", "शनि")];
    facts.push(`${t("Repeats", "दोहराव")}: ${row.repeatDays.split(",").map(v => shortDays[Number(v)]).join(", ")}`);
  }
  const start = localTime(row.plannedStartTime, options.timeZone), end = localTime(row.plannedEndTime, options.timeZone);
  if (start && end) facts.push(`${t("Saved time", "समय")}: ${start} – ${end} (${options.timeZone})`);
  if (day(row.deadline)) facts.push(`${t("Deadline", "अंतिम तारीख")}: ${day(row.deadline)}`);
  if (details && plain(row.venue) && row.venueTruncated !== true) facts.push(`${t("Venue", "स्थान")}: ${row.venue}`);
  if (details && int(row.allocatedDuration)) facts.push(`${t("Minutes", "मिनट")}: ${row.allocatedDuration}`);
  if (details && int(row.frequency) && int(row.completedFrequency)) facts.push(`${t("Progress", "प्रगति")}: ${row.completedFrequency}/${row.frequency}`);
  return `• ${row.title} (${facts.join("; ")})`;
}
function projectedPage(items: unknown, hasMore: unknown, t: Label, render: (row: Obj) => string | null, max = MAX_ROWS): string[] | null {
  if (!Array.isArray(items) || items.length > 112 || typeof hasMore !== "boolean") return null;
  const lines: string[] = [];
  for (const item of items.slice(0, max)) {
    const row = obj(item), line = row ? render(row) : null;
    if (!line) return null;
    lines.push(line);
  }
  if (!lines.length) lines.push(t("No matching records returned.", "कोई मिलता हुआ रिकॉर्ड नहीं मिला।"));
  if (hasMore || items.length > max) lines.push(t("Partial result; more records may be available.", "आंशिक परिणाम; और रिकॉर्ड हो सकते हैं।"));
  return lines;
}
function renderOne(read: CompletedScopedRead, options: RenderOptions, t: Label): string | null {
  const r = obj(read.result);
  if (!r || "error" in r || r.outcomeUnknown === true) return null;
  switch (read.capabilityId) {
    case "tasks.search": {
      if (!Array.isArray(r.tasks) || r.tasks.length > MAX_ROWS || r.returned !== r.tasks.length || !int(r.offset)) return null;
      const lines = projectedPage(r.tasks, r.hasMore, t, row => taskLine(row, options, t));
      if (!lines) return null;
      const scope = scopeLabel(read.input, t);
      return [`${t("Matching tasks", "मिले हुए काम")} (${r.returned} ${t("returned", "मिले")}; ${t("offset", "ऑफ़सेट")} ${r.offset})`, scope, ...lines, t("Selected saved fields only.", "केवल चुने हुए सहेजे गए विवरण।")].filter(Boolean).join("\n");
    }
    case "tasks.details.read": {
      if (r.found === false) {
        if (r.ambiguous === true) return t("More than one saved task matched. Choose its exact list or date; no individual details were returned.", "एक से अधिक काम मिले। सही सूची या तारीख चुनें; किसी एक काम का विवरण नहीं मिला।");
        return t("No exact saved task matched the executed title and filters.", "दिए गए नाम और फ़िल्टर से कोई सहेजा गया काम नहीं मिला।");
      }
      if (r.found !== true) return null;
      const task = obj(r.task), rewards = obj(r.rewardHistory);
      if (!task || !rewards) return null;
      const line = taskLine(task, options, t, true);
      if (!line || !int(rewards.totalEvents) || !Array.isArray(rewards.events) || rewards.events.length > MAX_ROWS ||
          rewards.events.length > rewards.totalEvents || (rewards.hasMore === true && rewards.events.length >= rewards.totalEvents)) return null;
      const events = projectedPage(rewards.events, rewards.hasMore, t, row => {
        const d = day(row.day);
        return d && int(row.xp) && int(row.coins) && int(row.ticks) && typeof row.finished === "boolean" && oneOf(row.tier, TIERS)
          ? `• ${d}: ${row.xp} XP, ${row.coins} ${t("coins", "सिक्के")}, ${row.ticks} ${t("ticks", "टिक")}; ${t("Tier", "टियर")} ${row.tier}; ${row.finished ? t("finished", "पूरा") : t("not finished", "अधूरा")}` : null;
      });
      if (!events) return null;
      if (!rewards.events.length) events[0] = t("No reward events on this page.", "इस पेज पर कोई पुरस्कार रिकॉर्ड नहीं है।");
      return [t("Task details", "काम का विवरण"), scopeLabel(read.input, t), line, plain(task.description, 2000) && task.descriptionTruncated !== true ? `${t("Description", "विवरण")}: ${task.description}` : "",
        t("Selected saved fields only; some text may be omitted or truncated.", "केवल चुने हुए सहेजे गए विवरण; कुछ पाठ छोड़ा या काटा जा सकता है।"),
        `${t("Recorded reward events", "दर्ज पुरस्कार")}: ${rewards.totalEvents} (${rewards.events.length} ${t("on this page", "इस पेज पर")})`, ...events].filter(Boolean).join("\n");
    }
    case "fam.memberships.read": {
      if (typeof r.found !== "boolean" || !Array.isArray(r.memberships) || r.found !== (r.memberships.length > 0) || r.ambiguous === true || r.memberships.length > MAX_ROWS) return null;
      const memberships = projectedPage(r.memberships, false, t, row => {
        if (!plain(row.name) || !oneOf(row.role, ["ADMIN", "MEMBER", "OWNER"])) return null;
        return `• ${row.name} (${t("Your role", "आपकी भूमिका")}: ${row.role})`;
      });
      return memberships ? [t("Matching Fam memberships", "मिली हुई Fam सदस्यताएँ"), ...memberships, t("Showing membership names and your roles only.", "केवल सदस्यता के नाम और आपकी भूमिकाएँ।")].join("\n") : null;
    }
    case "assistant.reminders.read": {
      const lines = projectedPage(r.reminders, r.mayBeTruncated, t, row => {
        const time = plain(row.timeZone, 80) ? localTime(row.scheduledAt, row.timeZone) : null;
        if (!time || !plain(row.title) || !oneOf(row.status, ["PENDING_DELIVERY", "SCHEDULED", "FAILED"])) return null;
        return `• ${row.title}: ${time} (${row.timeZone}); ${t("Saved status", "सहेजी गई स्थिति")}: ${row.status}`;
      });
      return lines ? [t("Saved active reminders", "सहेजे गए सक्रिय रिमाइंडर"), ...lines, t("Saved status does not verify notification delivery by the operating system.", "सहेजी स्थिति से ऑपरेटिंग सिस्टम की सूचना डिलीवरी की पुष्टि नहीं होती।")].join("\n") : null;
    }
    case "productivity.history.read": {
      if (!int(r.days) || r.days < 1 || r.days > 112 || !int(r.xp) || !int(r.completedTasks) || !Array.isArray(r.activity) || r.activity.length > r.days) return null;
      const lines = projectedPage(r.activity, false, t, row => {
        const d = day(row.date);
        return d && int(row.totalXP) && int(row.tasksDone) && int(row.streakAtEnd) ? `• ${d}: ${row.totalXP} XP; ${t("completed", "पूरे")}: ${row.tasksDone}; ${t("streak", "स्ट्रिक")}: ${row.streakAtEnd}` : null;
      });
      return lines ? [`${t("Recorded productivity", "दर्ज उत्पादकता")} (${r.days} ${t("days", "दिन")})`, `${r.xp} XP; ${t("Completed", "पूरे")}: ${r.completedTasks}`,
        ...lines, t("Selected period records only.", "केवल चुने हुए अवधि के रिकॉर्ड।")].join("\n") : null;
    }
    case "assistant.routines.list": {
      const lines = projectedPage(r.routines, r.hasMore, t, row => plain(row.name) && typeof row.enabled === "boolean" ? `• ${row.name}: ${row.enabled ? t("Enabled", "चालू") : t("Disabled", "बंद")}` : null);
      return lines ? [t("Saved routines", "सहेजी गई रूटीन"), ...lines, t("These are definitions, not execution receipts.", "ये परिभाषाएँ हैं, चलाने की पुष्टि नहीं।")].join("\n") : null;
    }
    default: return null;
  }
}
export function renderDeterministicScopedReads(reads: readonly (CompletedScopedRead | null)[], options: RenderOptions = {}): string | null {
  if (!reads.length || reads.length > 8) return null;
  const t = labels(options), sections: string[] = [];
  for (const read of reads) {
    if (!read) return null;
    const section = renderOne(read, options, t);
    if (!section) return null;
    sections.push(section);
  }
  const reply = [t("Showing the retrieved records directly, without an AI-generated summary.", "AI सारांश के बिना मिले हुए रिकॉर्ड सीधे दिखा रहा हूँ।"), ...sections].join("\n\n");
  return reply.length <= MAX_REPLY ? reply : null;
}
