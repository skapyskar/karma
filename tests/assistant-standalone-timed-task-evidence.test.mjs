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
const {parseStandaloneTimedTaskEvidence: parse, standaloneTimedTaskMatches: matches} = await import("../src/lib/assistant/standaloneTimedTaskEvidence.ts");
const now = new Date("2030-12-30T20:30:00Z"), zone = "Asia/Kolkata", tomorrow = "2031-01-01";
test("fully consumed quoted named creation supports new activities, scripts, order, periods and tiers",()=>{
  for(const [message,title,startMinutes,endMinutes,tier] of [
    ["कल शाम ६ बजे से ७ बजे तक एक बार के लिए “तैराकी” नाम का टास्क बनाओ, टियर बी।","तैराकी",1080,1140,"B"],
    ["कल सुबह 9 बजे से 10 बजे तक एक बार के लिए “रियाज़” नाम का टास्क बनाओ, टियर ए।","रियाज़",540,600,"A"],
    ["कल दोपहर 3:15 से 4 बजे का “भाषा अभ्यास” नाम का नया काम रख दो, प्राथमिकता B।","भाषा अभ्यास",915,960,"B"],
    ['Create a one-time task named "Revision" tomorrow, from 2:05 PM to 2:50 PM, tier C.',"Revision",845,890,"C"],
    ['Kal सुबह 8 se 8:30 tak “Cycle Practice” naam ka one-time task add karo, tier C.',"Cycle Practice",480,510,"C"],
    ['Add task called "Sketch" 16:30–17:45 on 2031-01-01.',"Sketch",990,1065,undefined],
    ['“कल शाम” नाम का टास्क बना दो, कल सुबह 8 से 9 बजे तक।',"कल शाम",480,540,undefined],
  ]) {
    const e=parse(message,now,zone);
    assert.ok(e,message);
    assert.deepEqual({title:e.title,scheduledDate:e.scheduledDate,startMinutes:e.startMinutes,endMinutes:e.endMinutes,tier:e.tier},
      {title,scheduledDate:tomorrow,startMinutes,endMinutes,tier},message);
    assert.equal(Date.parse(e.plannedStartTime),Date.parse(tomorrow+"T00:00:00+05:30")+startMinutes*60000);
    const input={title,type:"DAILY",scheduledDate:tomorrow,plannedStartTime:e.plannedStartTime,plannedEndTime:e.plannedEndTime,...(tier?{tier}:{})};
    assert.equal(matches(input,e,zone),true,message);
    for(const changes of [{type:"WEEKLY",repeatDays:"1"},{title:"Other"},{scheduledDate:"2030-12-31"},{tier:tier==="A"?"B":"A"},{category:"LIFE"},{plannedStartTime:e.plannedEndTime}]) {
      assert.equal(matches({...input,...changes},e,zone),false,JSON.stringify(changes));
    }
  }
});
test("negative, hypothetical, unbound, contradictory, multi-operation, and unfamiliar residue abstain",()=>{
  for(const message of [
    'Do not create a task named "Practice" tomorrow 4 PM to 5 PM.',
    'अगर मैं कहूँ “Practice” नाम का टास्क बनाओ कल शाम 6 से 7 तक तो?',
    'क्या “Study” नाम का टास्क बनाओ कल शाम 6 से 7 बजे तक?',
    'कल शाम 6 से 7 बजे तक “Practice” नाम का टास्क मत बनाओ।',
    'कल शाम 6 से 7 बजे तक “Practice” नाम का टास्क बनाओ और म्यूजिक चलाओ।',
    'कल शाम 6 से 7 बजे तक “Practice” नाम का टास्क बनाओ टियर ए, टियर सी।',
    'कल शाम 6 से 7 बजे तक “Practice” नाम का टास्क बनाओ हर बुधवार।',
    'कल शाम 6 से 7 बजे तक “Practice” नाम का टास्क बनाओ रोज़।',
    'कल शाम 6 से 7 बजे तक “Practice” नाम का टास्क बनाओ आज।',
    'कल 6 से 7 बजे तक “Practice” नाम का टास्क बनाओ।',
    'कल शाम 6 बजे तक “Practice” नाम का टास्क बनाओ।',
    'कल सुबह 6 PM से 7 PM बजे तक “Practice” नाम का टास्क बनाओ।',
    'Create task named "Practice" tomorrow from 4 PM to 5 PM if free.',
    'Create task named "Practice" tomorrow from 4 PM to 5 PM and delete task named "Other".',
    'Create task named "Practice" tomorrow from 4 PM to 5 PM in the backlog.',
    'Create task named "Practice" tomorrow from 4 PM to 5 PM. Explain it.',
    'Create task named “Practice" tomorrow from 4 PM to 5 PM.',
    'Create task named "Practice" 2029-12-01 from 4 PM to 5 PM.',
  ]) assert.equal(parse(message,now,zone),null,message);
});
test("DST overlap and gap are not inferred; unambiguous wall time preserves differing offsets",()=>{
  const march=new Date("2031-03-01T00:00:00Z"), november=new Date("2031-10-30T00:00:00Z"), ny="America/New_York";
  assert.equal(parse('Create task named "Test" 2031-03-09 from 02:15 to 03:15',march,ny),null);
  assert.equal(parse('Create task named "Test" 2031-11-02 from 01:15 to 02:15',november,ny),null);
  const good=parse('Create task named "Test" 2031-11-02 from 03:15 to 04:15',november,ny);
  assert.equal(good?.plannedStartTime,"2031-11-02T08:15:00.000Z");
});

