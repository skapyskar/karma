export const DEFAULT_OPENROUTER_MODEL = "openrouter/free";
export const OPENROUTER_MODEL_MAX_LENGTH = 200;

export function isOpenRouterModel(input: unknown): input is string {
  return typeof input === "string" && input.length <= OPENROUTER_MODEL_MAX_LENGTH &&
    /^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*(?::[a-z0-9][a-z0-9._-]*)*$/i.test(input);
}
