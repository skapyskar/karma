/** A single preceding explicit online exchange, never automatic task or app context. */
export type BackgroundTextTurn = { role: "user" | "assistant"; content: string };
export const BACKGROUND_TEXT_DISCLOSURE = "\n\n(No Karma actions were performed.)";
export function validBackgroundTextHistory(history: readonly BackgroundTextTurn[]): boolean {
  return history.length === 0 || (history.length === 2 && history[0].role === "user" && history[1].role === "assistant" &&
    !!history[0].content.trim() && history[0].content.length <= 4000 && !!history[1].content.trim() &&
    history[1].content.length <= 5000 && history[1].content.endsWith(BACKGROUND_TEXT_DISCLOSURE));
}
