/** Recitation is an out-of-band voice command, never sent to a provider or saved in chat. */
export function isRecitationCommand(text: string): boolean {
  return /^(?:please )?(?:recite(?: (?:it|the (?:last )?(?:reply|response|answer|message)))?|read (?:it|that|the (?:last )?(?:reply|response|answer|message)) aloud)(?: please)?[.!?]*$/i.test(text.trim().replace(/\s+/g, " "));
}

export function latestRecitableReply(messages: readonly { role: string; text: string }[]): string | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "assistant" && messages[i].text.trim()) return messages[i].text;
  }
  return undefined;
}
