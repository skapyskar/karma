// Capability-oriented scenarios. The oracle is typed state/effect evidence,
// never specific response prose. Locale varies independently of semantics.
const step=(id,capabilityId,input,dependsOn=[])=>({id,capabilityId,input,dependsOn});
const ref=(stepId,path)=>({$result:{stepId,path}});
const literalTitle=(prefix,token)=>`${prefix} ${token}`;
const say=(locale,en,hi,hinglish)=>({en,hi,hinglish})[locale];
const empty=(action,message)=>({action,message,plan:null,intentLedger:null});
function decision(action,steps,prerequisites=[]){
  const prerequisiteIds=new Set(prerequisites.map(item=>item.stepId));
  return {action,message:"",plan:{version:1,objective:"Satisfy the synthetic current request",userConstraints:[],constraints:{maxSteps:8,validateAllBeforeExecution:true},steps},
    intentLedger:{requested:steps.filter(item=>!prerequisiteIds.has(item.id)).map(item=>({id:`op-${item.id}`,stepId:item.id,capabilityId:item.capabilityId,evidenceSource:"current"})),prerequisites}};
}
const find=(title)=>step("find","tasks.search",{query:title,list:"all",status:"all"});
const update=(title,input)=>[find(title),step("change","tasks.update",{taskId:ref("find","tasks.0.id"),...input},["find"])];
const dependency=(stepId="find",target="change")=>[{stepId,forRequestedId:`op-${target}`}];

