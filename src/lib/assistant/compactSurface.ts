/** Never dismiss an assistant surface while a turn or an explicit mutation is in flight. */
export function canDismissCompactSurface(input: { compact: boolean; closing: boolean; busy: boolean; thinking: boolean; wakePending: boolean; mutations: readonly unknown[] }): boolean {
  return input.compact && !input.closing && !input.busy && !input.thinking && !input.wakePending && !input.mutations.some(Boolean);
}
