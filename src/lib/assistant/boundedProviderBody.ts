/** A bounded body reader for strict planner envelopes. The deadline covers
 * the entire response, not just the arrival of HTTP headers. No partial JSON
 * is accepted, and abort never promotes an incomplete response to an action. */
export async function readBoundedProviderJson(response: Response, signal: AbortSignal, maxBytes: number): Promise<unknown> {
  const declared = Number(response.headers.get("content-length"));
  if (signal.aborted || declared > maxBytes || !response.body) {
    void response.body?.cancel().catch(() => undefined);
    return null;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0, text = "", finished = false;
  const abort = () => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener("abort", abort, { once: true });
  try {
    while (!signal.aborted) {
      const part = await reader.read();
      if (part.done) { finished = true; break; }
      bytes += part.value.byteLength;
      if (bytes > maxBytes) return null;
      text += decoder.decode(part.value, { stream: true });
    }
    if (!finished || signal.aborted) return null;
    return JSON.parse(text + decoder.decode());
  } catch { return null; }
  finally {
    signal.removeEventListener("abort", abort);
    if (!finished) void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
