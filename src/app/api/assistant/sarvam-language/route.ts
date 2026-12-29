import { NextResponse } from "next/server";
import { requireUser } from "@/lib/api";
import { readBoundedJson } from "@/lib/boundedJson";
import { parseSarvamInput } from "@/lib/assistant/sarvamLanguage";
import { executeSarvamLanguageForAccount } from "@/lib/assistant/sarvamLanguageExecution";
export const maxDuration = 30;
const json = (data: object, status = 200) => NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
export async function POST(req: Request) {
  try {
    const auth = await requireUser();
    if (auth.error) return auth.error;
    if (req.headers.get("X-Karma-Account") !== auth.user.id) return json({ error: "Account changed." }, 403);
    const parsed = await readBoundedJson(req, 265_000);
    if ("status" in parsed) return json({ error: "Invalid or oversized request." }, parsed.status);
    const input = parseSarvamInput(parsed.body);
    if (!input) return json({ error: "Invalid request or missing explicit cloud consent." }, 400);
    const execution = await executeSarvamLanguageForAccount(auth.user.id, input, req.signal, parsed.body.consent === true);
    return execution.ok ? json(execution.result as object) : json({ error: execution.error }, execution.status);
  } catch {
    return json({ error: "Sarvam language service is unavailable. Try again or choose native speech once." }, 502);
  }
}
