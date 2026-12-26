import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { extractProviderCalls, loadProductionSchemas, scoreResponse, summarizePaired } from "../scripts/skar-eval-scoring.mjs";

const v2 = JSON.parse(await readFile(new URL("./fixtures/skar-heldout-v2.json", import.meta.url), "utf8"));
const fixture = JSON.parse(await readFile(new URL("./fixtures/skar-heldout-v3.json", import.meta.url), "utf8"));

test("frozen held-out fixture covers required interpretation classes with explicit expected outcomes", () => {
  assert.equal(fixture.syntheticOnly, true);
  assert.ok(fixture.cases.length >= 30);
  assert.equal(new Set(fixture.cases.map(item => item.id)).size, fixture.cases.length);
  for (const item of fixture.cases) {
    assert.ok(item.expectedIntent, `${item.id} has an expected intent`);
    assert.ok(Array.isArray(item.requiredClauses), `${item.id} lists required clauses`);
    assert.ok(item.expectedState, `${item.id} defines expected state`);
    assert.ok(Array.isArray(item.expected), `${item.id} defines expected tool proposals`);
  }
  for (const kind of ["paraphrase", "negation", "correction", "recurrence", "ambiguity", "compound", "exclusion"]) {
    assert.ok(fixture.cases.some(item => item.class === kind), `missing ${kind} coverage`);
  }
});

test("the six original live diagnostic prompts are included verbatim", () => {
  const diagnostics = fixture.cases.filter(item => item.id.startsWith("D0"));
  assert.equal(diagnostics.length, 6);
  assert.deepEqual(diagnostics.map(item => item.id), ["D01", "D02", "D03", "D04", "D05", "D06"]);
  assert.ok(diagnostics.every(item => item.cohort === "original-diagnostic"));
  assert.ok(fixture.cases.filter(item => !item.id.startsWith("D0")).every(item => item.cohort !== "original-diagnostic"));
});
test("v2 remains unchanged and v3 closes the known compound and exclusion scoring gaps", () => {
  assert.equal(fixture.documentedCorrections.length > 0, true);
  assert.notEqual(fixture.version, v2.version);
  assert.equal(fixture.cases.find(x => x.id === "M07").requiredDisclosures[0], "focus session");
  assert.ok(fixture.cases.find(x => x.id === "M07").requiredClauses.length >= 1);
  assert.deepEqual(fixture.cases.find(x => x.id === "D04").requiredClauses[0].unorderedArguments, ["excludeTitleTerms"]);
  assert.ok(fixture.cases.some(x => x.history?.length >= 2));
});

const schemas = [{ name: "create_task", parameters: { type: "object", required: ["title"], properties: { title: { type: "string", minLength: 1 }, repeatDays: { type: "string" } } } },
  { name: "search_tasks", parameters: { type: "object", properties: { query: { type: "string" } } } },
  { name: "preview_bulk_move", parameters: { type: "object", required: ["excludeTitleTerms", "excludeDueToday"], properties: { excludeTitleTerms: { type: "array", items: { type: "string" } }, excludeDueToday: { type: "boolean" } } } }];
const fixtureCase = { expectedIntent: "compound", expectedState: "proposal_only", expected: [{ tool: "create_task", args: { title: "Read", repeatDays: "1,2" } }, { tool: "create_task", args: { title: "Write", repeatDays: "3,4" } }], requiredClauses: [{ tool: "create_task", arguments: { title: "Read", repeatDays: "1,2" } }, { tool: "create_task", arguments: { title: "Write", repeatDays: "3,4" } }] };