test("unquoted name relation is independently anchored for speech transcripts",()=>{
  for(const [message,title] of [
    ["कल शाम 6 बजे से 7 बजे तक एक बार के लिए तैराकी नाम का टास्क बनाओ, टियर बी।","तैराकी"],
    ["कल सुबह 9 बजे से 10 बजे तक रियाज़ नाम का टास्क बनाओ, टियर ए।","रियाज़"],
    ["कल दोपहर 3:15 से 4 बजे का भाषा अभ्यास नाम का नया काम रख दो, प्राथमिकता B।","भाषा अभ्यास"],
    ["Create a one-time task named Revision Notes tomorrow, from 2:05 PM to 2:50 PM, tier C.","Revision Notes"],
    ["Kal सुबह 8 se 8:30 tak Cycle Practice naam ka one-time task add karo, tier C.","Cycle Practice"],
    ["मेरा कल शाम 6 से 7 बजे तक का एक टास्क ऐड कर दो जिसका नाम जिम हो।","जिम"],
    ["मेरा कल शाम 6 से 7 बजे तक का एक टास्क ऐड कर दो जिसका नाम जिम हो, टियर ए।","जिम"],
  ]) assert.equal(parse(message,now,zone)?.title,title,message);
});
test("unquoted names cannot consume an action, condition, timing or ambiguous clause",()=>{
  for(const message of [
    "Create a task named Yoga and delete task Study tomorrow from 4 PM to 5 PM.",
    "Create a task named Yoga if free tomorrow from 4 PM to 5 PM.",
    "Create a task named Yoga tomorrow morning tomorrow from 4 PM to 5 PM.",
    "Create a task named Yoga Tuesday tomorrow from 4 PM to 5 PM.",
    "Create a task named Tomorrow tomorrow from 4 PM to 5 PM.",
    "Create a task named Yoga2 tomorrow from 4 PM to 5 PM.",
    "Create a task named Yoga or Stretching tomorrow from 4 PM to 5 PM.",
    "Create a task named Yoga, called Stretching tomorrow from 4 PM to 5 PM.",
    "Create a task named Yoga. Delete Study tomorrow from 4 PM to 5 PM.",
    "Pretend to create a task named Yoga tomorrow from 4 PM to 5 PM.",
    "Do not create a task named Yoga tomorrow from 4 PM to 5 PM.",
    "Create a task Yoga tomorrow from 4 PM to 5 PM.",
    "कल शाम 6 से 7 बजे तक जिम और पढ़ाई नाम का टास्क बनाओ।",
    "कल शाम 6 से 7 बजे तक जिम मत नाम का टास्क बनाओ।",
    "कल शाम 6 से 7 बजे तक जिम कल नाम का टास्क बनाओ।",
    "कल शाम 6 से 7 बजे तक का टास्क जिसका नाम जिम हो।",
  ]) assert.equal(parse(message,now,zone),null,message);
});

