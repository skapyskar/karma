import { expandWeeklyAvailability, validateWeeklyAvailabilityProfile, type WeeklyAvailabilityProfile } from "./weeklyAvailability";

export function explicitAvailabilityProfileUpdateIntent(message: string): boolean {
  if (!message.trim() || message.length > 280 || /[\r\n;]/.test(message)) return false;
  const action = /\b(?:change|update|edit|set|replace|add|remove|clear|block|allow)\b|(?:बदल|अपडेट|सेट|जोड़|हटा|रख|बंद|खोल)/iu.test(message);
  const target = /\b(?:availability|available hours|weekly schedule|date override|holiday|time ?zone|timezone)\b|(?:उपलब्धता|समय.?क्षेत्र|टाइम.?ज़ोन|तारीख|छुट्टी)/iu.test(message);
  return action && target;
}

export interface AvailabilityProfileUpdateProposal {
  expectedProfile: WeeklyAvailabilityProfile | null;
  currentProfile: WeeklyAvailabilityProfile;
  proposedProfile: WeeklyAvailabilityProfile;
}

/** Prepare a full profile edit while keeping the exact saved baseline for CAS. */
export function prepareAvailabilityProfileUpdate(saved: unknown, updates: unknown, fallbackTimeZone = "UTC", now = new Date()): AvailabilityProfileUpdateProposal {
  const expectedProfile = saved == null ? null : validateWeeklyAvailabilityProfile(saved);
  if (saved != null && !expectedProfile) throw new Error("Saved availability is invalid. Update it in Assistant settings first.");
  if (!updates || typeof updates !== "object" || Array.isArray(updates)) throw new Error("Describe the availability fields to update.");
  const changes = updates as Record<string, unknown>;
  const allowed = new Set(["timeZone", "weeklyWindows", "dateOverrides"]);
  if (!Object.keys(changes).length || Object.keys(changes).some(key => !allowed.has(key))) throw new Error("Availability update contains unsupported fields.");
  const currentProfile = expectedProfile ?? validateWeeklyAvailabilityProfile({ version: 1, timeZone: fallbackTimeZone, weeklyWindows: [], dateOverrides: [] });
  if (!currentProfile) throw new Error("Choose a valid IANA time zone before updating availability.");
  const proposedProfile = validateWeeklyAvailabilityProfile({ ...currentProfile, ...changes });
  if (!proposedProfile) throw new Error("Check the timezone, weekday windows, and date overrides.");
  if (JSON.stringify(currentProfile) === JSON.stringify(proposedProfile)) throw new Error("Those availability values already match the saved settings.");
  expandWeeklyAvailability(proposedProfile, now, 14);
  return { expectedProfile, currentProfile, proposedProfile };
}

export function validateAvailabilityProfileUpdateProposal(value: unknown): AvailabilityProfileUpdateProposal | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const expectedProfile = row.expectedProfile === null ? null : validateWeeklyAvailabilityProfile(row.expectedProfile);
  const currentProfile = validateWeeklyAvailabilityProfile(row.currentProfile);
  const proposedProfile = validateWeeklyAvailabilityProfile(row.proposedProfile);
  if ((row.expectedProfile !== null && !expectedProfile) || !currentProfile || !proposedProfile) return null;
  if (expectedProfile && JSON.stringify(expectedProfile) !== JSON.stringify(currentProfile)) return null;
  if (JSON.stringify(currentProfile.weeklyWindows) !== JSON.stringify(proposedProfile.weeklyWindows)) return null;
  if (currentProfile.timeZone === proposedProfile.timeZone && JSON.stringify(currentProfile.dateOverrides) === JSON.stringify(proposedProfile.dateOverrides)) return null;
  return { expectedProfile, currentProfile, proposedProfile };
}

/** Replace explicit weekdays only; exceptions and timezone remain user-owned. */
export function replaceAvailabilityDays(saved: unknown, days: number[], windows: Array<{ start: string; end: string }>, now: Date | null = new Date()): WeeklyAvailabilityProfile {
  const current = validateWeeklyAvailabilityProfile(saved);
  if (!current) throw new Error("Configure a valid availability timezone in Assistant settings first.");
  if (!days.length || days.length > 7 || new Set(days).size !== days.length || days.some(day => !Number.isInteger(day) || day < 0 || day > 6)) {
    throw new Error("Choose distinct weekdays from Sunday 0 through Saturday 6.");
  }
  if (windows.length > 8) throw new Error("Choose at most eight windows per day.");
  const selected = new Set(days);
  const profile = validateWeeklyAvailabilityProfile({ ...current,
    weeklyWindows: [
      ...current.weeklyWindows.map(window => ({ ...window, days: window.days.filter(day => !selected.has(day)) })).filter(window => window.days.length),
      ...windows.map(window => ({ days: [...days], ...window })),
    ],
  });
  if (!profile) throw new Error("Check weekday windows and times before saving availability.");
  if (now) {
    // Date overrides can mask a recurring conflict for the entire expansion
    // horizon. Check the recurring week separately, including overnight edges.
    const intervals = profile.weeklyWindows.flatMap(window => window.days.map(day => {
      const [startHour, startMinute] = window.start.split(":").map(Number);
      const [endHour, endMinute] = window.end.split(":").map(Number);
      const start = day * 1440 + startHour * 60 + startMinute;
      const endClock = endHour * 60 + endMinute;
      return { start, end: day * 1440 + endClock + (endClock < startHour * 60 + startMinute ? 1440 : 0) };
    }));
    const week = 7 * 1440;
    for (let i = 0; i < intervals.length; i++) for (let j = i + 1; j < intervals.length; j++) {
      for (const offset of [-week, 0, week]) {
        if (intervals[i].start < intervals[j].end + offset && intervals[j].start + offset < intervals[i].end) {
          throw new Error("Weekly availability windows overlap.");
        }
      }
    }
    expandWeeklyAvailability(profile, now, 14);
  }
  return profile;
}

export interface AvailabilityDaysProposal {
  previousProfile: WeeklyAvailabilityProfile;
  profile: WeeklyAvailabilityProfile;
  days: number[];
  windows: Array<{ start: string; end: string }>;
}

export function validateAvailabilityDaysProposal(value: unknown): AvailabilityDaysProposal | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const previousProfile = validateWeeklyAvailabilityProfile(row.previousProfile);
  const profile = validateWeeklyAvailabilityProfile(row.profile);
  if (!previousProfile || !profile || !Array.isArray(row.days) || !Array.isArray(row.windows)) return null;
  const windows: Array<{ start: string; end: string }> = [];
  for (const value of row.windows) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const window = value as Record<string, unknown>;
    if (typeof window.start !== "string" || typeof window.end !== "string") return null;
    windows.push({ start: window.start, end: window.end });
  }
  try {
    // Restoration checks structural equivalence. Time-sensitive overlap checks
    // run when preparing and saving, not when reading a historical chat.
    const expected = replaceAvailabilityDays(previousProfile, row.days as number[], windows, null);
    if (JSON.stringify(expected) !== JSON.stringify(profile)) return null;
    return { previousProfile, profile, days: [...row.days] as number[], windows };
  } catch { return null; }
}
