import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
registerHooks({resolve(specifier,context,nextResolve){
  if(specifier.startsWith(".")&&!specifier.endsWith(".ts")&&context.parentURL){
    const candidate=fileURLToPath(new URL(`${specifier}.ts`,context.parentURL));
    if(existsSync(candidate))return nextResolve(`${specifier}.ts`,context);
  }
  return nextResolve(specifier,context);
}});
const {canonicalizeAssistantTaskScheduleUpdate:canonical}=await import("../src/lib/assistant/taskScheduleUpdate.ts");
const backlog={type:"BACKLOG",isCompleted:false,templateId:null};
const date="2031-02-28";
const timed={taskId:"task-a",scheduledDate:date,plannedStartTime:date+"T17:00:00+05:30",plannedEndTime:date+"T18:00:00+05:30",timeZone:"Asia/Kolkata"};
test("concrete backlog scheduling adds the domain destination without changing title, tier or time",()=>{
  assert.deepEqual(canonical(backlog,timed),{valid:true,input:{...timed,type:"DAILY"}});
  assert.equal(Object.hasOwn(timed,"type"),false);
  const dateOnly={taskId:"task-a",scheduledDate:date};
  assert.deepEqual(canonical(backlog,dateOnly),{valid:true,input:{...dateOnly,type:"DAILY"}});
});
test("no implicit destination for other target types, explicit type, unschedule, tentative dates or non-scheduling edits",()=>{
  for(const target of [{...backlog,type:"WEEKLY"},{...backlog,type:"DAILY"}])assert.deepEqual(canonical(target,timed),{valid:true,input:timed});
  for(const input of [{...timed,type:"BACKLOG"},{...timed,type:"WEEKLY"},
    {taskId:"task-a",plannedDate:date},{taskId:"task-a",deadline:date},{taskId:"task-a",tier:"A"},
    {taskId:"task-a",scheduledDate:""},{taskId:"task-a",scheduledDate:null},
    {taskId:"task-a",plannedStartTime:timed.plannedStartTime,plannedEndTime:timed.plannedEndTime}])
    assert.deepEqual(canonical(backlog,input),{valid:true,input});
});
test("ambiguous, invalid, completed or template-linked backlog schedule is not converted",()=>{
  for(const input of [{...timed,repeatDays:"3"},{...timed,scheduledDate:"2031-02-30"},
    {...timed,plannedDate:"2031-03-01"},{...timed,plannedStartTime:"2031-03-01T17:00:00+05:30"},
    {...timed,plannedEndTime:null},{...timed,plannedEndTime:timed.plannedStartTime}])
    assert.equal(canonical(backlog,input).valid,false);
  for(const target of [{...backlog,isCompleted:true},{...backlog,templateId:"another"}])
    assert.equal(canonical(target,timed).valid,false);
});
test("actual approval pipeline canonicalizes at initial proposal only, inside snapshot transaction",()=>{
  const approval=readFileSync(new URL("../src/lib/assistant/approval.ts",import.meta.url),"utf8");
  assert.match(approval,/validateChanges\(tx, userId, changes, schedule, identity\?\.toolName === "update_task"\)/);
  assert.ok(approval.indexOf("canonicalizeAssistantTaskScheduleUpdate(task, change.input)")>approval.indexOf("const task = await tx.task.findFirst({ where: { userId, id: change.taskId } })"));
  assert.match(approval,/validateChanges\(tx, userId, proposal\.changes, proposal\.schedule\)/);
});