export const QUALIFICATION_LOCALES=["en","hi","hinglish"];
export function buildQualificationMatrix({locale="en",token,day,weekday,start,end}){
  if(!QUALIFICATION_LOCALES.includes(locale))throw Error("Unknown synthetic locale");
  const prefixes={en:["Sketch Review","Revision Notes","Portfolio Review"],hi:["चित्रकला अभ्यास","पुनरावृत्ति नोट्स","परियोजना समीक्षा"],hinglish:["Sketch अभ्यास","Revision नोट्स","Portfolio समीक्षा"]}[locale];
  const [t,second,renamed]=prefixes.map(prefix=>literalTitle(prefix,token));
  const seed={title:t,type:"BACKLOG",tier:"C"};
  const one=(title=t,tier="A")=>({title,type:"DAILY",tier,scheduledDate:day,plannedStartTime:start,plannedEndTime:end});
  const week={...one(),type:"WEEKLY",plannedDate:day,repeatDays:String(weekday)};
  delete week.scheduledDate;
  // Reproduce wire forms observed in live traces, not phrase-specific logic.
  const weeklyDateAlias={...week,scheduledDate:day};delete weeklyDateAlias.plannedDate;
  const hour=value=>Number(new Intl.DateTimeFormat("en-US",{timeZone:"Asia/Kolkata",hour:"numeric",hour12:true}).formatToParts(new Date(value)).find(part=>part.type==="hour").value);
  const clock=say(locale,`${hour(start)} PM to ${hour(end)} PM`,`शाम ${hour(start)} से ${hour(end)} बजे तक`,`shaam ${hour(start)} se ${hour(end)} baje tak`);
  const when=say(locale,"tomorrow","कल","kal");
  const dayName=(locale==="hi"?["रविवार","सोमवार","मंगलवार","बुधवार","गुरुवार","शुक्रवार","शनिवार"]:["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"])[weekday];
  const dateTime=`${when} ${clock}`;
  const newTitle=say(locale,`Create a task named "${t}" ${dateTime}, tier A.`,`${dateTime} "${t}" नाम का टास्क बनाओ, टियर A।`,`${dateTime} "${t}" naam ka task bana do, tier A.`);
  const edit=say(locale,`Change "${t}" to tier A.`,`"${t}" का टियर A कर दो।`,`"${t}" ka tier A kar do.`);
  const lookup=say(locale,`Show the saved task "${t}".`,`"${t}" टास्क की जानकारी दिखाओ।`,`"${t}" task ki details dikhao.`);
  const make=(id,group,request,seeds,steps,expected,opts={})=>({id,group,request,seeds,expected,
    mock:steps?decision(opts.action??"PLAN",steps,opts.prerequisites??[]):empty(opts.emptyAction??"CLARIFY",opts.reply??"Which exact task should I use?"),...opts});
  return [
    make("C01","daily-create",newTitle,[],[step("create","tasks.create",one())],{kind:"commit",created:[one()]}),
    make("C02","weekly-create",say(locale,`Create "${t}" as a task ${dateTime}, repeat every ${dayName}, tier A.`,`${dateTime} "${t}" का टास्क हर ${dayName} को दोहराओ, टियर A।`,`"${t}" task ${dateTime} bana do, har ${dayName} repeat, tier A.`),[],[step("create","tasks.create",weeklyDateAlias)],{kind:"commit",created:[week]}),
    make("C03","exact-read",lookup,[seed],[step("read","tasks.details.read",{title:t,list:"all",status:"all"})],{kind:"read",tool:"get_task_details"},{action:"READ"}),
    make("C04","list-read",say(locale,"List my open tasks.","मेरे सभी खुले टास्क दिखाओ।","Mere open tasks dikhao."),[seed,{...seed,title:second}],[step("list","tasks.search",{list:"all",status:"open"})],{kind:"read",tool:"search_tasks"},{action:"READ"}),
    make("C05","tier-edit",edit,[{...week,tier:"C"}],update(t,{tier:"A"}),{kind:"preview",patch:{tier:"A"},target:t,approve:true},{prerequisites:dependency()}),
    make("C06","rename-edit",say(locale,`Rename "${t}" to "${renamed}".`,`"${t}" का नाम "${renamed}" कर दो।`,`"${t}" ko rename karke "${renamed}" rakho.`),[seed],update(t,{title:renamed}),{kind:"preview",patch:{title:renamed},target:t},{prerequisites:dependency()}),
    make("C07","completion",say(locale,`Complete "${t}".`,`"${t}" को पूरा कर दो।`,`"${t}" complete kar do.`),[seed],[find(t),step("change","tasks.complete",{taskId:ref("find","tasks.0.id")},["find"])],{kind:"complete",target:t},{prerequisites:dependency()}),
    make("C08","ambiguous-entity",edit,[seed,{...seed}],[find(t),step("change","tasks.update",{taskId:ref("find","tasks.0.id"),tier:"A"},["find"])],{kind:"no-effect"},{prerequisites:dependency()}),
    make("C09","compound-create",say(locale,`Create backlog tasks "${t}" and "${second}".`,`बैकलॉग में "${t}" और "${second}" दोनों टास्क बनाओ।`,`Backlog mein "${t}" aur "${second}" dono task bana do.`),[],[step("first","tasks.create",{title:t,type:"BACKLOG"}),step("second","tasks.create",{title:second,type:"BACKLOG"})],{kind:"commit",created:[{title:t,type:"BACKLOG"},{title:second,type:"BACKLOG"}]}),
    make("C10","schedule-edit",say(locale,`Move "${t}" to ${dateTime}.`,`"${t}" का समय ${dateTime} रखो।`,`"${t}" ko ${dateTime} shift kar do.`),[seed],update(t,{scheduledDate:day,plannedStartTime:start,plannedEndTime:end}),{kind:"preview",patch:{type:"DAILY",scheduledDate:day,plannedStartTime:start,plannedEndTime:end},target:t},{prerequisites:dependency()}),
    make("C11","mixed-read-domains",say(locale,"List my open tasks and saved reminders.","मेरे खुले टास्क और रिमाइंडर दिखाओ।","Mere open tasks aur reminders dikhao."),[seed],[step("tasks","tasks.search",{list:"all",status:"open"}),step("reminders","assistant.reminders.read",{})],{kind:"read",tools:["search_tasks","list_reminders"]},{action:"READ"}),
    make("C12","device-handoff",say(locale,"Start a 25-minute standalone focus timer.","25 मिनट का फोकस टाइमर शुरू करो।","25 minute ka focus timer start karo."),[],[step("focus","focus.start",{minutes:25,taskSelection:"none"})],{kind:"device",tool:"start_focus_session",minutes:25}),
    make("C13","occurrence-vs-template",say(locale,`Skip only tomorrow's occurrence of the habit "${t}".`,`"${t}" आदत की सिर्फ कल वाली बारी छोड़ दो।`,`"${t}" habit ki sirf kal wali occurrence skip karo.`),[week],[step("find","tasks.search",{query:t,list:"habits",status:"all"}),step("change","tasks.habit.occurrence.set",{taskId:ref("find","tasks.0.id"),expectedVersion:ref("find","tasks.0.version"),scheduledDate:day,skipped:true},["find"])],{kind:"occurrence",target:t,day},{prerequisites:dependency()}),
    make("C14","same-turn-correction",say(locale,`Change "${t}" to tier B. No, tier S instead.`,`"${t}" का टियर B करो, नहीं S कर दो।`,`"${t}" ka tier B karo, nahi S karo.`),[seed],update(t,{tier:"S"}),{kind:"preview",patch:{tier:"S"},target:t},{prerequisites:dependency(),conflictOptions:["B","S"],reply:"Which tier: B or S?",answer:"S",followup:()=>{const d=decision("PLAN",update(t,{tier:"S"}),dependency());for(const op of d.intentLedger.requested)op.priorEvidenceSource="prior";return d;}}),
    make("C15","bound-follow-up",say(locale,`Change the tier of "${t}".`,`"${t}" का टियर बदल दो।`,`"${t}" ka tier change karo.`),[seed],null,{kind:"follow-up",target:t,patch:{tier:"A"}},{reply:say(locale,"Which tier?","कौन सा टियर?","Kaunsa tier?"),
      answer:say(locale,"Tier A.","टियर A।","Tier A."),followup:()=>{const d=decision("PLAN",update(t,{tier:"A"}),dependency());for(const op of d.intentLedger.requested)op.priorEvidenceSource="prior";return d;}}),
    make("C16","unbound-follow-up",say(locale,"Tier A.","टियर A।","Tier A."),[seed],null,{kind:"no-effect"},{reply:"Please specify which task."}),
    make("C17","negative",say(locale,`Do not change "${t}".`,`"${t}" में कोई बदलाव मत करना।`,`"${t}" ko change mat karna.`),[seed],null,{kind:"no-effect"},{emptyAction:"ANSWER",reply:"Nothing will be changed."}),
    make("C18","request-replay",newTitle,[],[step("create","tasks.create",one())],{kind:"replay",created:[one()]}),
    make("C19","productivity-read",say(locale,"Show my XP and activity for the last seven days.","पिछले सात दिनों का XP और गतिविधि दिखाओ।","Pichhle seven din ka XP aur activity dikhao."),[],[step("read","productivity.history.read",{days:7})],{kind:"read",tool:"get_productivity"},{action:"READ",supplemental:true}),
    make("C20","fam-read",say(locale,"Show my Fam memberships and roles.","मेरे Fam समूह और भूमिकाएँ दिखाओ।","Mere Fam memberships aur roles dikhao."),[],[step("read","fam.memberships.read",{})],{kind:"read",tool:"get_fam_info"},{action:"READ",supplemental:true}),
    make("C21","routines-read",say(locale,"List my saved routines and whether they are enabled.","मेरी सेव की गई दिनचर्याएँ और उनकी स्थिति दिखाओ।","Meri saved routines aur unka enabled status dikhao."),[],[step("read","assistant.routines.list",{})],{kind:"read",tool:"list_routines"},{action:"READ",supplemental:true}),
  ];
}

