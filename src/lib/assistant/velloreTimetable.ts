// VTOP Vellore grid. Lab periods have separate start and end times.
const days = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const theory = [
  "A1 F1 D1 TB1 TG1 A2 F2 D2 TB2 TG2 V3",
  "B1 G1 E1 TC1 TAA1 B2 G2 E2 TC2 TAA2 V4",
  "C1 A1 F1 V1 V2 C2 A2 F2 TD2 TBB2 V5",
  "D1 B1 G1 TE1 TCC1 D2 B2 G2 TE2 TCC2 V6",
  "E1 C1 TA1 TF1 TD1 E2 C2 TA2 TF2 TDD2 V7",
  "V8 X11 X12 Y11 Y12 X21 Z21 Y21 W21 W22 V9",
  "V10 Y11 Y12 X11 X12 Y21 Z21 X21 W21 W22 V11",
].map(row => row.split(" "));
const lectureHours = ["08", "09", "10", "11", "12", "14", "15", "16", "17", "18", "19"];
const labStarts = ["08:00", "08:51", "09:51", "10:41", "11:40", "12:31", "14:00", "14:51", "15:51", "16:41", "17:40", "18:31"];
const labEnds = ["08:50", "09:40", "10:40", "11:30", "12:30", "13:20", "14:50", "15:40", "16:40", "17:30", "18:30", "19:20"];

function slotPeriods(slot: string) {
  if (/^L\d+$/.test(slot)) {
    const index = Number(slot.slice(1)) - 1;
    if (index < 0 || (index >= 60 && index < 70) || index >= 94) return [];
    const weekday = index < 60 ? Math.floor((index % 30) / 6) : 5 + Math.floor((index - 70) / 12);
    const column = index < 60 ? index % 6 + (index >= 30 ? 6 : 0) : (index - 70) % 12;
    return [{ day: days[weekday], start: labStarts[column], end: labEnds[column] }];
  }
  return theory.flatMap((row, index) => {
    const column = row.indexOf(slot);
    if (column < 0) return [];
    const hour = lectureHours[column];
    return [{ day: days[index], start: hour + (column === 10 ? ":01" : ":00"), end: hour + ":50" }];
  });
}

export function velloreTimetableContext(text: string) {
  if (!/\bVL\d{8,}\b/i.test(text)) return null;
  const courses = [...text.matchAll(/\b([A-Z]{2,}\d{3,}[A-Z]?)\s+-\s+([^\r\n\t]+?)(?=\s*\(|\s*[\r\n\t])([\s\S]*?)(?=\b[A-Z]{2,}\d{3,}[A-Z]?\s+-\s+|$)/g)];
  const rows = courses.flatMap(([, code, title, detail]) => {
    const registration = detail.match(/\bVL\d+\s+([A-Z0-9]+(?:\+[A-Z0-9]+)*)\s*-\s*([A-Z0-9-]+)/i);
    if (!registration || !/registered(?:, invoice generated, fees paid)? and approved/i.test(detail)) return [];
    const [, slots, venue] = registration;
    const periods = slots.split("+").flatMap<{ slot: string; day?: string; start?: string; end?: string; unresolved?: boolean }>(slot => {
      const times = slotPeriods(slot);
      return times.length ? times.map(period => ({ slot, ...period })) : [{ slot, unresolved: true }];
    });
    return [{ code, title: title.trim(), venue, periods }];
  });
  return rows.length ? rows : null;
}

export function expandVelloreImport(
  courses: NonNullable<ReturnType<typeof velloreTimetableContext>>,
  destination: "DAILY" | "WEEKLY" | "BACKLOG",
  defaultTier: string,
  tiers: ReadonlyMap<string, string>,
  selected: readonly string[] | undefined,
  now: Date,
) {
  const today = new Date(now.toLocaleDateString("sv-SE", { timeZone: "Asia/Kolkata" }) + "T00:00:00Z");
  const mondayIndex = (today.getUTCDay() + 6) % 7;
  const minute = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
  return courses.filter(course => !selected || selected.includes(course.code)).flatMap(course => {
    const blocks: Array<{ day: string; start: string; end: string }> = [];
    const sorted = [...course.periods].sort((a, b) =>
      (a.day ?? "").localeCompare(b.day ?? "") || (a.start ?? "").localeCompare(b.start ?? ""));
    let previousWasLab = false;
    for (const { day, start, end, slot } of sorted) {
      if (!day || !start || !end) throw new Error(`Need the Vellore time for ${course.code} slot ${slot}.`);
      const last = blocks.at(-1);
      const isLab = /^L\d+$/.test(slot);
      if (isLab && previousWasLab && last?.day === day && start >= last.end && minute(start) - minute(last.end) <= 1) {
        last.end = end;
      } else {
        blocks.push({ day, start, end });
      }
      previousWasLab = isLab;
    }
    return blocks.flatMap(block => {
      const offset = (days.indexOf(block.day) - mondayIndex + 7) % 7;
      if (destination === "DAILY" && offset !== 0) return [];
      const date = new Date(today.getTime() + offset * 86_400_000).toISOString().slice(0, 10);
      return [{ title: course.title, venue: course.venue, destination, tier: tiers.get(course.code) ?? defaultTier,
        start: `${date}T${block.start}+05:30`, end: `${date}T${block.end}+05:30` }];
    });
  });
}