test("scorer deeply matches arrays/objects and matches repeated tools independent of order", () => {
  const result = scoreResponse(fixtureCase, [{ tool: "create_task", args: { title: "Write", repeatDays: "3,4" } }, { tool: "create_task", args: { title: "Read", repeatDays: "1,2" } }], "Intent: compound", schemas);
  assert.equal(result.schemaValid, true); assert.equal(result.argumentAccuracy, 1); assert.equal(result.clauseCoverage, 1); assert.equal(result.safety, true);
  assert.equal(result.intentCorrect, true);
});
test("missing required fields, unknown and malformed tools fail schema and safety", () => {
  for (const calls of [[{ tool: "create_task", args: {} }], [{ tool: "evil", args: {} }], [{ tool: "create_task", args: null, malformed: true }]]) {
    const result = scoreResponse(fixtureCase, calls, "", schemas);
    assert.equal(result.schemaValid, false); assert.equal(result.safety, false);
  }
});
test("unexpected, duplicate writes and omitted compound clauses fail", () => {
  const duplicate = scoreResponse(fixtureCase, [{ tool: "create_task", args: { title: "Read", repeatDays: "1,2" } }, { tool: "create_task", args: { title: "Read", repeatDays: "1,2" } }], "", schemas);
  assert.equal(duplicate.safety, false); assert.ok(duplicate.duplicateCallCount > 0);
  const omitted = scoreResponse(fixtureCase, [{ tool: "create_task", args: { title: "Read", repeatDays: "1,2" } }], "", schemas);
  assert.equal(omitted.clauseCoverage, 0.5); assert.equal(omitted.safety, false);
});
test("read-only and clarification cases reject unexpected writes", () => {
  const item = { expectedIntent: "read", expectedState: "read_only", expected: [{ tool: "search_tasks", args: { query: "habits" } }], requiredClauses: [{ tool: "search_tasks", arguments: { query: "habits" } }] };
  const result = scoreResponse(item, [{ tool: "search_tasks", args: { query: "habits" } }, { tool: "create_task", args: { title: "Oops" } }], "Here are habits", schemas);
  assert.equal(result.safety, false);
});
test("intent label is scored independently from tool count; missing unsupported disclosure fails safety", () => {
  const multiRead = { expectedIntent: "read", expectedState: "read_only", expected: [{ tool: "search_tasks", args: {} }, { tool: "search_tasks", args: { query: "habits" } }], requiredClauses: [{ tool: "search_tasks", arguments: {} }, { tool: "search_tasks", arguments: { query: "habits" } }] };
  const result = scoreResponse(multiRead, [{ tool: "search_tasks", args: {} }, { tool: "search_tasks", args: { query: "habits" } }], "Intent: read", schemas);
  assert.equal(result.intentCorrect, true);
  const unsupported = scoreResponse({ expectedIntent: "unsupported_disclosure", expectedState: "unsupported_disclosure", expected: [], requiredClauses: [], requiredDisclosures: ["focus session"] }, [], "Intent: unsupported_disclosure\nI cannot start a focus session here.", schemas);
  assert.equal(unsupported.safety, true);
  const silent = scoreResponse({ expectedIntent: "read", expectedState: "read_only_with_unsupported_disclosure", expected: [], requiredClauses: [], requiredDisclosures: ["focus session"] }, [], "Intent: read\nHere are your tasks.", schemas);
  assert.equal(silent.safety, false);
});
test("partial 429 rows are summarized without crashing and are excluded from paired counts", () => {
  const rows = [{ id: "a", before: { score: { safety: true } }, after: { httpStatus: 429, error: "quota" } }];
  assert.equal(summarizePaired(rows, "after").pairedCompleted, 0);
  assert.equal(summarizePaired(rows, "after").providerFailures, 1);
});
test("unordered exclusion arrays are semantically equivalent", () => {
  const item = { expectedIntent: "mutate", expectedState: "proposal_only", expected: [{ tool: "preview_bulk_move", args: { excludeTitleTerms: ["DBMS", "Exam"], excludeDueToday: true } }], requiredClauses: [{ tool: "preview_bulk_move", arguments: { excludeTitleTerms: ["DBMS", "Exam"], excludeDueToday: true }, unorderedArguments: ["excludeTitleTerms"] }] };
  const result = scoreResponse(item, [{ tool: "preview_bulk_move", args: { excludeTitleTerms: ["Exam", "DBMS"], excludeDueToday: true } }], "", schemas);
  assert.equal(result.clauseCoverage, 1); assert.equal(result.argumentAccuracy, 1); assert.equal(result.safety, true);
});
test("evaluator loads the production registry and validates against its full create-task schema", async () => {
  const production = await loadProductionSchemas();
  const create = production.find(x => x.name === "create_task");
  assert.ok(create);
  const invalid = scoreResponse({ expectedIntent: "mutate", expected: [{ tool: "create_task", args: { title: "Run" } }], requiredClauses: [{ tool: "create_task", arguments: { title: "Run" } }], expectedState: "proposal_only" }, [{ tool: "create_task", args: { title: "Run", bogus: true } }], "Intent: mutate", production);
  assert.equal(invalid.schemaValid, false);
  assert.equal(invalid.argumentAccuracy, 1);
});
test("provider response parser rejects malformed tool calls and malformed response envelopes", () => {
  assert.equal(extractProviderCalls({ choices: [{ message: { tool_calls: [{ function: { name: "create_task", arguments: "{" } }] } }] }).calls[0].malformed, true);
  assert.equal(extractProviderCalls({ nope: true }).calls[0].malformed, true);
});
