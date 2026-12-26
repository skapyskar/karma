/** Split speech without dropping text, preferring sentence boundaries. */
export function splitSpeechText(input: string, maxChars = 3000): string[] {
  const text = input.trim();
  if (!text) return [];
  if (!Number.isInteger(maxChars) || maxChars < 32) throw new RangeError("maxChars must be an integer of at least 32");

  const chunks: string[] = [];
  let remaining = text;
  while (remaining.length > maxChars) {
    const window = remaining.slice(0, maxChars);
    let cut = -1;
    let consumed = -1;

    const sentenceEnd = /[.!?](?:[\"'’”)}\]]*)\s+/g;
    for (const match of window.matchAll(sentenceEnd)) {
      const end = match.index + match[0].length;
      if (end >= maxChars * 0.45) {
        cut = match.index + match[0].trimEnd().length;
        consumed = end;
      }
    }

    if (cut < 0) {
      const boundary = Math.max(window.lastIndexOf("\n\n"), window.lastIndexOf(" "), window.lastIndexOf("\n"), window.lastIndexOf("\t"));
      cut = boundary > 0 ? boundary : maxChars;
      consumed = boundary > 0 ? boundary + (window.slice(boundary).match(/^\s+/)?.[0].length ?? 0) : cut;
    }

    const chunk = remaining.slice(0, cut).trim();
    if (chunk) chunks.push(chunk);
    remaining = remaining.slice(consumed).trimStart();
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}
