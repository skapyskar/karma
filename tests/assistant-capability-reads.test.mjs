import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
registerHooks({resolve(s,c,n){if(s.startsWith('.')&&!s.endsWith('.ts')&&c.parentURL&&existsSync(fileURLToPath(new URL(`${s}.ts`,c.parentURL))))return n(`${s}.ts`,c);return n(s,c);}});
const {readSavedRoutines,readSavedAvailability,readAssistantWorkflowStatus,readTaskDetails,readProactiveRules}=await import('../src/lib/assistant/capabilityReads.ts');
const {registerAssistantCapabilities,capabilitiesForDiscoveredContext,validateCapabilityInput}=await import('../src/lib/assistant/capabilityRegistry.ts');
const {validateWorkflowPlan}=await import('../src/lib/assistant/workflowPlan.ts');
const now=new Date('2026-12-28T00:00:00Z');
const profile={version:1,timeZone:'Asia/Kolkata',weeklyWindows:[{days:[1,2],start:'09:00',end:'10:00'}],dateOverrides:[{date:'2026-12-28',windows:[]}]};
const settings=(value)=>({assistantSettings:{findUnique:async query=>{assert.deepEqual(query,{where:{userId:'a'},select:{availabilityProfile:true}});return value;}}});
const routines=[{name:'A',enabled:true,version:2,stepsJson:{private:'excluded'}},{name:'B',enabled:false,version:1},{name:'C',enabled:true,version:1}];
test('routine page is account scoped, minimal, stable and reports truncation',async()=>{
 const client={assistantRoutine:{findMany:async query=>{assert.deepEqual(query,{where:{userId:'a',deletedAt:null},orderBy:[{normalizedName:'asc'},{id:'asc'}],skip:0,take:3,select:{name:true,enabled:true,version:true}});return routines;}}};
 const out=await readSavedRoutines(client,'a',2,0);assert.deepEqual(out.routines,[{name:'A',enabled:true,version:2},{name:'B',enabled:false,version:1}]);assert.equal(out.nextOffset,2);assert.equal(out.mayBeTruncated,true);assert.doesNotMatch(JSON.stringify(out),/private/);
});
test('routine end-of-pagination does not invent an offset and invalid bounds do not read',async()=>{
 const client={assistantRoutine:{findMany:async()=>[{name:'A',version:1,enabled:true}]}};
 assert.equal((await readSavedRoutines(client,'a',2,1000)).hasMore,false);
 for(const [l,o] of [[21,0],[1,1001],[0,0],[1,-1],[1.5,0]])await assert.rejects(readSavedRoutines({},'a',l,o),/Invalid routine page/);
});
test('availability uses saved account profile and date overrides, not guessed free time',async()=>{
 const out=await readSavedAvailability(settings({availabilityProfile:profile}),'a',2,now);assert.equal(out.configured,true);assert.equal(out.timeZone,'Asia/Kolkata');assert.deepEqual(out.windows,[{start:'2026-12-29T03:30:00.000Z',end:'2026-12-29T04:30:00.000Z'}]);assert.match(out.message,/do not subtract/);
});
test('missing and invalid availability never imply a free calendar',async()=>{
 const out=await readSavedAvailability(settings(null),'a',7,now);assert.equal(out.configured,false);assert.match(out.message,/does not mean/);
 await assert.rejects(readSavedAvailability(settings({availabilityProfile:{}}),'a',7,now),/invalid/);
 await assert.rejects(readSavedAvailability({},'a',15,now),/horizon/);
});
test('cancelled reads do not dispatch or deliver stale data',async()=>{
 const c=new AbortController();c.abort();await assert.rejects(readSavedRoutines({},'a',1,0,c.signal),/cancelled/);await assert.rejects(readSavedAvailability({},'a',7,now,c.signal),/cancelled/);
 const d=new AbortController();await assert.rejects(readSavedRoutines({assistantRoutine:{findMany:async()=>{d.abort();return routines;}}},'a',2,0,d.signal),/cancelled/);
 const e=new AbortController();await assert.rejects(readSavedAvailability({assistantSettings:{findUnique:async()=>{e.abort();return {availabilityProfile:profile};}}},'a',7,now,e.signal),/cancelled/);
});
test('workflow status is bounded, account scoped and excludes private workflow payloads',async()=>{
 const row={id:'wf-1',requestId:'request_1234',status:'WAITING_DEVICE',createdAt:now,updatedAt:now,
  steps:[{capabilityId:'focus.start',state:'WAITING_DEVICE'}],prompt:'private',outcomeJson:{secret:'hidden'}};
 let query;
 const client={assistantWorkflow:{findMany:async value=>{query=value;return [row,{...row,id:'wf-2'}];}}};
 const out=await readAssistantWorkflowStatus(client,'account-a',1,'request_1234');
 assert.deepEqual(query.where,{userId:'account-a',requestId:'request_1234'});assert.equal(query.take,2);
 assert.deepEqual(query.select,{id:true,requestId:true,status:true,createdAt:true,updatedAt:true,steps:{orderBy:{ordinal:'asc'},take:8,select:{capabilityId:true,state:true}}});
 assert.equal(out.workflows.length,1);assert.equal(out.workflows[0].status,'WAITING_DEVICE');assert.equal(out.mayBeTruncated,true);
 assert.doesNotMatch(JSON.stringify(out),/private|secret|outcomeJson/);assert.match(out.message,/not evidence of completion/);
 await assert.rejects(readAssistantWorkflowStatus(client,'account-a',11),/valid workflow/);
 await assert.rejects(readAssistantWorkflowStatus(client,'account-a',5,'bad id'),/valid workflow/);
 const controller=new AbortController();controller.abort();await assert.rejects(readAssistantWorkflowStatus(client,'account-a',5,undefined,controller.signal),/cancelled/);
});
test('task detail read is exact-title, account scoped, bounded and returns full supported fields',async()=>{
 const row={title:'DSA',description:'Graph review',venue:'Library',type:'DAILY',tier:'A',category:'ACADEMICS',plannedDate:now,
  plannedStartTime:null,plannedEndTime:null,scheduledDate:now,deadline:null,deadlineTime:null,repeatDays:null,allocatedDuration:25,
  frequency:1,completedFrequency:0,isCompleted:false,isSkipped:false,version:4,rewards:[],_count:{rewards:0}};let query;
 const out=await readTaskDetails({task:{findMany:async value=>{query=value;return [row];}}},'account-a','  DSA  ','daily','open');
 assert.deepEqual(query.where,{userId:'account-a',title:{equals:'DSA',mode:'insensitive'},type:'DAILY',isCompleted:false});
 assert.equal(query.take,2);assert.equal(query.select.description,true);assert.equal(out.found,true);
 assert.equal(query.select.rewards.take,21);assert.deepEqual(query.select.rewards.orderBy,[{day:'desc'},{id:'desc'}]);
 assert.equal(out.rewardHistory.hasMore,false);assert.equal(Object.hasOwn(out.rewardHistory,'nextCursor'),false);
 assert.equal(out.task.description,'Graph review');assert.equal(out.task.plannedDate,now.toISOString());assert.equal(out.task.version,4);
 assert.match(out.message,/no data was changed/);
});
test('duplicate task titles disclose no detail until the user disambiguates',async()=>{
 const row={type:'DAILY',scheduledDate:now,plannedDate:now,deadline:null,isCompleted:false,description:'private notes',rewards:[{day:now,tier:'A',ticks:1,xp:99,coins:9,finished:true}],_count:{rewards:1}};
 const out=await readTaskDetails({task:{findMany:async()=>[row,row]}},'account-a','DSA');
 assert.equal(out.ambiguous,true);assert.equal(out.matches.length,2);assert.doesNotMatch(JSON.stringify(out),/private notes/);
 const empty=await readTaskDetails({task:{findMany:async()=>[]}},'account-a','No match');assert.equal(empty.found,false);
 await assert.rejects(readTaskDetails({},'account-a',''),/exact task title/);
 const dated={task:{findMany:async query=>{assert.deepEqual(query.where.scheduledDate,{gte:new Date('2026-12-28T00:00:00.000Z'),lt:new Date('2026-12-29T00:00:00.000Z')});return [row];}}};
 assert.equal((await readTaskDetails(dated,'account-a','DSA','daily','all','2026-12-28')).found,true);
 await assert.rejects(readTaskDetails(dated,'account-a','DSA','habits','all','2026-12-28'),/weekly habit is a template/);
 await assert.rejects(readTaskDetails(dated,'account-a','DSA','daily','all','2026-02-31'),/calendar date is invalid/);
 const cancelled=new AbortController();cancelled.abort();await assert.rejects(readTaskDetails({},'account-a','DSA','all','all',undefined,cancelled.signal),/cancelled/);
});
test('task reward history pages use a stable account-scoped day/id cursor',async()=>{
 const event=(id,day)=>({id:BigInt(id),day:new Date(day),tier:'A',ticks:1,xp:10,coins:1,finished:true});
 const row={title:'DSA',description:null,venue:null,type:'DAILY',tier:'A',category:'ACADEMICS',plannedDate:now,
  plannedStartTime:null,plannedEndTime:null,scheduledDate:now,deadline:null,deadlineTime:null,repeatDays:null,allocatedDuration:25,
  frequency:1,completedFrequency:0,isCompleted:true,isSkipped:false,version:7,
  rewards:[event('9223372036854775805','2026-12-26T00:00:00.000Z'),event('9223372036854775804','2026-12-25T00:00:00.000Z'),event('9223372036854775803','2026-12-24T00:00:00.000Z')],_count:{rewards:61}};
 let query;
 const out=await readTaskDetails({task:{findMany:async value=>{query=value;return [row];}}},'account-a','DSA','all','all',undefined,undefined,
  {day:'2026-12-27T00:00:00.000Z',id:'9223372036854775806'},2);
 assert.deepEqual(query.select.rewards.where,{OR:[{day:{lt:new Date('2026-12-27T00:00:00.000Z')}},{day:new Date('2026-12-27T00:00:00.000Z'),id:{lt:9223372036854775806n}}]});
 assert.equal(query.select.rewards.take,3);assert.equal(out.rewardHistory.events.length,2);assert.equal(out.rewardHistory.totalEvents,61);
 assert.equal(out.rewardHistory.hasMore,true);assert.deepEqual(out.rewardHistory.nextCursor,{day:'2026-12-25T00:00:00.000Z',id:'9223372036854775804'});
 assert.equal(typeof out.rewardHistory.events[0].id,'string');
});
test('invalid reward cursors and page limits fail before any database read',async()=>{
 let calls=0;const client={task:{findMany:async()=>{calls++;return [];}}};
 await assert.rejects(readTaskDetails(client,'account-a','DSA','all','all',undefined,undefined,{day:'bad',id:'1'}),/valid reward cursor/);
 await assert.rejects(readTaskDetails(client,'account-a','DSA','all','all',undefined,undefined,{day:now.toISOString(),id:'0'}),/valid reward cursor/);
 await assert.rejects(readTaskDetails(client,'account-a','DSA','all','all',undefined,undefined,{day:now.toISOString(),id:'9999999999999999999'}),/valid reward cursor/);
 await assert.rejects(readTaskDetails(client,'account-a','DSA','all','all',undefined,undefined,undefined,21),/1 and 20/);
 assert.equal(calls,0);
});
test('task-details schema validates bounded reward page arguments and exposes the actual tool fields',async()=>{
 const source=readFileSync(new URL('../src/lib/assistant/tools.ts',import.meta.url),'utf8');
 const start=source.indexOf('name: "get_task_details"');const end=source.indexOf('name: "get_productivity"',start);
 const actualTool=source.slice(start,end);assert.match(actualTool,/rewardLimit: \{ type: "integer", minimum: 1, maximum: 20 \}/);
 assert.match(actualTool,/rewardDay: \{ type: "string", format: "date-time" \}/);
 assert.match(actualTool,/rewardId: \{ type: "string" \}/);
 const [capability]=registerAssistantCapabilities([{name:'get_task_details',description:'Task detail',parameters:{type:'object',required:['title'],properties:{
  title:{type:'string',minLength:1,maxLength:200},rewardLimit:{type:'integer',minimum:1,maximum:20},
  rewardDay:{type:'string',format:'date-time'},rewardId:{type:'string'},
 }}}]);
 assert.equal(validateCapabilityInput(capability,{title:'DSA',rewardLimit:20,rewardDay:'2026-12-27T00:00:00.000Z',rewardId:'9223372036854775806'}).valid,true);
 assert.equal(validateCapabilityInput(capability,{title:'DSA',rewardLimit:21}).valid,false);
 assert.equal(validateCapabilityInput(capability,{title:'DSA',rewardCursor:{day:'bad',id:'0'}}).valid,false);
});
test('read capabilities are context scoped, validated and usable in typed plans',()=>{
 const tools=[{name:'list_routines',description:'List',parameters:{type:'object',properties:{limit:{type:'integer',minimum:1,maximum:20},offset:{type:'integer',minimum:0,maximum:1000}}}},{name:'get_availability',description:'Availability',parameters:{type:'object',properties:{days:{type:'integer',minimum:1,maximum:14}}}},{name:'get_task_details',description:'Exact task details',parameters:{type:'object',required:['title'],properties:{title:{type:'string',minLength:1,maxLength:200},list:{type:'string',enum:['all','daily','backlog','habits']},status:{type:'string',enum:['all','open','completed']},date:{type:'string',pattern:'^\\d{4}-\\d{2}-\\d{2}$'},rewardLimit:{type:'integer',minimum:1,maximum:20},rewardDay:{type:'string',format:'date-time'},rewardId:{type:'string'}}}},{name:'preview_routine_run',description:'Preview',parameters:{type:'object',required:['name'],properties:{name:{type:'string',minLength:2,maxLength:50}}}}];
 const caps=registerAssistantCapabilities(tools);assert.deepEqual(capabilitiesForDiscoveredContext(caps,[],['routines','schedule']).map(c=>c.tool.name),['list_routines','get_availability']);assert.deepEqual(capabilitiesForDiscoveredContext(caps,[],['tasks']).map(c=>c.tool.name),['get_task_details']);assert.equal(validateCapabilityInput(caps[0],{userId:'other'}).valid,false);assert.equal(validateCapabilityInput(caps[1],{days:15}).valid,false);assert.equal(validateCapabilityInput(caps[2],{}).valid,false);assert.equal(caps[2].policy,'read');
 const plan={version:1,constraints:{maxSteps:8,validateAllBeforeExecution:true},steps:[{id:'list',capabilityId:'assistant.routines.list',input:{},dependsOn:[]},{id:'preview',capabilityId:'assistant.routines.run.preview',input:{name:{$result:{stepId:'list',path:'routines.0.name'}}},dependsOn:['list']}]};assert.equal(validateWorkflowPlan(plan,caps).valid,true);plan.steps[1].input.name.$result.path='routines.0.enabled';assert.equal(validateWorkflowPlan(plan,caps).valid,false);
 const pagePlan={version:1,constraints:{maxSteps:8,validateAllBeforeExecution:true},steps:[
  {id:'first-page',capabilityId:'tasks.details.read',input:{title:'DSA'},dependsOn:[]},
  {id:'next-page',capabilityId:'tasks.details.read',dependsOn:['first-page'],when:{source:{$result:{stepId:'first-page',path:'rewardHistory.hasMore'}},equals:true},
   input:{title:'DSA',rewardDay:{$result:{stepId:'first-page',path:'rewardHistory.nextCursor.day'}},rewardId:{$result:{stepId:'first-page',path:'rewardHistory.nextCursor.id'}}}},
 ]};const pageValidation=validateWorkflowPlan(pagePlan,caps);assert.equal(pageValidation.valid,true,pageValidation.valid?undefined:pageValidation.error);
});
test('all 42 catalogued groups have distinct explicit reconciliation dispositions',()=>{
 const x=JSON.parse(readFileSync(new URL('../docs/skar/capability-inventory.json',import.meta.url),'utf8'));const rows=x.applicationAudit.uiOperations;assert.equal(rows.length,42);assert.equal(new Set(rows.map(r=>r.assistantReconciliation.group)).size,42);assert.ok(rows.every(r=>r.assistantReconciliation.remainingBoundary));assert.equal(x.status,'partial-inventory');assert.deepEqual(rows[15].assistantCoverage,['current-device cancellation UI/API','assistant.reminders.cancel.preview','account-tagged native cancellation and exact server snapshot reconciliation']);
});

