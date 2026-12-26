import { NextResponse } from "next/server";
import { requireUser } from "@/lib/api";
import { prisma } from "@/lib/db";
import { openRouterCredentials } from "@/lib/assistant/openRouterConnection";
import { isOpenRouterModel } from "@/lib/assistant/openRouterModels";
import { probeOpenRouterModel } from "@/lib/assistant/openRouterProbe";
import { checkRateLimit } from "@/lib/rate-limit";

function json(data: object, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: Request) {
  const auth = await requireUser().catch(() => null);
  if (!auth) return json({ error: "Karma could not check your session. Try again." }, 503);
  if (auth.error) return auth.error;
  const userId = auth.user.id;
  if (req.headers.get("X-Karma-Account") !== userId) return json({ error: "Session account changed. Sign in again." }, 403);
  if (!checkRateLimit(`assistant-provider-probe:${userId}`, 2, 10 * 60_000).allowed) {
    return json({ error: "Provider tests are limited to two runs every ten minutes to control model usage." }, 429);
  }
  let body: unknown;
  try {
    const contentLength = Number(req.headers.get("content-length"));
    if (Number.isFinite(contentLength) && contentLength > 512) return json({ error: "Provider test request is too large." }, 413);
    const reader = req.body?.getReader();
    if (!reader) return json({ error: "Choose a valid model to test." }, 400);
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 512) { await reader.cancel(); return json({ error: "Provider test request is too large." }, 413); }
      chunks.push(value);
    }
    const raw = new Uint8Array(bytes);
    let offset = 0;
    for (const chunk of chunks) { raw.set(chunk, offset); offset += chunk.byteLength; }
    body = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    return json({ error: "Choose a valid model to test." }, 400);
  }
  const model = body && typeof body === "object" && "model" in body && typeof body.model === "string"
    ? body.model.trim() : "";
  if (!isOpenRouterModel(model)) return json({ error: "Enter a valid OpenRouter model ID first." }, 400);
  try {
    const connection = await prisma.assistantConnection.findUnique({ where: { userId }, select: { model: true, encryptedKey: true } });
    if (!connection) return json({ error: "Save an OpenRouter API key before testing a model." }, 409);
    const credentials = openRouterCredentials(userId, connection);
    const result = await probeOpenRouterModel({ apiKey: credentials.apiKey, model });
    return json({ result });
  } catch {
    return json({ error: "Could not run the provider test. Check the saved connection and try again." }, 503);
  }
}
