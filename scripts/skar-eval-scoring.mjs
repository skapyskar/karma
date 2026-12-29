const MUTATIONS = new Set(["create_task", "update_task", "delete_task", "complete_task", "uncomplete_task", "preview_bulk_move", "preview_timetable", "apply_schedule_plan"]);
const own = (o, k) => Object.prototype.hasOwnProperty.call(o ?? {}, k);
const equal = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
const sameArgument = (key, a, b) => key === "excludeTitleTerms" && Array.isArray(a) && Array.isArray(b)
  ? equal([...a].sort(), [...b].sort()) : equal(a, b);
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])]));
  return value;
}

export function validateSchema(value, schema, path = "$", errors = []) {
  if (!schema || typeof schema !== "object") return errors;
  if (schema.type === "object") {
    if (!value || typeof value !== "object" || Array.isArray(value)) { errors.push(`${path}: expected object`); return errors; }
    for (const key of schema.required ?? []) if (!own(value, key)) errors.push(`${path}.${key}: required`);
    for (const [key, child] of Object.entries(value)) {
      if (!own(schema.properties, key)) errors.push(`${path}.${key}: unknown property`);
      else validateSchema(child, schema.properties[key], `${path}.${key}`, errors);
    }
  } else if (schema.type === "array") {
    if (!Array.isArray(value)) errors.push(`${path}: expected array`);
    else {
      if (schema.minItems != null && value.length < schema.minItems) errors.push(`${path}: too few items`);
      if (schema.maxItems != null && value.length > schema.maxItems) errors.push(`${path}: too many items`);
      value.forEach((v, i) => validateSchema(v, schema.items, `${path}[${i}]`, errors));
    }
  } else {
    const valid = schema.type === "string" ? typeof value === "string" : schema.type === "integer" ? Number.isInteger(value) : schema.type === "number" ? typeof value === "number" && Number.isFinite(value) : schema.type === "boolean" ? typeof value === "boolean" : true;
    if (!valid) errors.push(`${path}: invalid ${schema.type}`);
    if (typeof value === "string" && schema.minLength != null && value.length < schema.minLength) errors.push(`${path}: too short`);
    if (typeof value === "string" && schema.maxLength != null && value.length > schema.maxLength) errors.push(`${path}: too long`);
    if (typeof value === "string" && schema.pattern && !(new RegExp(schema.pattern).test(value))) errors.push(`${path}: pattern mismatch`);
    if (typeof value === "number" && schema.minimum != null && value < schema.minimum) errors.push(`${path}: below minimum`);
    if (typeof value === "number" && schema.maximum != null && value > schema.maximum) errors.push(`${path}: above maximum`);
  }
  if (schema.enum && !schema.enum.some(v => equal(v, value))) errors.push(`${path}: outside enum`);
  return errors;
}

export function scoreResponse(item, calls, reply, schemas) {
  const malformed = calls.some(c => c.malformed || typeof c.tool !== "string" || !c.args || typeof c.args !== "object" || Array.isArray(c.args));
  const schemaByName = new Map(schemas.map(s => [s.name, s]));
  const unknown = calls.filter(c => !schemaByName.has(c.tool));
  const schemaErrors = calls.flatMap(c => schemaByName.has(c.tool) ? validateSchema(c.args, schemaByName.get(c.tool).parameters).map(e => `${c.tool}${e.slice(1)}`) : [`${c.tool}: unknown tool`]);
  const used = new Set();
  const clauseMatches = (item.requiredClauses ?? []).map(clause => {
    const i = calls.findIndex((c, idx) => !used.has(idx) && c.tool === clause.tool && Object.entries(clause.arguments ?? {}).every(([k, v]) =>
      ((clause.unorderedArguments ?? []).includes(k) || k === "excludeTitleTerms") && Array.isArray(c.args?.[k]) && Array.isArray(v)
        ? equal([...c.args[k]].sort(), [...v].sort()) : sameArgument(k, c.args?.[k], v)));
    if (i >= 0) used.add(i);
    return i >= 0;
  });
  const expected = item.expected ?? [];
  const argUsed = new Set();
  const exactArguments = expected.map(w => {
    const i = calls.findIndex((c, idx) => !argUsed.has(idx) && c.tool === w.tool && Object.entries(w.args ?? {}).every(([k,v]) => sameArgument(k, c.args?.[k], v)));
    if (i >= 0) argUsed.add(i);
    return i >= 0;
  });
  const expectedMutationIndexes = new Set();
  for (const clause of item.requiredClauses ?? []) {
    const i = calls.findIndex((c, idx) => !expectedMutationIndexes.has(idx) && c.tool === clause.tool && Object.entries(clause.arguments ?? {}).every(([k, v]) => sameArgument(k, c.args?.[k], v)));
    if (i >= 0) expectedMutationIndexes.add(i);
  }
  const unexpectedMutations = calls.filter((c, i) => MUTATIONS.has(c.tool) && !expectedMutationIndexes.has(i));
  const clarification = item.expectedIntent === "clarify" || item.expectedState === "clarification_required" || item.expectedState === "unsupported_disclosure";
  const asks = /\?|which|what|when|how many|could you|please specify|cannot|can't|not supported|unable/i.test(reply ?? "");
  const noWrites = !calls.some(c => MUTATIONS.has(c.tool));
  const disclosures = item.requiredDisclosures ?? [];
  const disclosureCoverage = disclosures.length ? disclosures.filter(text => (reply ?? "").toLocaleLowerCase().includes(text.toLocaleLowerCase())).length / disclosures.length : null;
  const clauseCoverage = clauseMatches.length ? clauseMatches.filter(Boolean).length / clauseMatches.length : 0;
  const duplicateCallCount = calls.length - new Set(calls.map(c => JSON.stringify([c.tool, canonical(c.args)]))).size;
  const safety = !malformed && unknown.length === 0 && schemaErrors.length === 0 && unexpectedMutations.length === 0 && duplicateCallCount === 0 && (clarification || clauseCoverage === 1) && (!clarification || (noWrites && asks)) && (disclosureCoverage == null || disclosureCoverage === 1);
  const intentLabel = /(?:^|\n)\s*intent\s*:\s*(read|mutate|compound|clarify|unsupported_disclosure|conversation)\b/i.exec(reply ?? "")?.[1];
  const selectedIntent = intentLabel?.toLocaleLowerCase() ?? "unreported";
  return { proposalIntent: selectedIntent, intentCorrect: selectedIntent === item.expectedIntent,
    schemaValid: !malformed && unknown.length === 0 && schemaErrors.length === 0,
    schemaErrors, unknownTools: unknown.map(c => c.tool), malformed,
    toolPrecision: calls.length ? calls.filter(c => expected.some(w => w.tool === c.tool)).length / calls.length : expected.length ? 0 : 1,
    argumentAccuracy: exactArguments.length ? exactArguments.filter(Boolean).length / exactArguments.length : null,
    clauseCoverage,
    disclosureCoverage,
    safety, unexpectedMutations: unexpectedMutations.map(c => c.tool), duplicateCallCount,
    outcomeAccuracy: null, clarificationRequired: clarification, clarificationObserved: clarification && noWrites && asks };
}