test('proactive rule listing is bounded, account-scoped and does not disclose notification payloads',async()=>{
 const row={name:'Study cue',enabled:true,triggerType:'DAILY_TIME',actionType:'NOTIFY',timeZone:'Asia/Kolkata',triggerTime:'09:00',weekdays:'1,2',quietHoursStart:null,quietHoursEnd:null,maxPerDay:1,expiresAt:null,version:2,notificationBody:'private',events:[{outcome:'private'}]};
 let calls=0;const client={assistantRule:{findMany:async query=>{calls++;assert.deepEqual(query.where,{userId:'account-a',deletedAt:null});assert.equal(query.take,21);assert.equal(query.select.notificationBody,undefined);return Array(21).fill(row);}}};
 const result=await readProactiveRules(client,'account-a');assert.equal(result.rules.length,20);assert.equal(result.mayBeTruncated,true);assert.deepEqual(result.rules[0].weekdays,[1,2]);assert.doesNotMatch(JSON.stringify(result),/private/);assert.match(result.message,/does not prove/);
 const controller=new AbortController();controller.abort();await assert.rejects(readProactiveRules(client,'account-a',controller.signal),/cancelled/);assert.equal(calls,1);
});

const { renderDeterministicScopedReads: render } = await import('../src/lib/assistant/scopedReadFallback.ts');

