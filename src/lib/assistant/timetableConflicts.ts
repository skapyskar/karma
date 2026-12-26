export type TimedPeriod = {
  title: string;
  type?: string;
  repeatDays?: string | null;
  plannedStartTime?: Date | string | null;
  plannedEndTime?: Date | string | null;
};

function offsetMinutes(value: Date | string, fallback = 0) {
  if (value instanceof Date) return fallback;
  const match = value.match(/([+-])(\d{2}):(\d{2})$/);
  if (!match) return fallback;
  const minutes = Number(match[2]) * 60 + Number(match[3]);
  return match[1] === "+" ? minutes : -minutes;
}

function localParts(value: Date | string, offset: number) {
  const instant = value instanceof Date ? value.getTime() : Date.parse(value);
  if (!Number.isFinite(instant)) return null;
  const date = new Date(instant + offset * 60_000);
  return {
    day: date.getUTCDay(), dateKey: date.toISOString().slice(0, 10),
    minute: date.getUTCHours() * 60 + date.getUTCMinutes(),
  };
}

function recurrenceDays(period: TimedPeriod) {
  return period.type === "WEEKLY"
    ? new Set((period.repeatDays ?? "").split(",").map(Number).filter(day => Number.isInteger(day) && day >= 0 && day <= 6))
    : null;
}

function periodsConflict(a: TimedPeriod, b: TimedPeriod, aOffset: number, bOffset: number) {
  if (!a.plannedStartTime || !a.plannedEndTime || !b.plannedStartTime || !b.plannedEndTime) return false;
  const aStart = localParts(a.plannedStartTime, aOffset);
  const aEnd = localParts(a.plannedEndTime, aOffset);
  const bStart = localParts(b.plannedStartTime, bOffset);
  const bEnd = localParts(b.plannedEndTime, bOffset);
  if (!aStart || !aEnd || !bStart || !bEnd) return false;
  const aDays = recurrenceDays(a);
  const bDays = recurrenceDays(b);
  if (!aDays && !bDays) {
    const instant = (value: Date | string) => value instanceof Date ? value.getTime() : Date.parse(value);
    return instant(a.plannedStartTime) < instant(b.plannedEndTime) && instant(a.plannedEndTime) > instant(b.plannedStartTime);
  }
  const aEffectiveDays = aDays ?? new Set([aStart.day]);
  const bEffectiveDays = bDays ?? new Set([bStart.day]);
  const sameDay = [...aEffectiveDays].some(day => bEffectiveDays.has(day));
  return sameDay && aStart.minute < bEnd.minute && aEnd.minute > bStart.minute;
}

/** Detect duplicate or overlapping periods before and again when an import is approved. */
export function findTimetableConflict(imported: TimedPeriod[], existing: TimedPeriod[]) {
  for (let index = 0; index < imported.length; index++) {
    const candidate = imported[index];
    if (!candidate.plannedStartTime || !candidate.plannedEndTime) continue;
    const candidateOffset = offsetMinutes(candidate.plannedStartTime);
    for (const other of [...imported.slice(index + 1), ...existing]) {
      if (!other.plannedStartTime || !other.plannedEndTime) continue;
      const otherOffset = offsetMinutes(other.plannedStartTime, candidateOffset);
      if (!periodsConflict(candidate, other, candidateOffset, otherOffset)) continue;
      const candidateDays = recurrenceDays(candidate);
      const otherDays = recurrenceDays(other);
      const sameOccurrence = candidateDays && otherDays
        ? [...candidateDays].every(day => otherDays.has(day)) && [...otherDays].every(day => candidateDays.has(day))
        : !candidateDays && !otherDays;
      const sameTitle = candidate.title.trim().toLocaleLowerCase() === other.title.trim().toLocaleLowerCase();
      const candidateStart = localParts(candidate.plannedStartTime, candidateOffset)!;
      const candidateEnd = localParts(candidate.plannedEndTime, candidateOffset)!;
      const otherStart = localParts(other.plannedStartTime, otherOffset)!;
      const otherEnd = localParts(other.plannedEndTime, otherOffset)!;
      const exactTime = candidateStart.minute === otherStart.minute && candidateEnd.minute === otherEnd.minute;
      const sameDate = candidateDays !== null || otherDays !== null || candidateStart.dateKey === otherStart.dateKey;
      return { kind: sameTitle && sameOccurrence && exactTime && sameDate ? "duplicate" as const : "overlap" as const,
        title: other.title };
    }
  }
  return null;
}
