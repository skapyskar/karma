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

test("recurrence conflicts distinguish a repeat weekday from a start date and negations", async()=>{
  const {hasConflictingTaskRecurrence,hasTaskScheduleReference}=await import("../src/lib/assistant/taskScheduleEvidence.ts");
  for(const phrase of [
    "Add a task named Yoga every Monday daily",
    "हर शुक्रवार रोज़ शाम 7 से 8 बजे टास्क रख दो",
    "Set a recurring habit each Tuesday and daily",
    "Create a task daily on Wednesday",
    "Create a habit weekdays and every day",
  ]) assert.equal(hasConflictingTaskRecurrence(phrase),true,phrase);
  for(const phrase of [
    "Add a habit daily starting Wednesday",
    "Create a task every Wednesday, not daily",
    "हर बुधवार, रोज़ नहीं",
    "Create a task named “every Wednesday” daily",
  ]) assert.equal(hasConflictingTaskRecurrence(phrase),false,phrase);
  assert.equal(hasTaskScheduleReference("हर बुधवार रोज़ शाम 7 बजे टास्क रिपीट कर दो"),true);
  assert.equal(hasTaskScheduleReference("Explain the word “task”"),false);
  assert.equal(valid(task("Study","18:00","19:00",{type:"WEEKLY",repeatDays:"0,1,2,3,4,5,6"}),"Add Study every day starting Wednesday tomorrow from 6 PM to 7 PM"),null);
});

test("explicit relative-date assertions detect local midnight rollover; spoken weekdays still validate",async()=>{
  const {hasConflictingRelativeDateAssertion}=await import("../src/lib/assistant/taskScheduleEvidence.ts");
  const midnight=new Date("2026-12-29T19:16:14Z");
  assert.equal(hasConflictingRelativeDateAssertion("कल शाम 6 से 7 बजे अभ्यास का टास्क रखो। कल है 30 दिसंबर और वेडनेसडे। हर वेडनेसडे रिपीट हो।",midnight,zone),true);
  assert.equal(hasConflictingRelativeDateAssertion("कल है 30 दिसंबर",midnight,"UTC"),false);
  assert.equal(hasConflictingRelativeDateAssertion("tomorrow is December 31, 2026",midnight,zone),false);
  assert.equal(hasConflictingRelativeDateAssertion("tomorrow is December 31, 2027",midnight,zone),true);
  assert.equal(hasConflictingRelativeDateAssertion("tomorrow is January 1",now,zone),false);
  assert.equal(hasConflictingRelativeDateAssertion("Create a task named “tomorrow is January 2”",now,zone),false);
  assert.equal(hasConflictingRelativeDateAssertion("Create a task tomorrow ending on January 2",now,zone),false);
  const message="कल शाम 6 से 7 बजे अभ्यास का टास्क रखो। कल है 1 जनवरी। हर वेडनेसडे रिपीट हो।";
  const correct=task("अभ्यास","18:00","19:00",{type:"WEEKLY",repeatDays:"3"});
  assert.equal(valid(correct,message),null);
  assert.match(valid({...correct,repeatDays:"4"},message),/repeat days/);
  assert.match(valid(correct,message.replace("1 जनवरी","2 जनवरी")),/dates conflict/);
});

test("positive singleton weekly evidence binds relative date, clock and literal repeat weekdays", async()=>{
  const {extractExplicitWeeklyTaskSchedule: extract}=await import("../src/lib/assistant/taskScheduleEvidence.ts");
  // In Asia/Kolkata this instant is Wednesday, 2031-01-01.
  const wednesday=new Date("2030-12-31T20:30:00Z");
  const expected={plannedDate:"2031-01-01",startMinutes:1080,endMinutes:1140,repeatDays:"3"};
  assert.deepEqual(extract("मेरा आज शाम 6 से 7 बजे तक का जिम का टाइम है, उसको मेरे टास्क में ऐड कर दो एंड ये भी मेक श्योर करना कि हर वेडनेसडे ये टास्क रिपीट हो।","जिम",wednesday,zone),expected);
  assert.deepEqual(extract("Today create my Painting task from 6 PM to 7 PM, repeat every Wednesday.","Painting",wednesday,zone),expected);
  assert.deepEqual(extract("कल शाम ६ से ७ बजे तक तैराकी का टास्क रख दो हर बुधवार","तैराकी",now,zone),expected);
  assert.deepEqual(extract("Create a Sketch task tomorrow, 18:00–19:00, weekly on Wednesday and Friday","Sketch",now,zone),{...expected,repeatDays:"3,5"});
  assert.deepEqual(extract('Tomorrow create a task titled "Morning Review" from 6 PM to 7 PM and repeat every Wednesday.' ,"Morning Review",now,zone),expected);
});
test("weekly evidence abstains on unresolved, conflicting or extra recurrence/date/clock constraints",async()=>{
  const {extractExplicitWeeklyTaskSchedule: extract}=await import("../src/lib/assistant/taskScheduleEvidence.ts");
  const wednesday=new Date("2030-12-31T20:30:00Z");
  for(const phrase of [
    "Create a Sketch task today from 6 PM to 7 PM, repeat on Wednesday", // no frequency anchor
    "Create a Sketch task from 6 PM to 7 PM every Wednesday", // no explicit first date
    "Create a Sketch task tomorrow from 6 PM to 7 PM every Wednesday", // date mismatch
    "Create a Sketch task today from 6 PM to 7 PM every Thursday",
    "Create a Sketch task today from 6 PM to 7 PM every Wednesday daily",
    "Create a Sketch task today from 6 PM to 7 PM every other Wednesday",
    "Create a Sketch task today from 6 PM to 7 PM every Wednesday except holidays",
    "Create a Sketch task today from 6 PM to 7 PM every Wednesday or Friday",
    "Create a Sketch task today from 6 PM to 7 PM every Wednesday and obscureday",
    "Create a Sketch task today from 6 PM to 7 PM every Wednesday every week",
    "Create a Sketch task today from 6 PM to 7 PM every Wednesday for 3 weeks",
    "Create a Sketch task today from 6 PM to 7 PM and 8 PM to 9 PM every Wednesday",
    "Create a Sketch task today from 6 to 7 baje every Wednesday",
    "Create a Sketch task today morning from 6 PM to 7 PM every Wednesday",
    "Create a Sketch task today tomorrow from 6 PM to 7 PM every Wednesday",
    "Create a Sketch task today from 6 PM to 7 PM every Wednesday, Sketch",
  ]) assert.equal(extract(phrase,"Sketch",wednesday,zone),null,phrase);
});