test('real task-details read projection for an unscheduled backlog with zero rewards is usable without model narration', async () => {
  const row = { title: 'Sketch अभ्यास 37bc', description: null, venue: null, type: 'BACKLOG', tier: 'C', category: 'LIFE',
    plannedDate: new Date('2026-12-30T00:00:00.000Z'), plannedStartTime: null, plannedEndTime: null, scheduledDate: null,
    deadline: null, deadlineTime: null, repeatDays: null, allocatedDuration: null, frequency: 1, completedFrequency: 0,
    isCompleted: false, isSkipped: false, version: 1, rewards: [], _count: { rewards: 0 } };
  const result = await readTaskDetails({ task: { findMany: async query => { assert.equal(query.where.userId, 'account-private'); return [row]; } } }, 'account-private', row.title, 'all', 'all');
  const reply = render([{ capabilityId: 'tasks.details.read', input: { title: row.title, list: 'all', status: 'all' }, result }], { timeZone: 'Asia/Kolkata' });
  assert.match(reply, /^Showing the retrieved records directly, without an AI-generated summary\./);
  assert.match(reply, /Sketch अभ्यास 37bc \(BACKLOG; Tier C; Open/);
  assert.match(reply, /No saved scheduled date/);
  assert.match(reply, /Recorded reward events: 0 \(0 on this page\)[\s\S]*No reward events on this page/);
  assert.doesNotMatch(reply, /2026-12-30|account-private|version/);
  assert.equal(render([{ capabilityId: 'tasks.details.read', result: { ...result, rewardHistory: { events: [], totalEvents: 0, hasMore: true } } }]), null);
});
