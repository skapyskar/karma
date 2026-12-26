export type FocusEndCuePlan = { action: "cancel" } | { action: "schedule"; at: Date };

export function focusEndCuePlan(input: { enabled: boolean; endsAt: number | null; now?: number }): FocusEndCuePlan {
  const now = input.now ?? Date.now();
  if (!input.enabled || !Number.isFinite(input.endsAt) || (input.endsAt ?? 0) <= now) return { action: "cancel" };
  return { action: "schedule", at: new Date(input.endsAt!) };
}

/** Report success only after Android accepted the scheduled notification. */
export async function scheduleFocusEndCue(input: {
  endsAt: number | null; permission: () => Promise<boolean>; schedule: (at: Date) => Promise<void>; now?: number;
}): Promise<{ ok: boolean; message: string }> {
  const plan = focusEndCuePlan({ enabled: true, endsAt: input.endsAt, now: input.now });
  if (plan.action !== "schedule") return { ok: false, message: "Start a Focus session before setting a break cue." };
  try {
    if (!await input.permission()) return { ok: false, message: "Notification permission is required for the break cue." };
    await input.schedule(plan.at);
    return { ok: true, message: "Break cue scheduled for the end of Focus." };
  } catch {
    return { ok: false, message: "Android could not schedule the break cue." };
  }
}
