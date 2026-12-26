export const MAX_ASSISTANT_TOOL_CALLS = 8;
export const MAX_PROVIDER_ROUNDS_PER_TURN = 3;

export function isToolBatchWithinBudget(used: number, requested: number) {
  return Number.isSafeInteger(used) && used >= 0 && Number.isSafeInteger(requested) && requested >= 0 &&
    used <= MAX_ASSISTANT_TOOL_CALLS && requested <= MAX_ASSISTANT_TOOL_CALLS - used;
}
