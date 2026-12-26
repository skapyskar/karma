import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier.startsWith(".") && !specifier.endsWith(".ts") && context.parentURL && existsSync(fileURLToPath(new URL(`${specifier}.ts`, context.parentURL)))) return nextResolve(`${specifier}.ts`, context);
  return nextResolve(specifier, context);
} });
const { interpretLocalRequest, parseLocalCommand } = await import("../src/lib/assistant/localCommands.ts");
const { localCommandRoute } = await import("../src/lib/assistant/localRoutingPolicy.ts");
const { selectOpenAgendaTasks } = await import("../src/lib/assistant/agenda.ts");

test("exact failed voice chat phrases resolve locally without online AI", () => {
  const cases = [
    ["I wanted to say what are my tasks for today", { kind: "list", list: "today" }],
    ["What are my tasks", { kind: "list", list: "all" }],
    ["What is my next task", { kind: "next" }],
    ["What are my tasks for today", { kind: "list", list: "today" }],
    ["What are my tasks for tomorrow?", { kind: "list", list: "tomorrow" }],
  ];
  for (const [phrase, expected] of cases) {
    assert.deepEqual(parseLocalCommand(phrase), expected, phrase);
    const interpretation = interpretLocalRequest(phrase);
    assert.deepEqual(interpretation.actions, [expected], phrase);
    assert.notEqual(interpretation.intent, "unresolved");
    assert.equal(localCommandRoute(phrase, expected, { onlineEnabled: false }).route, "local");
  }
  assert.equal(parseLocalCommand("What are my password today"), null);
  assert.equal(parseLocalCommand("What are my tasks for today and delete them"), null);
});

test("Today projection includes due habits and daily rows but never duplicates, resurrects skipped, completed or unscheduled rows", () => {
  const monday = new Date(2026, 11, 21, 12);
  const day = monday.toISOString();
  const habit = (id, repeatDays = "1,3") => ({id,type:"WEEKLY", repeatDays});
  const daily = (id, templateId, extra = {}) => ({id,type:"DAILY", scheduledDate:day, templateId, ...extra});
  const rows = [habit("due"),habit("inst"),habit("skip"),habit("done"),habit("future","2"),habit("optimistic"),
    daily("inst-row","inst"),daily("skip-row","skip",{isSkipped:true}),daily("done-row","done",{isCompleted:true}),daily("quest",null),
    {id:"backlog",type:"BACKLOG",scheduledDate:day}, {id:"old",type:"DAILY",scheduledDate:new Date(2026,11,20,12).toISOString()}];
  assert.deepEqual(selectOpenAgendaTasks(rows,monday,new Set(["optimistic"])).map(row=>row.id).sort(), ["due","inst-row","quest"]);
  assert.deepEqual(selectOpenAgendaTasks(rows,new Date(2026,11,22,12)).map(row=>row.id),["future"]);
});
