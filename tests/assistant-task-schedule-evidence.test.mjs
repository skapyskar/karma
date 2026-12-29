import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier.startsWith(".") && !specifier.endsWith(".ts") && context.parentURL) {
    const candidate = fileURLToPath(new URL(`${specifier}.ts`, context.parentURL));
    if (existsSync(candidate)) return nextResolve(`${specifier}.ts`, context);
  }
  return nextResolve(specifier, context);
} });
const {validateLiteralTaskSchedule} = await import("../src/lib/assistant/taskScheduleEvidence.ts");
const now = new Date("2030-12-30T20:30:00Z"), zone = "Asia/Kolkata", tomorrow = "2031-01-01";
function task(title,start,end,extra={}) {return {title,type:"DAILY",scheduledDate:tomorrow,plannedStartTime:`${tomorrow}T${start}:00+05:30`,plannedEndTime:`${tomorrow}T${end}:00+05:30`,...extra};}
const valid=(input,message)=>validateLiteralTaskSchedule(input,message,zone,now);
test("date and clock constraints are extracted compositionally across scripts, title order and numeral forms",()=>{
  for(const [message,title,start,end] of [
    ["कल शाम ४ से ५ बजे तक बैडमिंटन नाम का एक टास्क ऐड कर दो।","बैडमिंटन","16:00","17:00"],
    ["Kal subah 8 se 9 baje tak Swimming naam ka task add kar do.","Swimming","08:00","09:00"],
    ["Add task Cycling tomorrow from 4 PM to 5 PM.","Cycling","16:00","17:00"],
    ["Create a task named Reading tomorrow 16:30–17:45","Reading","16:30","17:45"],
    ["मेरा कल शाम 6 से 7 बजे तक का एक टास्क ऐड कर दो जिसका नाम योग हो।","योग","18:00","19:00"],
  ]) {
    assert.equal(valid(task(title,start,end),message),null,message);
    assert.match(valid(task(title,"04:00","05:00"),message)??"",/clock range/,message);
    assert.match(valid(task(title,start,end,{scheduledDate:"2030-12-31"}),message)??"",/date/,message);
    assert.match(valid(task(title,start,end,{type:"WEEKLY",repeatDays:"3"}),message)??"",/recurr/,message);
  }
});
test("ISO date is not parsed as a clock range; recurrence cannot collapse to a single occurrence",()=>{
  const q="2031-01-01 से हर बुधवार तैराकी नाम का टास्क रख दो शाम 5 से 6 बजे तक";
  const correct=task("तैराकी","17:00","18:00",{type:"WEEKLY",repeatDays:"3"});
  assert.equal(valid(correct,q),null);
  assert.match(valid({...correct,repeatDays:"0,1,2,3,4,5,6"},q),/repeat days/);
  assert.match(valid({...correct,type:"DAILY"},q),/repeat days/);
  assert.match(valid(correct,q+" रोज़"),/conflict/);
});
test("titles and timezone offsets are evidence, not inferred schedule commands",()=>{
  assert.equal(valid({title:"Tomorrow",type:"DAILY"},"Create a task named Tomorrow"),null);
  assert.equal(valid({...task("Study","16:00","17:00"),plannedStartTime:"2031-01-01T10:30:00Z",plannedEndTime:"2031-01-01T11:30:00Z"},"Add Study tomorrow from 4 PM to 5 PM"),null);
  assert.match(valid(task("Study","16:00","17:00"),"Add Study tomorrow from 4 to 5 बजे"),/ambiguous/);
});
