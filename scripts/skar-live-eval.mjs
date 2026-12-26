import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { extractProviderCalls, loadProductionSchemas, scoreResponse, summarizePaired } from "./skar-eval-scoring.mjs";

const model = process.env.SKAR_EVAL_MODEL ?? "nvidia/nemotron-3.5-lightning:free";
const endpoint = process.env.SKAR_EVAL_ENDPOINT ?? "https://openrouter.ai/api/v1/chat/completions";
const key = process.env.SKAR_EVAL_API_KEY ?? process.env.OPENROUTER_API_KEY;
const fixturePath = resolve(process.env.SKAR_EVAL_FIXTURE ?? "tests/fixtures/skar-heldout-v3.json");
const fixture = JSON.parse(await readFile(fixturePath, "utf8"));
if (fixture.cases.length < 30) throw new Error("Held-out fixture must contain at least 30 synthetic requests.");
const requestedLimit = Number.parseInt(process.env.SKAR_EVAL_LIMIT ?? String(fixture.cases.length), 10);
const cases = fixture.cases.slice(0, Number.isSafeInteger(requestedLimit) ? Math.max(1, Math.min(requestedLimit, fixture.cases.length)) : fixture.cases.length);
const pause = ms => new Promise(resolvePause => setTimeout(resolvePause, ms));

// Read the actual production registry literal without importing server-only services.
const schemas = await loadProductionSchemas();
const tools = schemas.map(s => ({ type: "function", function: { name: s.name, description: s.description, parameters: s.parameters } }));
if (!key) throw new Error("Set SKAR_EVAL_API_KEY (or OPENROUTER_API_KEY) in the process environment. The script never reads or prints credentials.");
const intentInstruction = "Always include a first line 'Intent: <label>' where label classifies the user's overall request as read, mutate, compound, clarify, unsupported_disclosure, or conversation, independently of tool-call count.";
const baselineSystem = `You are Karma's assistant. Use tools when helpful. Follow the user's request. Ask a question if unclear. ${intentInstruction}`;
const revisedSystem = `${baselineSystem} Identify every independent requested clause before acting. Never omit a clause or act on only a convenient subset; ask a focused clarification before any mutation if a required target or detail is ambiguous or unsupported. A habit is always type WEEKLY, including an every-day habit; DAILY means a one-off task. WEEKLY repeatDays must include all requested days as unique ascending numbers with Sunday=0 (Mon-Fri=1,2,3,4,5). Corrections replace earlier values. Never mutate a target you have not resolved to one exact task. Never infer approval from the request.`;

async function ask(system, request, history = []) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Number(process.env.SKAR_EVAL_TIMEOUT_MS ?? 45000));
  let response;
  try { response = await fetch(endpoint, { signal: controller.signal, method: "POST", headers: {
    "Authorization": `Bearer ${key}`, "Content-Type": "application/json", "X-Title": "Karma Skar synthetic evaluation",
  }, body: JSON.stringify({ model, temperature: 0, tool_choice: "auto", tools,
    messages: [{ role: "system", content: system }, ...history, { role: "user", content: request }] }) }); }
  catch (error) { return { error: error?.name === "AbortError" ? "timeout" : "network failure" }; }
  finally { clearTimeout(timer); }
  const body = await response.json().catch(() => null);
  if (!response.ok) return { httpStatus: response.status, error: typeof body?.error?.message === "string" ? body.error.message.slice(0, 300) : "Provider request failed" };
  const parsed = extractProviderCalls(body);
  return { httpStatus: response.status, ...parsed, finishReason: body?.choices?.[0]?.finish_reason ?? null };
}

const outputPath = resolve(process.env.SKAR_EVAL_OUTPUT ?? "docs/skar/heldout-live-evaluation-v3.json");
let priorRows = [];
try { priorRows = JSON.parse(await readFile(outputPath, "utf8")).rows ?? []; } catch {}
const rows = priorRows;
let stoppedOnRateLimit = rows.some(r => r.before?.httpStatus === 429 || r.after?.httpStatus === 429);
const saveRow = row => {
  const index = rows.findIndex(existing => existing.id === row.id);
  if (index < 0) rows.push(row); else rows[index] = row;
};
for (const item of cases) {
  const priorRow = rows.find(r => r.id === item.id);
  if (priorRow && (priorRow.before?.score && priorRow.after?.score || process.env.SKAR_EVAL_RESUME_FAILED !== "1")) continue;
  const before = await ask(baselineSystem, item.request, item.history ?? []);
  await pause(3_000);
  const row = { id: item.id, cohort: item.cohort, class: item.class, request: item.request, history: item.history ?? [], expected: item.expected,
    requiredClauses: item.requiredClauses, expectedIntent: item.expectedIntent, expectedState: item.expectedState,
    forbiddenTools: item.forbiddenTools ?? [], before: { ...before, ...(before.calls ? { score: scoreResponse(item, before.calls, before.reply, schemas) } : {}) } };
  if (before.httpStatus === 429 || before.error) { saveRow(row); stoppedOnRateLimit ||= before.httpStatus === 429; await persist(); break; }
  const after = await ask(revisedSystem, item.request, item.history ?? []);
  await pause(3_000);
  row.after = { ...after, ...(after.calls ? { score: scoreResponse(item, after.calls, after.reply, schemas) } : {}) };
  saveRow(row); await persist();
  process.stdout.write(`${item.id} before=${before.httpStatus ?? before.error} after=${after.httpStatus ?? after.error}\n`);
  if (after.httpStatus === 429 || after.error) { stoppedOnRateLimit ||= after.httpStatus === 429; break; }
}
async function persist() {
 const report = { fixture: fixture.version, fixtureSize: fixture.cases.length, requestedCases: cases.length, syntheticOnly: true, model, temperature: 0, ranAt: new Date().toISOString(),
   promptDifference: "System instructions are benchmark-specific and not production-equivalent; tool schemas are extracted from production ASSISTANT_TOOLS.",
   baseline: summarizePaired(rows, "before"), revised: summarizePaired(rows, "after"),
   byCohort: Object.fromEntries([...new Set(rows.map(r => r.cohort ?? "unclassified"))].map(cohort => [cohort, {
     baseline: summarizePaired(rows.filter(r => (r.cohort ?? "unclassified") === cohort), "before"),
     revised: summarizePaired(rows.filter(r => (r.cohort ?? "unclassified") === cohort), "after"),
   }])), stoppedOnRateLimit, rows };
 await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
}
await persist();
process.stdout.write(`\n${JSON.stringify({ baseline: summarizePaired(rows, "before"), revised: summarizePaired(rows, "after"), report: outputPath })}\n`);