test("weekly exact evidence rejects a tomorrow start that service projection cannot represent today",async()=>{
  const {extractExplicitWeeklyTaskSchedule:extract}=await import("../src/lib/assistant/taskScheduleEvidence.ts");
  // now is local Tuesday Dec 31; tomorrow is Wednesday Jan 1.
  const text="Create a Sketch task tomorrow, 6 PM to 7 PM, repeat every Tuesday and Wednesday.";
  assert.equal(extract(text,"Sketch",now,zone),null);
  assert.equal(extract('Create task "Sketch Notes" tomorrow, 6 PM to 7 PM every Wednesday',"Sketch",now,zone),null);
  assert.equal(extract('Create task “Sketch tomorrow, 6 PM to 7 PM every Wednesday',"Sketch",now,zone),null);
  assert.equal(extract("Tomorrow create task Morning Review from 6 PM to 7 PM every Wednesday","Morning Review",now,zone),null);
  assert.equal(extract('Tomorrow create task "Morning Review" from 6 PM to 7 PM every Wednesday',"Morning Review",now,zone)?.repeatDays,"3");
  const ask="कल शाम 6 से 7 बजे तक Sketch का टास्क हर बुधवार";
  const good=task("Sketch","18:00","19:00",{type:"WEEKLY",repeatDays:"3",plannedDate:tomorrow});
  assert.equal(valid(good,ask),null);
  assert.match(valid({...good,scheduledDate:"2030-12-31"},ask),/date fields conflict/);
});

test("compact weekly proof consumes the complete standalone create and rejects unknown options", async()=>{
  const {hasFullyBoundWeeklyTaskCreation: whole}=await import("../src/lib/assistant/taskScheduleEvidence.ts");
  const wednesday=new Date("2030-12-31T20:30:00Z");
  const physical="मेरा आज शाम 6 से 7 बजे तक का जिम का टाइम है, उसको मेरे टास्क में ऐड कर दो एंड ये भी मेक श्योर करना कि हर वेडनेसडे ये टास्क रिपीट हो।";
  assert.equal(whole(physical,"जिम",wednesday,zone),true);
  assert.equal(whole("कल से हर बुधवार शाम 5 से 6 बजे तक चित्रकला अभ्यास का टास्क बनाओ, टियर ए।","चित्रकला अभ्यास",now,zone,"A"),true);
  assert.equal(whole("Today create my Painting task from 6 PM to 7 PM, repeat every Wednesday.","Painting",wednesday,zone),true);
  assert.equal(whole("Create a Sketch task tomorrow, 18:00–19:00, weekly on Wednesday and Friday","Sketch",now,zone),true);
  assert.equal(whole("कल शाम 6 से 7 बजे तक तैराकी का टास्क रख दो हर बुधवार टियर बी","तैराकी",now,zone,"B"),true);
  for(const [text,title,tier] of [
    [physical+" और म्यूजिक बजाओ","जिम",undefined],
    [physical.replace("ऐड कर दो","ऐड मत कर दो"),"जिम",undefined],
    ["Tell me whether a Sketch task today from 6 PM to 7 PM every Wednesday makes sense","Sketch",undefined],
    ["Create a Sketch task today from 6 PM to 7 PM every Wednesday in category LIFE","Sketch",undefined],
    ["Create a Sketch task today from 6 PM to 7 PM every Wednesday at the library","Sketch",undefined],
    ["Create a Sketch task today from 6 PM to 7 PM every Wednesday with notes read chapter","Sketch",undefined],
    ["Create a Sketch task today from 6 PM to 7 PM every Wednesday tier A","Sketch","B"],
    ["Create a Sketch task today from 6 PM to 7 PM every Wednesday tier A","Sketch",undefined],
    ["Create a Sketch task today from 6 PM to 7 PM every Wednesday and complete task Study","Sketch",undefined],
  ]) assert.equal(whole(text,title,wednesday,zone,tier),false,text);
});

