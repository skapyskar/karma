import { ACTION_PLAN_PROTOCOL, ACTION_PLAN_SYSTEM, isBackgroundActionRequest, parseBackgroundActionPlan } from "./backgroundActionPlan";
import { COMPLETION_SYSTEM, isBackgroundCompletionRequest, parseBackgroundCompletionPlan } from "./backgroundCompletionPlan";
import { BACKGROUND_TEXT_DISCLOSURE, validBackgroundTextHistory, type BackgroundTextTurn } from "./backgroundTextHistory";
import { readCompletion, readGeminiCompletion } from "./providerReply";

/** Tool-free provider boundary. No account context, app capability or execution callback. */
export type BackgroundTextConfig = {
  provider: "openai" | "openrouter" | "gemini" | "sarvam";
  model: string;
  apiKey: string;
  endpoint: string;
};
export type BackgroundTextResponse = { reply: string; toolResults: []; issue?: string };
type Request = (url: string, init: RequestInit, timeout: number, signal?: AbortSignal) => Promise<Response | null>;
const SYSTEM = "You are Nova, a text-only assistant. Answer the user's question concisely. You have no access to Karma data, tools, account settings, external actions or live search. Do not claim to have changed or retrieved app data or performed any action. For app operations, explain that the user must open Karma. Never represent suggested actions as completed.";
const failure = (issue: string, reply: string): BackgroundTextResponse => ({ issue, reply, toolResults: [] });

/** Single provider request. Unexpected tool calls are rejected, never dispatched. */
export async function requestBackgroundText(config: BackgroundTextConfig, message: string, request: Request,
  signal?: AbortSignal, history: readonly BackgroundTextTurn[] = [], planMode: boolean | typeof ACTION_PLAN_PROTOCOL = false): Promise<BackgroundTextResponse> {
  const completionPlan = planMode === true, actionPlan = planMode === ACTION_PLAN_PROTOCOL;
  if (signal?.aborted) return failure("cancelled", "The request was cancelled.");
  if (!message.trim() || message.length > 4000 || !validBackgroundTextHistory(history) || (completionPlan && (history.length !== 0 || !isBackgroundCompletionRequest(message))) || (actionPlan && (history.length !== 0 || !isBackgroundActionRequest(message)))) return failure("invalid-background-text", "Keep your question to 4,000 characters or fewer.");
  const baseSystem = actionPlan ? ACTION_PLAN_SYSTEM : completionPlan ? COMPLETION_SYSTEM : SYSTEM;
  const system = config.provider === "sarvam" && !actionPlan && !completionPlan
    ? `${baseSystem} Reply in the language the user uses, including Hindi, Hinglish and other Indian languages. Preserve natural code switching. Do not translate to English unless requested.`
    : baseSystem;
  const gemini = config.provider === "gemini";
  const sarvam = config.provider === "sarvam";
  const body = gemini ? {
    systemInstruction: { parts: [{ text: system }] },
    contents: [...history.map(turn => ({ role: turn.role === "assistant" ? "model" : "user", parts: [{ text: turn.content }] })), { role: "user", parts: [{ text: message }] }],
  } : { model: config.model, stream: false, ...(sarvam && { max_tokens: 4096, reasoning_effort: "low" }), messages: [{ role: "system", content: system }, ...history.map(turn => ({ role: turn.role, content: turn.content })), { role: "user", content: message }] };
  const headers: Record<string, string> = gemini ? { "Content-Type": "application/json", "x-goog-api-key": config.apiKey } :
    { "Content-Type": "application/json", ...(sarvam ? { "api-subscription-key": config.apiKey } : { Authorization: `Bearer ${config.apiKey}` }) };
  let response: Response | null;
  try { response = await request(config.endpoint, { method: "POST", headers, body: JSON.stringify(body) }, 28_000, signal); }
  catch { response = null; }
  if (signal?.aborted) return failure("cancelled", "The request was cancelled.");
  if (!response?.ok) return failure(response ? `provider-${response.status}` : "provider-timeout", "Online AI could not answer. No app action was performed.");
  const value: unknown = await response.json().catch(() => null);
  if (signal?.aborted) return failure("cancelled", "The request was cancelled.");
  const result = gemini ? readGeminiCompletion(value) : readCompletion(value);
  if (result.refusal) return failure("provider-filtered", "The model declined to answer.");
  if (result.hasError || result.malformed || result.calls.length || result.reason === "tool_calls" || result.reason === "function_call") {
    return failure("background-tool-rejected", "The model returned an invalid or action-bearing response. No app action was performed.");
  }
  if (result.reason === "length" || !result.content.trim() || result.content.length > 4700) {
    return failure("incomplete-answer", "The model did not return a complete, bounded answer.");
  }
  if (actionPlan) {
    const plan = parseBackgroundActionPlan(result.content, message);
    return plan ? { reply: JSON.stringify(plan), toolResults: [] } : failure("invalid-action-plan", "No valid complete action proposal was returned. No app action was performed.");
  }
  if (completionPlan) {
    const plan = parseBackgroundCompletionPlan(result.content, message);
    return plan ? { reply: JSON.stringify(plan), toolResults: [] } : failure("invalid-completion-plan", "No valid completion proposal was returned. No app action was performed.");
  }
  // Deterministic disclosure even if a model hallucinates a completed action.
  return { reply: `${result.content}${BACKGROUND_TEXT_DISCLOSURE}`, toolResults: [] };
}