test("classifier-bound complete direct-object creation reuses exact scope without enabling initial bypass",async()=>{
  const {parseClassifierBoundStandaloneTimedTaskEvidence: bound}=await import("../src/lib/assistant/standaloneTimedTaskEvidence.ts");
  for(const [message,title,start,end,tier] of [
    ["Add a one-time task Rowing Practice tomorrow, 4 PM to 4:45 PM, tier B.","Rowing Practice",960,1005,"B"],
    ["Create a task Guitar Study on 2031-01-01, 2:05 PM to 2:50 PM, priority A.","Guitar Study",845,890,"A"],
    ['Add task "Physics Notes 2" tomorrow morning 8:30 to 9:15.',"Physics Notes 2",510,555,undefined],
    ["कल शाम 6 से 7 बजे तक योग का टास्क बनाओ, टियर ए।","योग",1080,1140,"A"],
    ["Kal सुबह 8 se 8:30 tak Cycle Practice ka task add karo, tier C.","Cycle Practice",480,510,"C"],
  ]) {
    assert.equal(parse(message,now,zone),null,message);
    const e=bound(message,title,now,zone);
    assert.ok(e,message);
    assert.deepEqual([e.title,e.scheduledDate,e.startMinutes,e.endMinutes,e.tier],[title,tomorrow,start,end,tier],message);
    assert.equal(matches({title,type:"DAILY",scheduledDate:tomorrow,plannedStartTime:e.plannedStartTime,
      plannedEndTime:e.plannedEndTime,...(tier?{tier}:{})},e,zone),true);
  }
});
test("classifier-selected substring never grants a partial, ambiguous or unrelated direct action",async()=>{
  const {parseClassifierBoundStandaloneTimedTaskEvidence: bound}=await import("../src/lib/assistant/standaloneTimedTaskEvidence.ts");
  for(const [message,title] of [
    ["Add a task Rowing Practice tomorrow, 4 PM to 5 PM.","Practice"],
    ["Add a task Rowing Practice tomorrow, 4 PM to 5 PM.","Row"],
    ["Add a task Rowing Practice tomorrow, 4 PM to 5 PM.","rowing practice"],
    ["Add a task Rowing Practice tomorrow, 4 PM to 5 PM.","Different"],
    ["Add a task Rowing Practice Rowing Practice tomorrow, 4 PM to 5 PM.","Rowing Practice"],
    ["Tell me how to add a task Rowing Practice tomorrow, 4 PM to 5 PM.","Rowing Practice"],
    ["Do not add a task Rowing Practice tomorrow, 4 PM to 5 PM.","Rowing Practice"],
    ["Add task Rowing Practice tomorrow, 4 PM to 5 PM, if free.","Rowing Practice"],
    ["Add task Rowing and delete Study tomorrow, 4 PM to 5 PM.","Rowing and delete Study"],
    ["Add task Rowing Practice tomorrow, 4 PM to 5 PM, and start music.","Rowing Practice"],
    ["Add task Rowing Practice tomorrow, 4 PM to 5 PM, daily.","Rowing Practice"],
    ["Add task Rowing Practice tomorrow, 4 PM to 5 PM, tier A tier C.","Rowing Practice"],
    ["Add task Tomorrow tomorrow, 4 PM to 5 PM.","Tomorrow"],
    ['Add task "Rowing Practice" tomorrow, 4 PM to 5 PM.',"Practice"],
    ['Add task “Rowing Practice" tomorrow, 4 PM to 5 PM.',"Rowing Practice"],
    ["Add task Rowing Practice tomorrow, 4 to 5 baje.","Rowing Practice"],
    ["कल योग का टास्क मत बनाओ शाम 6 से 7 बजे तक।","योग"],
    ["कल योग का टास्क बनाओ शाम 6 से 7 बजे तक और संगीत चलाओ।","योग"],
    ["I will do Rowing Practice tomorrow, 4 PM to 5 PM.","Rowing Practice"],
  ]) assert.equal(bound(message,title,now,zone),null,message);
});
