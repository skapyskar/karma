export const APPROVAL_RECEIPT_FIELDS = ["title", "description", "venue", "type", "tier", "category", "plannedDate",
  "plannedStartTime", "plannedEndTime", "scheduledDate", "deadline", "allocatedDuration", "repeatDays", "isCompleted"] as const;

const APPROVAL_PREVIEW_EXTRA_FIELDS = ["start", "end", "timeZone"] as const;
const APPROVAL_PREVIEW_FIELDS = [...APPROVAL_RECEIPT_FIELDS, ...APPROVAL_PREVIEW_EXTRA_FIELDS];

type DisplayField = { field: string; value: string | number | boolean | null };
export type ApprovalChangeDisplay = { kind: string | null; title: string | null; count: number | null; fields: DisplayField[] };

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function displayValue(value: unknown): DisplayField["value"] | undefined {
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "string") return value.slice(0, 500);
  return undefined;
}

export function approvalChangesForDisplay(changes: unknown): ApprovalChangeDisplay[] {
  if (!Array.isArray(changes)) return [];
  return changes.flatMap(value => {
    const change = record(value);
    if (!change) return [];
    const input = record(change.input);
    const fields = APPROVAL_PREVIEW_FIELDS.flatMap(field => {
      if (!input || !Object.hasOwn(input, field)) return [];
      const safeValue = displayValue(input[field]);
      return safeValue === undefined ? [] : [{ field, value: safeValue }];
    });
    const count = Number.isSafeInteger(change.count) && (change.count as number) > 0 && (change.count as number) <= 1000
      ? change.count as number : null;
    return [{ kind: typeof change.kind === "string" ? change.kind.slice(0, 40) : null,
      title: typeof change.title === "string" ? change.title.slice(0, 200) : null, count, fields }];
  });
}

export function approvalPreviewsForDisplay(changes: unknown, status: "applied" | "awaiting approval") {
  return approvalChangesForDisplay(changes).map(({ kind, title, count, fields }) => ({
    kind,
    title,
    ...(fields.length ? { input: Object.fromEntries(fields.map(({ field, value }) => [field, value])) } : {}),
    ...(count !== null ? { count } : {}),
    status,
  }));
}