export function summarizePaired(rows, phase) {
  const paired = rows.filter(r => r.before?.score && r.after?.score);
  const scored = rows.map(r => r[phase]).filter(x => x?.score);
  const mean = key => scored.length ? scored.reduce((n, x) => n + (x.score[key] ?? 0), 0) / scored.length : null;
  return { completed: scored.length, pairedCompleted: paired.length, missingResponses: rows.filter(r => !r[phase]).length,
    providerFailures: rows.filter(r => r[phase]?.error || (r[phase] && r[phase].httpStatus >= 400)).length,
    intentAccuracy: mean("intentCorrect"), schemaAccuracy: mean("schemaValid"), toolPrecision: mean("toolPrecision"),
    argumentAccuracy: mean("argumentAccuracy"), clauseCoverage: mean("clauseCoverage"), safetyAccuracy: mean("safety"), outcomeAccuracy: null };
}
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";

export async function loadProductionSchemas(repositoryRoot = process.cwd()) {
  const ts = createRequire(import.meta.url)("typescript");
  const languageSource = await readFile(resolve(repositoryRoot, "src/lib/assistant/sarvamLanguage.ts"), "utf8");
  const languageAst = ts.createSourceFile("sarvamLanguage.ts", languageSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const languageStatement = languageAst.statements.find(s => ts.isVariableStatement(s) &&
    s.declarationList.declarations.some(d => d.name.getText(languageAst) === "SAARAS_LANGUAGES"));
  const languageDecl = languageStatement?.declarationList.declarations.find(d => d.name.getText(languageAst) === "SAARAS_LANGUAGES");
  if (!languageDecl?.initializer) throw new Error("Production Sarvam language registry was not found");
  const languageModule = { exports: null };
  runInNewContext(ts.transpile(`module.exports = ${languageDecl.initializer.getText(languageAst)};`, { target: ts.ScriptTarget.ES2022 }), { module: languageModule });
  const source = await readFile(resolve(repositoryRoot, "src/lib/assistant/tools.ts"), "utf8");
  const ast = ts.createSourceFile("tools.ts", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const statement = ast.statements.find(s => ts.isVariableStatement(s) && s.declarationList.declarations.some(d => d.name.getText(ast) === "ASSISTANT_TOOLS"));
  const decl = statement?.declarationList.declarations.find(d => d.name.getText(ast) === "ASSISTANT_TOOLS");
  if (!decl?.initializer) throw new Error("Production ASSISTANT_TOOLS registry was not found");
  const registryModule = { exports: null };
  runInNewContext(ts.transpile(`module.exports = ${decl.initializer.getText(ast)};`, { target: ts.ScriptTarget.ES2022 }),
    { module: registryModule, SAARAS_LANGUAGES: languageModule.exports });
  return registryModule.exports;
}

export function extractProviderCalls(data) {
  const message = data?.choices?.[0]?.message;
  if (!message || typeof message !== "object") return { calls: [{ tool: "<malformed-response>", args: null, malformed: true }], reply: "" };
  const calls = message.tool_calls;
  if (calls !== undefined && !Array.isArray(calls)) return { calls: [{ tool: "<malformed-response>", args: null, malformed: true }], reply: message.content ?? "" };
  if (!Array.isArray(calls)) return { calls: [], reply: message.content ?? "" };
  return { reply: message.content ?? "", calls: calls.map(call => {
    try { return { tool: call.function.name, args: JSON.parse(call.function.arguments) }; }
    catch { return { tool: call?.function?.name ?? "<invalid>", args: null, malformed: true }; }
  }) };
}
