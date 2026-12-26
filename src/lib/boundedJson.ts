/** Limit bytes before buffering JSON, including bodies without Content-Length. */
export async function readBoundedJson(request: Request, maxBytes = 8192): Promise<{ body: Record<string, unknown> } | { status: 400 | 413 }> {
  const declared = request.headers.get("content-length");
  if (declared !== null && Number(declared) > maxBytes) return { status: 413 };
  const reader = request.body?.getReader();
  if (!reader) return { status: 400 };
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let raw = "";
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > maxBytes) { await reader.cancel().catch(() => undefined); return { status: 413 }; }
      raw += decoder.decode(part.value, { stream: true });
    }
    raw += decoder.decode();
    const body: unknown = JSON.parse(raw);
    if (!body || typeof body !== "object" || Array.isArray(body)) return { status: 400 };
    return { body: body as Record<string, unknown> };
  } catch { return { status: 400 }; }
  finally { reader.releaseLock(); }
}