test("independent positive weekly creation derives one actual title without a classifier",async()=>{
  const {extractIndependentWeeklyTaskCreation: independent}=await import("../src/lib/assistant/taskScheduleEvidence.ts");
  const wednesday=new Date("2030-12-31T20:30:00Z");
  const expected={title:"जिम",plannedDate:"2031-01-01",startMinutes:1080,endMinutes:1140,repeatDays:"3"};
  const physical="मेरा आज शाम 6 से 7 बजे तक का जिम का टाइम है, उसको मेरे टास्क में ऐड कर दो एंड ये भी मेक श्योर करना कि हर वेडनेसडे ये टास्क रिपीट हो।";
  assert.deepEqual(independent(physical,wednesday,zone),expected);
  for(const [phrase,title,tier] of [
    ["कल से हर बुधवार शाम 6 से 7 बजे तक चित्रकला अभ्यास का टास्क बनाओ, टियर ए।","चित्रकला अभ्यास","A"],
    ["Tomorrow create a task named Graph Revision from 6 PM to 7 PM, repeat every Wednesday, tier B.","Graph Revision","B"],
    ["Tomorrow add Graph Revision task from 6 PM to 7 PM, repeat every Wednesday.","Graph Revision",undefined],
    ["Tomorrow create task Graph Revision from 6 PM to 7 PM, weekly on Wednesday.","Graph Revision",undefined],
    ['Tomorrow create a task named "Advanced Graph Theory Practice Session" from 6 PM to 7 PM every Wednesday.',"Advanced Graph Theory Practice Session",undefined],
    ['Tomorrow create task "Morning Review" from 6 PM to 7 PM every Wednesday.',"Morning Review",undefined],
  ]) assert.deepEqual(independent(phrase,now,zone),{...expected,title,...(tier&&{tier})},phrase);
  const long="कल से हर बुधवार शाम 6 से 7 बजे तक Advanced Graph Theory Practice Session का टास्क बनाओ, टियर ए।";
  assert.equal(independent(long,now,zone),null);
  const {hasFullyBoundWeeklyTaskCreation: checked}=await import("../src/lib/assistant/taskScheduleEvidence.ts");
  assert.equal(checked(long,"Advanced Graph Theory Practice Session",now,zone,"A"),true);
});
test("independent weekly proof cannot swallow an extra effect or assume title/action/recurrence",async()=>{
  const {extractIndependentWeeklyTaskCreation: independent}=await import("../src/lib/assistant/taskScheduleEvidence.ts");
  const wednesday=new Date("2030-12-31T20:30:00Z");
  const bad=[
    "I go to gym today every Wednesday 6 PM to 7 PM",
    "मेरा आज शाम 6 से 7 बजे तक का जिम का टाइम है हर बुधवार",
    "Don't create \"Morning Yoga\" today every Wednesday 6 PM to 7 PM",
    "Explain \"add gym today every Wednesday 6–7 PM\"",
    "Add task Gym today every Wednesday 6–7 PM then start music",
    "Add task Gym today every Wednesday 6–7 PM at Green Park",
    "Add task Gym and delete Study today every Wednesday 6–7 PM",
    "Add \"Gym\" today every Monday through Friday 6–7 PM",
    "Add \"Gym\" today every weekday except Friday 6–7 PM",
    "Add task Gym today every Wednesday daily 6–7 PM",
    "Add task Wednesday today every Wednesday 6–7 PM",
    "Add task Gym tomorrow every Wednesday 6–7 PM",
    "Add task Gym Wednesdays starting next Wednesday 6–7 PM",
    "Add task Gym today every Wednesday 11 PM to 1 AM",
    "Add task Gym today every Wednesday 3 PM to 4 PM and Thursday 4 PM to 5 PM",
    "Add task Gym Gym today every Wednesday 6–7 PM; remove Gym",
    "Add task “Gym\" today every Wednesday 6–7 PM",
    "Add task Gym today every Wednesday 6–7 PM tier A tier C",
    "Add task Gym today every Wednesday 6–7 PM with notes leg day",
    "Add task Gym biweekly today every Wednesday 6–7 PM",
    "Add task Gym twice today every Wednesday 6–7 PM",
    "Add task two Gym today every Wednesday 6–7 PM",
  ];
  for(const phrase of bad) assert.equal(independent(phrase,wednesday,zone),null,phrase);
});