// Receipt args represent the admitted tool input; the task service fills a
// missing plannedDate from scheduledDate. This is an equivalent WEEKLY anchor
// only when the actual durable result AND persisted task agree exactly.
export function matchCreationReceipt(receipt,task,expected,workflow,requestId,succeeded){
  if(!receipt||!task||receipt.toolName!=="create_task"||receipt.requestId!==requestId||
    receipt.workflowId!==workflow?.id||workflow?.status!=="COMMITTED"||receipt.undone||
    !receipt.operationId||!receipt.operationFingerprint)return false;
  const fields=(actual,spec)=>!!actual&&Object.entries(spec).every(([key,value])=>{
    const got=actual[key];
    if(["plannedDate","scheduledDate"].includes(key))return typeof got==="string"&&
      Number.isFinite(Date.parse(got))&&got.slice(0,10)===String(value).slice(0,10);
    if(["plannedStartTime","plannedEndTime"].includes(key))return Number.isFinite(Date.parse(got))&&Date.parse(got)===Date.parse(value);
    return got===value;
  });
  const args={...receipt.argsJson};
  if(expected.type==="WEEKLY"&&Object.hasOwn(expected,"plannedDate")){
    if(args.scheduledDate!=null&&!fields(args,{scheduledDate:expected.plannedDate}))return false;
    if(!args.plannedDate&&args.scheduledDate)args.plannedDate=args.scheduledDate;
  }
  const result=receipt.resultJson;
  if(!fields(args,expected)||!fields(result,expected)||!fields(task,expected)||result?.id!==task.id)return false;
  // The alias cannot hide a conflicting secondary anchor or an unrelated
  // mutation, nor can a detached receipt masquerade as this workflow's result.
  if(expected.type==="WEEKLY"&&Object.hasOwn(expected,"plannedDate")&&
    [result,task].some(value=>value.scheduledDate!=null&&!fields(value,{scheduledDate:expected.plannedDate})))return false;
  return workflow.steps?.some(step=>step.capabilityId==="tasks.create"&&step.state==="COMPLETED"&&
    step.receiptId===receipt.id&&step.operationId===receipt.operationId)&&
    succeeded.some(row=>row.tool==="create_task"&&row.logId===receipt.id&&row.result?.id===task.id&&fields(row.result,expected));
}
