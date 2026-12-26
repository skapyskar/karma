export type AssistantInlinePart = { kind: "text" | "bold" | "code"; text: string };

// Deliberately limited inline formatting: no HTML, links, images or execution.
export function assistantInlineParts(text: string): AssistantInlinePart[] {
  const parts: AssistantInlinePart[] = [];
  const pattern = /`([^`\n]+)`|\*\*([^*\n]+)\*\*/g;
  let offset = 0;
  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? 0;
    if (index > offset) parts.push({ kind: "text", text: text.slice(offset, index) });
    parts.push(match[1] !== undefined ? { kind: "code", text: match[1] } : { kind: "bold", text: match[2] });
    offset = index + match[0].length;
  }
  if (offset < text.length) parts.push({ kind: "text", text: text.slice(offset) });
  return parts;
}
