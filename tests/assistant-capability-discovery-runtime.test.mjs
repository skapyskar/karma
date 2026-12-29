/** Exercise the real provider loop, discovery, capability registry, and plan
 * validator with synthetic domain services. No network or persistent DB. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const registryUrl = new URL('../src/lib/assistant/capabilityRegistry.ts', import.meta.url).href;
const fixture=globalThis.__discoveryRuntimeFixture={reads:[],workflowCancellationCalls:[],workflowCancellationOutcome:null};
const fail='() => {throw new Error("unexpected persistent mutation")}' ;
const stubs={
  '@/lib/activeDeviceRequest':`export const withActiveDeviceWrite=${fail};`,
  '../services/taskService':'export class TaskDomainError extends Error {}',
  './approval':`export const proposeTimetable=${fail};export const replayAssistantOperation=${fail};`,
  './workflow':`export const beginAssistantWorkflowStep=async input=>{const f=globalThis.__discoveryRuntimeFixture;if(!f.allowDurable)throw new Error('unexpected workflow');f.begun.push(input);return {id:'step-'+f.begun.length};};export const finishAssistantWorkflowStep=async input=>{const f=globalThis.__discoveryRuntimeFixture;if(!f.allowDurable)throw new Error('unexpected workflow');f.finished.push(input);return true;};export const saveAssistantWorkflowPlan=async input=>{const f=globalThis.__discoveryRuntimeFixture;if(!f.allowDurable)throw new Error('unexpected workflow');f.savedPlans.push(input);};export const requestAssistantWorkflowCancellation=async(userId,requestId,preventLateStart)=>{const f=globalThis.__discoveryRuntimeFixture;f.workflowCancellationCalls.push({userId,requestId,preventLateStart});return f.workflowCancellationOutcome;};`,
  './priorityTaskResolver':`export const resolveHighestPriorityTaskForUser=${fail};`,
  './tools':`import {registerAssistantCapabilities} from ${JSON.stringify(registryUrl)};
    export const ASSISTANT_CAPABILITIES=registerAssistantCapabilities([
      {name:'get_scene',description:'Scene',parameters:{type:'object',properties:{}}},
      {name:'search_tasks',description:'Search tasks',parameters:{type:'object',properties:{query:{type:'string'},list:{type:'string'},status:{type:'string'},offset:{type:'integer'},limit:{type:'integer'}}}},
      {name:'get_task_details',description:'Read exact saved task details',parameters:{type:'object',required:['title'],properties:{title:{type:'string'},list:{type:'string'},status:{type:'string'}}}},
      {name:'complete_task',description:'Complete task',parameters:{type:'object',required:['taskId'],properties:{taskId:{type:'string',minLength:1,maxLength:100}}}},
      {name:'set_habit_occurrence',description:'Skip or restore habit occurrence',parameters:{type:'object',required:['taskId','expectedVersion','scheduledDate','skipped'],properties:{taskId:{type:'string'},expectedVersion:{type:'integer'},scheduledDate:{type:'string'},skipped:{type:'boolean'}}}},
      {name:'duplicate_task',description:'Copy task',parameters:{type:'object',required:['taskId','expectedVersion','destination'],properties:{taskId:{type:'string'},expectedVersion:{type:'integer',minimum:1},destination:{type:'string',enum:['BACKLOG']}}}},
      {name:'list_reminders',description:'Reminders',parameters:{type:'object',properties:{}}},
      {name:'list_routines',description:'Routines',parameters:{type:'object',properties:{}}},
      {name:'get_availability',description:'Availability',parameters:{type:'object',properties:{}}},
      {name:'get_assistant_settings',description:'Settings',parameters:{type:'object',properties:{}}},
      {name:'set_reply_autoplay',description:'Change reply playback setting',parameters:{type:'object',required:['enabled'],properties:{enabled:{type:'boolean'}}}},
      {name:'list_proactive_rules',description:'Read proactive rules',parameters:{type:'object',properties:{}}},
      {name:'preview_proactive_rule_delete',description:'Preview deleting exact rule',parameters:{type:'object',required:['name'],properties:{name:{type:'string'}}}},
      {name:'list_saved_preferences',description:'Preferences',parameters:{type:'object',properties:{}}},
      {name:'get_routine_details',description:'Routine details',parameters:{type:'object',required:['name'],properties:{name:{type:'string'}}}},
      {name:'get_routine_history',description:'Routine history',parameters:{type:'object',properties:{}}},
      {name:'get_workflow_status',description:'Recorded workflow status',parameters:{type:'object',properties:{requestId:{type:'string'},limit:{type:'integer'}}}},
      {name:'cancel_assistant_workflow',description:'Cancel exact saved workflow',parameters:{type:'object',required:['requestId'],properties:{requestId:{type:'string',minLength:8,maxLength:100}}}},
      {name:'resume_assistant_workflow',description:'Resume exact approved server workflow',parameters:{type:'object',required:['requestId'],properties:{requestId:{type:'string',minLength:8,maxLength:100}}}},
      {name:'set_routine_enabled',description:'Toggle routine',parameters:{type:'object',required:['name','enabled'],properties:{name:{type:'string'},enabled:{type:'boolean'}}}},
      {name:'preview_reminder_cancel',description:'Review cancellation',parameters:{type:'object',required:['title'],properties:{title:{type:'string'}}}},
      {name:'get_fam_info',description:'Fam',parameters:{type:'object',properties:{}}},
      {name:'create_task',description:'Create task',parameters:{type:'object',properties:{title:{type:'string'},tier:{type:'string',enum:['S','A','B','C']},type:{type:'string',enum:['DAILY','BACKLOG','WEEKLY']},repeatDays:{type:'string'},onlyIfAbsent:{type:'boolean'},scheduledDate:{type:'string'},plannedDate:{type:'string'},plannedStartTime:{type:'string'},plannedEndTime:{type:'string'}},required:['title']}},
      {name:'propose_fam_invite',description:'Invite',parameters:{type:'object',properties:{}}},
      {name:'preview_vellore_timetable',description:'Preview classes',parameters:{type:'object',properties:{}}},
    ]);
    export async function executeAssistantTool(userId,tool,args,scene){
      globalThis.__discoveryRuntimeFixture.reads.push({userId,tool,args,domains:scene.contextDomains});
      if(tool==='create_task'){if(!globalThis.__discoveryRuntimeFixture.allowCreate)throw new Error('unexpected create');return {ok:true,result:{id:'new-'+args.title,title:args.title,version:1,type:args.type??'DAILY'},logId:'receipt-'+args.title};}
      if(tool==='complete_task'){if(!globalThis.__discoveryRuntimeFixture.allowComplete)throw new Error('unexpected complete');return {ok:true,result:{success:true,task:{id:args.taskId,title:String(args.taskId).replace(/^fixture-/,'')||globalThis.__discoveryRuntimeFixture.completingTitle,isCompleted:true,version:3},xpGained:10,coinsGained:2},logId:'receipt-complete-'+args.taskId};}
      if(tool==='set_habit_occurrence'){if(!globalThis.__discoveryRuntimeFixture.allowHabit)throw new Error('unexpected habit write');return {ok:true,result:{success:true,alreadyApplied:false,task:{id:args.taskId,title:String(args.taskId).replace(/^fixture-/,''),scheduledDate:args.scheduledDate,isSkipped:args.skipped,version:3}},logId:'receipt-habit-'+args.taskId};}
      if(tool==='duplicate_task'){if(!globalThis.__discoveryRuntimeFixture.allowCopy)throw new Error('unexpected mutation');return {ok:true,result:{id:'new-copy',title:'DSA',version:1,type:'BACKLOG'},logId:'receipt-copy'};}
      if(tool==='set_reply_autoplay'){if(!globalThis.__discoveryRuntimeFixture.allowAutoplay)throw new Error('unexpected mutation');return {ok:true,result:{autoPlayAssistantReplies:args.enabled,changed:true,effectiveOn:'next-assistant-turn'},logId:'autoplay-receipt'};}
      if(tool==='list_proactive_rules')return {ok:true,result:{rules:[{name:'Study cue',enabled:true,triggerType:'DAILY_TIME'}],mayBeTruncated:false}};
      if(tool==='preview_proactive_rule_delete')return {ok:true,result:{proactiveRuleDeleteProposal:{id:'rule-study',name:'Study cue',version:2}}};
      if(tool==='set_routine_enabled'){if(!globalThis.__discoveryRuntimeFixture.allowToggle)throw new Error('unexpected toggle');return {ok:true,result:{name:args.name,enabled:args.enabled,version:2,changed:true},logId:'receipt-toggle'};}
      if(tool==='preview_reminder_cancel')return {ok:true,result:{reminderCancelPreview:{id:'fixture-reminder',title:String(args.title),scheduledAt:'2026-12-27T09:00:00.000Z',repeatDays:null},message:'Review and confirm in the app.'}};
      if(tool==='get_workflow_status')return {ok:true,result:{workflows:[{workflowId:'wf-safe',requestId:'request_1234',status:'WAITING_DEVICE',steps:[{capabilityId:'focus.start',state:'WAITING_DEVICE'}]}],mayBeTruncated:false,message:'Recorded workflow status only.'}};
      if(tool==='get_task_details')return {ok:true,result:{found:true,task:{title:args.title,description:'Graph review',type:'DAILY',tier:'A',version:4},message:'Exact task details only.'}};
      if(tool==='cancel_assistant_workflow')return {ok:true,result:globalThis.__discoveryRuntimeFixture.workflowCancellationOutcome};
      if(tool==='resume_assistant_workflow')return {ok:true,result:globalThis.__discoveryRuntimeFixture.workflowResumeOutcome};
      if(!['get_scene','search_tasks','list_reminders','get_fam_info','list_routines','get_availability','get_assistant_settings','list_saved_preferences','get_routine_details','get_routine_history','preview_reminder_cancel'].includes(tool))throw new Error('unexpected mutation');
      if(tool==='search_tasks'&&globalThis.__discoveryRuntimeFixture.searchResultOverride)return {ok:true,result:globalThis.__discoveryRuntimeFixture.searchResultOverride};
      return {ok:true,result:tool==='search_tasks'?{tasks:globalThis.__discoveryRuntimeFixture.ambiguousCompleteQuery===args.query||globalThis.__discoveryRuntimeFixture.ambiguousHabitQuery===args.query?[{id:'fixture-task-a',title:args.query,type:globalThis.__discoveryRuntimeFixture.allowHabit?'WEEKLY':'DAILY',version:2,isCompleted:false,repeatDays:globalThis.__discoveryRuntimeFixture.allowHabit?(globalThis.__discoveryRuntimeFixture.searchRepeatDaysOverride??'0,1,2,3,4,5,6'):undefined},{id:'fixture-task-b',title:args.query,type:globalThis.__discoveryRuntimeFixture.allowHabit?'WEEKLY':'DAILY',version:1,isCompleted:false,repeatDays:globalThis.__discoveryRuntimeFixture.allowHabit?'0,1,2,3,4,5,6':undefined}]:[{id:globalThis.__discoveryRuntimeFixture.allowComplete||globalThis.__discoveryRuntimeFixture.allowHabit||globalThis.__discoveryRuntimeFixture.allowCopy?'fixture-'+args.query:'fixture-task',title:globalThis.__discoveryRuntimeFixture.allowComplete||globalThis.__discoveryRuntimeFixture.allowHabit||globalThis.__discoveryRuntimeFixture.allowCopy?(globalThis.__discoveryRuntimeFixture.searchResultTitleOverride??args.query):'DSA',type:globalThis.__discoveryRuntimeFixture.allowHabit?'WEEKLY':'DAILY',version:2,isCompleted:false,repeatDays:globalThis.__discoveryRuntimeFixture.allowHabit?(globalThis.__discoveryRuntimeFixture.searchRepeatDaysOverride??'0,1,2,3,4,5,6'):undefined}],hasMore:false,offset:0}:tool==='get_scene'&&scene.contextDomains.includes('productivity')?{user:{xp:247}}:{fixture:true}};
    }`,
};
// Route admission uses synthetic authentication, persistence and connections;
 // the provider, plan validation and dispatch above remain real.
const routeStubs={
  'next/server': 'export const NextResponse={json:(body,init)=>Response.json(body,init)};',
  '@/lib/api': 'export const requireUser=async()=>({user:{id:"account-a"}});',
  '@/lib/rate-limit': 'export const checkRateLimit=()=>({allowed:true});',
  '@/lib/activeDeviceRequest': 'export const activeDeviceLostResponse=()=>null;',
  '@/lib/assistant/openRouterConnection': 'export const openRouterCredentials=()=>({apiKey:"fixture-openrouter",model:"fixture-model"});',
  '@/lib/db': `const f=globalThis.__discoveryRuntimeFixture;export const prisma={
    assistantSettings:{findUnique:async({where})=>{if(where.userId!=="account-a")throw Error("wrong account");return {onlineEnabled:true,memoryEnabled:false,aiChatProvider:f.routeProvider};}},
    assistantConnection:{findUnique:async()=>f.routeProvider==="openrouter"?{}:null},
    assistantWorkflowEvent:{findMany:async()=>[],create:async()=>({})},
    assistantWorkflow:{findMany:async()=>[],findFirst:async()=>({status:f.routeStatus})},
  };`,
  '@/lib/assistant/workflow': `const f=globalThis.__discoveryRuntimeFixture;
    export const beginAssistantWorkflow=async(input)=>{f.routeAdmission=input;return {created:true,workflow:{id:"workflow-v2-test",status:"VALIDATING"}};};
    export const transitionAssistantWorkflow=async(_user,_id,status)=>{f.routeStatus=status;return true;};
    export const classifyAssistantWorkflowOutcome=response=>({state:response.issue?"FAILED":"COMPLETED",summary:{issue:response.issue}});`,
};
registerHooks({resolve(s,c,n){
  if(Object.hasOwn(routeStubs,s)&&!c.parentURL?.endsWith('/assistant/provider.ts'))return {url:`data:text/javascript,${encodeURIComponent(routeStubs[s])}`,shortCircuit:true};
  if(c.parentURL?.endsWith('/assistant/provider.ts')&&Object.hasOwn(stubs,s))return {url:`data:text/javascript,${encodeURIComponent(stubs[s])}`,shortCircuit:true};
  if(s==='../../prisma/generated/enums'&&c.parentURL?.endsWith('/src/lib/taskClipboard.ts')&&!existsSync(fileURLToPath(new URL(`${s}.ts`,c.parentURL)))) {
    // The source-only archive omits the generated client; these three enum
    // values are taken from schema.prisma, with no database behavior mocked.
    const enums={Category:['DEV','ACADEMICS','HEALTH','LIFE'],TaskTier:['S','A','B','C'],TaskType:['DAILY','WEEKLY','BACKLOG']};
    return {url:`data:text/javascript,${encodeURIComponent(Object.entries(enums).map(([name,values])=>`export const ${name}=${JSON.stringify(Object.fromEntries(values.map(v=>[v,v])))};`).join(''))}`,shortCircuit:true};
  }
  if(s.startsWith('@/'))return n(new URL(`../src/${s.slice(2)}.ts`,import.meta.url).href,c);
  if(s.startsWith('.')&&!s.endsWith('.ts')&&c.parentURL?.startsWith('file:')&&existsSync(fileURLToPath(new URL(`${s}.ts`,c.parentURL))))return n(`${s}.ts`,c);
  return n(s,c);
}});
const {runAssistantTurn,runBackgroundTextTurn,finalTextReply}=await import('../src/lib/assistant/provider.ts');
const {POST:interactivePost}=await import('../src/app/api/assistant/chat/route.ts');
const originalFetch=globalThis.fetch;
const originalKey=process.env.SARVAM_API_KEY;
const originalModel=process.env.SARVAM_MODEL;
const originalV2Model=process.env.KARMA_V2_PLANNER_MODEL;
const personal={apiKey:'fixture-openrouter',model:'fixture-model'};
// Synthetic account-local snapshot fixture, explicitly attested as synced.
const scene={screen:'assistant',timeZone:'UTC',selectedTaskId:'private-scene-id',taskStateChecked:true,pendingSyncCount:0};
const response=(message)=>Response.json({choices:[{message,finish_reason:message.tool_calls?'tool_calls':'stop'}]});
const toolCall=(name,args)=>({id:'call-1',type:'function',function:{name,arguments:JSON.stringify(args)}});
function reset(){fixture.allowDurable=false;fixture.allowAutoplay=false;fixture.savedPlans=[];fixture.begun=[];fixture.finished=[];fixture.reads=[];fixture.workflowCancellationCalls=[];fixture.workflowCancellationOutcome=null;fixture.workflowResumeOutcome={requestId:'abcdefgh',status:'COMMITTED',resumed:true,message:'Recorded.'};fixture.allowCreate=false;fixture.allowComplete=false;fixture.allowHabit=false;fixture.completingTitle='';fixture.ambiguousCompleteQuery=null;fixture.ambiguousHabitQuery=null;fixture.searchResultTitleOverride=null;fixture.searchResultOverride=null;fixture.searchRepeatDaysOverride=null;fixture.allowCopy=false;fixture.allowToggle=false;process.env.SARVAM_API_KEY='fixture-sarvam';process.env.SARVAM_MODEL='fixture-sarvam-model';delete process.env.KARMA_V2_PLANNER_MODEL;}
function run(provider,message,options={semanticDiscovery:true},signal){return runAssistantTurn('account-a',message,scene,[{role:'user',content:'private history about my reminders'}],personal,signal,undefined,[{id:'id',content:'private preference',scope:'communication'}],undefined,undefined,provider,options);}
test.afterEach(()=>{globalThis.fetch=originalFetch;if(originalKey===undefined)delete process.env.SARVAM_API_KEY;else process.env.SARVAM_API_KEY=originalKey;if(originalModel===undefined)delete process.env.SARVAM_MODEL;else process.env.SARVAM_MODEL=originalModel;if(originalV2Model===undefined)delete process.env.KARMA_V2_PLANNER_MODEL;else process.env.KARMA_V2_PLANNER_MODEL=originalV2Model;});
for(const provider of ['sarvam','openrouter'])test(`${provider} actual provider loop discovers and dispatches scoped Hindi read`,async()=>{
  reset();const calls=[];const request='मेरे अधूरे काम दिखाओ';
  globalThis.fetch=async(url,init)=>{
    const body=JSON.parse(init.body);calls.push(body);
    assert.equal(url,provider==='sarvam'?'https://api.sarvam.ai/v2/chat/completions':'https://openrouter.ai/api/v1/chat/completions');
    assert.equal(body.model,provider==='sarvam'?'fixture-sarvam-model':'fixture-model');
    if(calls.length===1){assert.equal(body.tools,undefined);assert.deepEqual(JSON.parse(body.messages[1].content),{request});assert.equal(body.messages.length,2);assert.doesNotMatch(init.body,/private|account-a/);return response({content:'{"domains":["tasks"]}'});}
    assert.ok(body.tools.some(t=>t.function.name==='search_tasks'));
    assert.ok(!body.tools.some(t=>['create_task','propose_fam_invite','list_reminders'].includes(t.function.name)));
    if(calls.length===2){assert.deepEqual(fixture.reads,[]);assert.doesNotMatch(body.messages.at(-1).content,/<scene>/);return response({tool_calls:[toolCall('search_tasks',{})]});}
    return response({content:'DSA बाकी है।'});
  };
  const result=await run(provider,request);assert.equal(result.issue,undefined);assert.match(result.reply,/DSA/);assert.match(result.reply,/confirmed server records/);
  assert.equal(calls.length,3);assert.deepEqual(fixture.reads,[{userId:'account-a',tool:'search_tasks',args:{},domains:['tasks']}]);
});
for(const provider of ['sarvam','openrouter'])test(`${provider} dynamically exposes sanitized workflow status without loading scene data`,async()=>{
  reset();const calls=[];const request='मेरे assistant workflow की स्थिति बताओ';
  globalThis.fetch=async(_url,init)=>{const body=JSON.parse(init.body);calls.push(body);
    if(calls.length===1){assert.equal(body.tools,undefined);return response({content:'{"domains":["workflows"]}'});}
    assert.ok(body.tools.some(t=>t.function.name==='get_workflow_status'));
    assert.ok(!body.tools.some(t=>['create_task','complete_task','set_routine_enabled'].includes(t.function.name)));
    assert.equal(fixture.reads.some(x=>x.tool==='get_scene'),false);
    if(calls.length===2)return response({tool_calls:[toolCall('get_workflow_status',{limit:3})]});
    return response({content:'यह workflow अभी device की प्रतीक्षा में है; इसे पूरा हुआ नहीं माना जा सकता।'});
  };
  const result=await run(provider,request);assert.equal(result.issue,undefined);assert.match(result.reply,/प्रतीक्षा|पूरा/);
  assert.deepEqual(fixture.reads,[{userId:'account-a',tool:'get_workflow_status',args:{limit:3},domains:['workflows']}]);
});
for(const provider of ['sarvam','openrouter'])test(`${provider} discovers exact task detail reads without admitting task mutations`,async()=>{
 reset();const calls=[];const request='Show the full details for DSA';
 globalThis.fetch=async(_url,init)=>{const body=JSON.parse(init.body);calls.push(body);
  if(calls.length===1)return response({content:'{"domains":["tasks"]}'});
  assert.ok(body.tools.some(t=>t.function.name==='get_task_details'));
  assert.ok(!body.tools.some(t=>['create_task','update_task','delete_task','complete_task'].includes(t.function.name)));
  if(calls.length===2)return response({tool_calls:[toolCall('get_task_details',{title:'DSA',list:'all',status:'all'})]});
  return response({content:'DSA is a Tier A task with graph review notes.'});
 };
 const result=await run(provider,request);assert.equal(result.issue,undefined);assert.match(result.reply,/DSA|Tier A/);
 assert.deepEqual(fixture.reads,[{userId:'account-a',tool:'get_task_details',args:{title:'DSA',list:'all',status:'all'},domains:['tasks']}]);
});
for(const provider of ['sarvam','openrouter'])test(`${provider} cancels only the exact standalone workflow request ID explicitly named by the user`,async()=>{
  reset();const calls=[];const request='cancel workflow request abcdefgh';
  fixture.workflowCancellationOutcome={requestId:'abcdefgh',status:'CANCEL_REQUESTED',cancellationConfirmed:false,cancellationRequested:true,message:'Cancellation was requested; in-flight device action may finish.'};
  globalThis.fetch=async(_url,init)=>{const body=JSON.parse(init.body);calls.push(body);
    if(calls.length===1)return response({content:'{"domains":["workflows"]}'});
    assert.ok(body.tools.some(t=>t.function.name==='cancel_assistant_workflow'));
    assert.ok(!body.tools.some(t=>['create_task','complete_task','set_routine_enabled'].includes(t.function.name)));
    if(calls.length===2)return response({tool_calls:[toolCall('cancel_assistant_workflow',{requestId:'abcdefgh'})]});
    return response({content:'Cancellation was requested. The device action may still finish.'});
  };
  const result=await run(provider,request);assert.equal(result.issue,undefined);assert.match(result.reply,/requested/i);
  assert.deepEqual(fixture.reads,[{userId:'account-a',tool:'cancel_assistant_workflow',args:{requestId:'abcdefgh'},domains:['workflows']}]);
});
for(const provider of ['sarvam','openrouter'])test(`${provider} scopes a direct exact request-ID cancellation even when semantic discovery is unavailable`,async()=>{
  reset();let calls=0;
  globalThis.fetch=async(_url,init)=>{const body=JSON.parse(init.body);calls++;
    if(calls===1){assert.ok(body.tools.some(t=>t.function.name==='cancel_assistant_workflow'));return response({tool_calls:[toolCall('cancel_assistant_workflow',{requestId:'abcdefgh'})]});}
    return response({content:'Cancellation was requested; check the recorded status.'});
  };
  const result=await run(provider,'cancel request abcdefgh',{semanticDiscovery:false});
  assert.equal(result.issue,undefined);assert.equal(fixture.reads[0].domains.includes('workflows'),true);
  assert.equal(fixture.reads[0].tool,'cancel_assistant_workflow');
});
for(const provider of ['sarvam','openrouter'])test(`${provider} asks for an exact workflow ID and refuses negated, conditional or compound cancellation`,async()=>{
  for(const request of ['cancel my pending workflow',"don't cancel workflow request abcdefgh",'if workflow request abcdefgh is pending, cancel it','cancel workflow request abcdefgh and delete my tasks']){
    reset();let calls=0;
    globalThis.fetch=async(_url,init)=>{const body=JSON.parse(init.body);calls++;
      if(calls===1)return response({content:'{"domains":["workflows"]}'});
      assert.ok(!body.tools.some(t=>t.function.name==='cancel_assistant_workflow'),request);
      return response({content:'Share the exact saved workflow request ID so I can check or cancel only that request.'});
    };
    const result=await run(provider,request);assert.match(result.reply,/request ID/i);
    const deterministicClarification=request==='cancel my pending workflow'||request.includes('and delete');
    assert.equal(result.issue,deterministicClarification?'clarification-required':undefined);assert.equal(calls,deterministicClarification?1:2);
    assert.equal(fixture.reads.some(x=>x.tool==='cancel_assistant_workflow'),false);
  }
});
for(const provider of ['sarvam','openrouter'])test(`${provider} rejects a model-substituted workflow ID before cancellation dispatch`,async()=>{
  reset();let calls=0;const request='cancel workflow request abcdefgh';
  globalThis.fetch=async()=>{calls++;return calls===1?response({content:'{"domains":["workflows"]}'}):response({tool_calls:[toolCall('cancel_assistant_workflow',{requestId:'zzzzzzzz'})]});};
  const result=await run(provider,request);assert.equal(result.issue,'invalid-action-plan');assert.deepEqual(fixture.reads,[]);
});
test('workflow cancellation narration uses the service status and never upgrades a pending request to success',()=>{
  const pending=finalTextReply('Workflow abcdefgh was cancelled successfully.',[{tool:'cancel_assistant_workflow',ok:true,result:{requestId:'abcdefgh',status:'CANCEL_REQUESTED',cancellationConfirmed:false,cancellationRequested:true}}]);
  assert.match(pending.reply,/Cancellation was requested/);assert.match(pending.reply,/may still finish/);assert.doesNotMatch(pending.reply,/is cancelled\./);
  const partial=finalTextReply('Workflow abcdefgh was cancelled successfully.',[{tool:'cancel_assistant_workflow',ok:true,result:{requestId:'abcdefgh',status:'PARTIALLY_COMMITTED',cancellationConfirmed:false,cancellationRequested:true}}]);
  assert.match(partial.reply,/Earlier committed actions remain in effect/);
  const finished=finalTextReply('Workflow abcdefgh was cancelled successfully.',[{tool:'cancel_assistant_workflow',ok:true,result:{requestId:'abcdefgh',status:'COMPLETED',cancellationConfirmed:false,cancellationRequested:false}}]);
  assert.match(finished.reply,/Cancellation was not confirmed/);
  const missing=finalTextReply('I have cancelled the workflow successfully.',[{tool:'cancel_assistant_workflow',ok:false,result:{error:'Unavailable'}}]);
  assert.match(missing.reply,/can’t verify/);
});
for(const provider of ['sarvam','openrouter'])test(`${provider} resumes only an exact standalone approved workflow through the shared provider tool loop`,async()=>{
  reset();let calls=0;const request='resume workflow request abcdefgh';
  globalThis.fetch=async(_url,init)=>{const body=JSON.parse(init.body);calls++;
    if(calls===1){assert.ok(body.tools.some(t=>t.function.name==='resume_assistant_workflow'));return response({tool_calls:[toolCall('resume_assistant_workflow',{requestId:'abcdefgh'})]});}
    return response({content:'The workflow finished.'});
  };
  const result=await run(provider,request,{semanticDiscovery:false});
  assert.equal(result.issue,undefined);assert.match(result.reply,/resumed and reached COMMITTED/);
  assert.deepEqual(fixture.reads,[{userId:'account-a',tool:'resume_assistant_workflow',args:{requestId:'abcdefgh'},domains:['workflows']}]);
});
for(const provider of ['sarvam','openrouter'])test(`${provider} requires a standalone exact ID and rejects compound or negated workflow resumption`,async()=>{
  for(const request of ['resume my pending workflow','resume workflow request abcdefgh and delete a task',"don't resume workflow request abcdefgh"]){
    reset();let calls=0;
    globalThis.fetch=async(_url,init)=>{const body=JSON.parse(init.body);calls++;
      if(calls===1)return response({content:'{"domains":["workflows"]}'});
      assert.ok(!body.tools.some(t=>t.function.name==='resume_assistant_workflow'),request);
      return response({content:'Please provide one exact saved workflow request ID in a standalone resume request.'});
    };
    const result=await run(provider,request);assert.equal(fixture.reads.some(x=>x.tool==='resume_assistant_workflow'),false);
    assert.equal(calls,request==='resume my pending workflow'||request.includes('and delete')?1:2);
    if(request==='resume my pending workflow'||request.includes('and delete'))assert.equal(result.issue,'clarification-required');
  }
});
test('workflow resume narration reports its real recorded outcome',()=>{
  const committed=finalTextReply('All actions are done.',[{tool:'resume_assistant_workflow',ok:true,result:{requestId:'abcdefgh',status:'COMMITTED',resumed:true}}]);
  assert.match(committed.reply,/resumed and reached COMMITTED/);
  const uncertain=finalTextReply('The workflow succeeded.',[{tool:'resume_assistant_workflow',ok:true,result:{requestId:'abcdefgh',status:'OUTCOME_UNKNOWN',resumed:false}}]);
  assert.match(uncertain.reply,/OUTCOME_UNKNOWN.*before retrying/);
  const denied=finalTextReply('Resumed.',[{tool:'resume_assistant_workflow',ok:true,result:{requestId:'abcdefgh',status:'WAITING_DEVICE',resumed:false,message:'Device handoff required.'}}]);
  assert.match(denied.reply,/Device handoff required/);
});
for(const provider of ['sarvam','openrouter'])test(`${provider} rejects a substituted resume ID and a compound resume plan before dispatch`,async()=>{
  reset();let calls=0;
  globalThis.fetch=async()=>{calls++;return calls===1?response({tool_calls:[toolCall('resume_assistant_workflow',{requestId:'zzzzzzzz'})]}):response({content:'No workflow was resumed.'});};
  const substituted=await run(provider,'resume workflow request abcdefgh',{semanticDiscovery:false});
  assert.equal(substituted.issue,'invalid-action-plan');assert.equal(fixture.reads.length,0);
  reset();calls=0;const request='resume workflow request abcdefgh';
  const plan={version:1,objective:'Resume a saved workflow and read its status',constraints:{maxSteps:8,validateAllBeforeExecution:true},steps:[
    {id:'resume',capabilityId:'assistant.workflow.resume.approved',input:{requestId:'abcdefgh'},dependsOn:[]},
    {id:'status',capabilityId:'assistant.workflow.status.read',input:{requestId:'abcdefgh'},dependsOn:['resume']},
  ]};
  globalThis.fetch=async()=>{calls++;return calls===1?response({tool_calls:[toolCall('execute_workflow_plan',plan)]}):response({content:'The workflow is still pending.'});};
  const compound=await run(provider,request,{semanticDiscovery:false});
  assert.equal(compound.issue,'invalid-action-plan');assert.equal(fixture.reads.length,0);
});
for(const provider of ['sarvam','openrouter'])test(`${provider} rejects workflow cancellation combined with another workflow step before dispatch`,async()=>{
  reset();let calls=0;const request='cancel workflow request abcdefgh';
  const plan={version:1,objective:'Cancel one saved workflow',constraints:{maxSteps:8,validateAllBeforeExecution:true},steps:[
    {id:'status',capabilityId:'assistant.workflow.status.read',input:{},dependsOn:[]},
    {id:'cancel',capabilityId:'assistant.workflow.cancel.request',input:{requestId:'abcdefgh'},dependsOn:['status']},
  ]};
  globalThis.fetch=async()=>{calls++;return calls===1?response({content:'{"domains":["workflows"]}'}):response({tool_calls:[toolCall('execute_workflow_plan',plan)]});};
  const result=await run(provider,request);assert.equal(result.issue,'invalid-action-plan');
  assert.equal(fixture.reads.some(x=>['get_workflow_status','cancel_assistant_workflow'].includes(x.tool)),false);
});
for(const provider of ['sarvam','openrouter'])test(`${provider} uses exact-title semantic discovery for a clear Hinglish task creation`,async()=>{
  reset();fixture.allowCreate=true;let calls=0;
  const request='DSA ko Tier A ke saath task bana do';
  const plan={version:1,objective:'Create DSA',constraints:{maxSteps:8,validateAllBeforeExecution:true},steps:[
    {id:'create-dsa',capabilityId:'tasks.create',dependsOn:[],input:{title:'DSA',tier:'A',type:'DAILY'}},
  ]};
  globalThis.fetch=async(_url,init)=>{
    const body=JSON.parse(init.body);calls++;
    if(calls===1)return response({content:JSON.stringify({domains:['tasks'],actions:[{id:'tasks.create',targets:['DSA']}]})});
    assert.ok(body.tools.some(t=>t.function.name==='create_task'));
    assert.ok(body.tools.some(t=>t.function.name==='execute_workflow_plan'));
    return calls===2?response({tool_calls:[toolCall('execute_workflow_plan',plan)]}):response({content:'Created DSA.'});
  };
  const result=await run(provider,request);
  assert.equal(result.issue,undefined,JSON.stringify(result));
  assert.deepEqual(fixture.reads.filter(row=>row.tool==='create_task').map(row=>row.args.title),['DSA']);
});
for(const provider of ['sarvam','openrouter'])test(`${provider} composes multiple literal Hindi/Hinglish task titles and clarifies ambiguous tier assignment`,async()=>{
  const request='DSA aur Routine study ke tasks bana do';
  const targets=['DSA','Routine study'];
  const steps=targets.map((title,index)=>({id:`create-${index}`,capabilityId:'tasks.create',dependsOn:[],input:{title,type:'DAILY'}}));
  const plan={version:1,objective:'Create both named tasks',constraints:{maxSteps:8,validateAllBeforeExecution:true},steps};
  reset();fixture.allowCreate=true;let calls=0;
  globalThis.fetch=async()=>++calls===1?response({content:JSON.stringify({domains:['tasks'],actions:[{id:'tasks.create',targets}]})}):
    calls===2?response({tool_calls:[toolCall('execute_workflow_plan',plan)]}):response({content:'Both tasks were created.'});
  const result=await run(provider,request);
  assert.equal(result.issue,undefined,JSON.stringify(result));
  assert.deepEqual(fixture.reads.filter(row=>row.tool==='create_task').map(row=>row.args.title),targets);

  reset();fixture.allowCreate=true;calls=0;
  const ambiguousRequest='DSA aur Routine study ke tasks banao, ek Tier A aur doosra Tier C';
  const ambiguousPlan={...plan,steps:[{...steps[0],input:{title:'DSA',tier:'A',type:'DAILY'}},{...steps[1],input:{title:'Routine study',tier:'C',type:'DAILY'}}]};
  globalThis.fetch=async()=>++calls===1?response({content:JSON.stringify({domains:['tasks'],actions:[{id:'tasks.create',targets}]})}):
    response({tool_calls:[toolCall('execute_workflow_plan',ambiguousPlan)]});
  const clarification=await run(provider,ambiguousRequest);
  assert.equal(clarification.issue,undefined);
  assert.match(clarification.reply,/Please state each task|clarify/i);
  assert.equal(fixture.reads.filter(row=>row.tool==='create_task').length,0);
});
for(const provider of ['sarvam','openrouter'])test(`${provider} semantic task discovery rejects negative or ungrounded creates`,async()=>{
  for(const [request,actions,plan] of [
    ['DSA ko task mat banao',[{id:'tasks.create',targets:['DSA']}],{version:1,objective:'create',constraints:{maxSteps:8,validateAllBeforeExecution:true},steps:[{id:'c',capabilityId:'tasks.create',dependsOn:[],input:{title:'DSA',type:'DAILY'}}]}],
    ['DSA ko task bana do',[{id:'tasks.create',targets:['DSA']}],{version:1,objective:'create',constraints:{maxSteps:8,validateAllBeforeExecution:true},steps:[{id:'c',capabilityId:'tasks.create',dependsOn:[],input:{title:'Other',type:'DAILY'}}]}],
  ]){
    reset();fixture.allowCreate=true;let calls=0;
    globalThis.fetch=async()=>++calls===1?response({content:JSON.stringify({domains:['tasks'],actions})}):response({tool_calls:[toolCall('execute_workflow_plan',plan)]});
    const result=await run(provider,request);assert.equal(fixture.reads.filter(row=>row.tool==='create_task').length,0,JSON.stringify(result));
    assert.equal(result.issue,'invalid-action-plan');
  }
});
test('semantic classifier cannot authorize direct writes or Fam proposals',async()=>{
  for(const tool of ['create_task','propose_fam_invite']){
    reset();let calls=0;
    globalThis.fetch=async(_url,init)=>{const body=JSON.parse(init.body);if(++calls===1)return response({content:'{"domains":["tasks","fam"]}'});
      assert.ok(!body.tools.some(t=>t.function.name===tool));return response({tool_calls:[toolCall(tool,{title:'injected'})]});};
    const result=await run('sarvam','मेरी जानकारी बताओ');assert.equal(result.issue,'invalid-action-plan');assert.deepEqual(fixture.reads,[]);assert.equal(calls,2);
  }
});
test('failed discovery preserves deterministic scope and no unrelated context',async()=>{
  reset();let calls=0;
  globalThis.fetch=async(_url,init)=>{const body=JSON.parse(init.body);if(++calls===1)return response({content:'{"domains":["credentials"]}'});
    assert.equal(body.tools,undefined);assert.doesNotMatch(body.messages.at(-1).content,/<scene>/);return response({content:'A loop repeats code.'});};
  const result=await run('openrouter','Explain loops');assert.equal(result.reply,'A loop repeats code.');assert.deepEqual(fixture.reads,[]);assert.equal(calls,2);
});
test('cancellation after discovery never reads or dispatches the main request',async()=>{
  reset();const ctrl=new AbortController();let calls=0;globalThis.fetch=async()=>{calls++;ctrl.abort();return response({content:'{"domains":["tasks"]}'});};
  const result=await run('sarvam','मेरे अधूरे काम दिखाओ',{semanticDiscovery:true},ctrl.signal);assert.equal(result.issue,'cancelled');assert.deepEqual(fixture.reads,[]);assert.equal(calls,1);
});
test('dedicated background provider remains tool-free single request',async()=>{
  reset();let calls=0;globalThis.fetch=async(_url,init)=>{calls++;const body=JSON.parse(init.body);assert.equal(body.tools,undefined);assert.doesNotMatch(body.messages[0].content,/Select only the Karma data domains/);return response({content:'A loop repeats code.'});};
  const result=await runBackgroundTextTurn('Explain loops',personal,undefined,[],false,'sarvam');assert.equal(result.issue,undefined);assert.equal(calls,1);assert.deepEqual(fixture.reads,[]);
});

test('deterministic XP query still bypasses all provider requests',async()=>{
  reset();globalThis.fetch=async()=>assert.fail('deterministic metric must not reach provider');
  const result=await run('sarvam','What is my XP?');assert.equal(result.reply,'You have 247 XP.');
  assert.deepEqual(fixture.reads,[{userId:'account-a',tool:'get_scene',args:{},domains:['productivity']}]);
});
test('discovery transport failure fallback does not drop existing explicitly selected write schema',async()=>{
  reset();let calls=0;globalThis.fetch=async(_url,init)=>{const body=JSON.parse(init.body);
    if(++calls===1)return new Response('unavailable',{status:503});
    assert.ok(body.tools.some(t=>t.function.name==='create_task'));
    assert.ok(!body.tools.some(t=>t.function.name==='propose_fam_invite'));return response({content:'What title should I use?'});};
  const result=await run('openrouter','Create a task');assert.equal(result.issue,undefined);assert.match(result.reply,/title/);assert.equal(calls,2);
  assert.deepEqual(fixture.reads,[{userId:'account-a',tool:'get_scene',args:{},domains:['tasks']}]);
});

for(const provider of ['sarvam','openrouter'])test(`${provider} discovery admits new scoped read tools without preview or mutation`,async()=>{
  for(const [request,domain,tool] of [['मेरी दिनचर्याएँ दिखाओ','routines','list_routines'],['मेरे पढ़ने के तय समय बताओ','schedule','get_availability']]){
    reset();let calls=0;globalThis.fetch=async(_url,init)=>{const body=JSON.parse(init.body);if(++calls===1)return response({content:JSON.stringify({domains:[domain]})});
      assert.ok(body.tools.some(t=>t.function.name===tool));assert.ok(!body.tools.some(t=>['create_task','propose_fam_invite','preview_routine_run','preview_routine_delete'].includes(t.function.name)));
      return calls===2?response({tool_calls:[toolCall(tool,{})]}):response({content:'Saved settings retrieved.'});};
    const result=await run(provider,request);assert.equal(result.issue,undefined);assert.equal(calls,3);assert.deepEqual(fixture.reads.filter(r=>r.tool!=='get_scene').map(r=>r.tool),[tool]);
  }
});

function copyPlan(query='DSA'){return {version:1,objective:'Copy named task to Dump',userConstraints:[],constraints:{maxSteps:8,validateAllBeforeExecution:true},steps:[{id:'find',capabilityId:'tasks.search',input:{query,list:'all',status:'all'},dependsOn:[]},{id:'copy',capabilityId:'tasks.duplicate',input:{taskId:{$result:{stepId:'find',path:'tasks.0.id'}},expectedVersion:{$result:{stepId:'find',path:'tasks.0.version'}},destination:'BACKLOG'},dependsOn:['find']}]};}
function copyBatchPlan(second='Routine study'){const p=copyPlan();p.steps.push({id:'find-routine',capabilityId:'tasks.search',input:{query:second,list:'all',status:'all'},dependsOn:[]},{id:'copy-routine',capabilityId:'tasks.duplicate',input:{taskId:{$result:{stepId:'find-routine',path:'tasks.0.id'}},expectedVersion:{$result:{stepId:'find-routine',path:'tasks.0.version'}},destination:'BACKLOG'},dependsOn:['find-routine']});return p;}
for(const provider of ['sarvam','openrouter'])test(`${provider} composes exact named backlog duplication through the shared planner and receipt`,async()=>{
  reset();fixture.allowCopy=true;let calls=0;globalThis.fetch=async(_url,init)=>{const body=JSON.parse(init.body);if(++calls===1)return response({content:'{"domains":["tasks"]}'});
    assert.ok(body.tools.some(t=>t.function.name==='duplicate_task'));assert.ok(!body.tools.some(t=>t.function.name==='create_task'));return response({tool_calls:[toolCall('execute_workflow_plan',copyPlan())]});};
  const result=await run(provider,'Copy task DSA to backlog');assert.equal(result.issue,undefined,JSON.stringify(result));assert.match(result.reply,/Copied.*DSA.*Dump/);assert.deepEqual(fixture.reads.filter(x=>x.tool==='duplicate_task'),[{userId:'account-a',tool:'duplicate_task',args:{taskId:'fixture-DSA',expectedVersion:2,destination:'BACKLOG'},domains:['tasks']}]);assert.equal(calls,2);
});
for(const provider of ['sarvam','openrouter'])test(`${provider} composes repeated backlog-copy primitives after exact independent lookups`,async()=>{
  reset();fixture.allowCopy=true;let calls=0;globalThis.fetch=async(_url,init)=>{const body=JSON.parse(init.body);if(++calls===1)return response({content:'{"domains":["tasks"]}'});assert.ok(body.tools.some(t=>t.function.name==='duplicate_task'));return response({tool_calls:[toolCall('execute_workflow_plan',copyBatchPlan())]});};
  const result=await run(provider,'Copy task DSA to backlog and copy task Routine study to backlog');assert.equal(result.issue,undefined,JSON.stringify(result));const copies=fixture.reads.filter(x=>x.tool==='duplicate_task');assert.equal(copies.length,2);assert.deepEqual(copies.map(x=>x.args.taskId),['fixture-DSA','fixture-Routine study']);assert.equal(calls,2);
});
for(const provider of ['sarvam','openrouter'])test(`${provider} composes repeated Hinglish and Hindi backlog-copy clauses`,async()=>{
 for(const request of ['DSA ko backlog me copy kar do aur Maths ko backlog me copy kar do','DSA को बैकलॉग में कॉपी कर दो और Maths को बैकलॉग में कॉपी कर दो']){
  reset();fixture.allowCopy=true;let calls=0;globalThis.fetch=async()=>++calls===1?response({content:'{"domains":["tasks"]}'}):response({tool_calls:[toolCall('execute_workflow_plan',copyBatchPlan('Maths'))]});
  const result=await run(provider,request);assert.equal(result.issue,undefined,JSON.stringify(result));assert.equal(fixture.reads.filter(x=>x.tool==='duplicate_task').length,2,request);
 }
});
for(const provider of ['sarvam','openrouter'])test(`${provider} duplicates an exact named task from direct Hinglish/Hindi backlog requests`,async()=>{
 for(const request of ['DSA ko backlog me copy kar do','DSA को बैकलॉग में कॉपी कर दो']){
  reset();fixture.allowCopy=true;let calls=0;globalThis.fetch=async(_url,init)=>{if(++calls===1)return response({content:'{"domains":["tasks"]}'});const body=JSON.parse(init.body);assert.ok(body.tools.some(t=>t.function.name==='duplicate_task'));return response({tool_calls:[toolCall('execute_workflow_plan',copyPlan())]});};
  const result=await run(provider,request);assert.equal(result.issue,undefined,JSON.stringify(result));assert.match(result.reply,/Copied.*DSA.*Dump/);
  assert.equal(fixture.reads.filter(x=>x.tool==='duplicate_task').length,1);assert.equal(fixture.reads.find(x=>x.tool==='duplicate_task').args.destination,'BACKLOG');
 }
});
test('copy rejects model-substituted title, literal IDs, read-only and negated or conditional requests',async()=>{
  const requests = [
    ['Copy task DSA to backlog', copyPlan('Other'), 'invalid-action-plan'],
    ['Show my tasks', copyPlan(), 'invalid-action-plan'],
    ['Do not copy task DSA to backlog', copyPlan(), 'invalid-action-plan'],
    ['अगर DSA को बैकलॉग में कॉपी कर दो', copyPlan(), 'unsupported-condition'],
  ];
  for (const [request, proposal, issue] of requests) {
    reset(); let calls = 0;
    globalThis.fetch = async () => ++calls === 1
      ? response({ content: '{"domains":["tasks"]}' })
      : response({ tool_calls: [toolCall('execute_workflow_plan', proposal)] });
    const result = await run('sarvam', request);
    assert.equal(result.issue, issue);
    assert.ok(!fixture.reads.some(x => x.tool === 'duplicate_task' || x.tool === 'search_tasks'));
  }
  reset();let calls=0;globalThis.fetch=async()=>++calls===1?response({content:'{"domains":["tasks"]}'}):response({tool_calls:[toolCall('duplicate_task',{taskId:'fixture-task',expectedVersion:2,destination:'BACKLOG'})]});const result=await run('openrouter','Copy task DSA to backlog');assert.equal(result.issue,'invalid-action-plan');assert.ok(!fixture.reads.some(x=>x.tool==='duplicate_task'));
});
test('copy success narration requires a committed receipt',()=>{assert.equal(finalTextReply('Copied DSA into Dump.',[]).issue,'unverified-action');assert.match(finalTextReply('Copied DSA into Dump.',[{tool:'duplicate_task',ok:true,result:{title:'DSA',id:'new-copy',type:'BACKLOG',version:1},logId:'receipt-copy'}]).reply,/Copied.*DSA.*Dump/);});
function ruleDeletePlan(){return {version:1,objective:'Prepare notification rule deletion review',userConstraints:[],constraints:{maxSteps:8,validateAllBeforeExecution:true},steps:[{id:'delete-preview',capabilityId:'assistant.rules.delete.preview',input:{name:'Study cue'},dependsOn:[]}]};}
for(const provider of ['sarvam','openrouter'])test(`${provider} prepares exact proactive-rule deletion preview and waits for visible confirmation`,async()=>{
 reset();let calls=0;globalThis.fetch=async(_url,init)=>{const body=JSON.parse(init.body);if(++calls===1)return response({content:'{"domains":["settings"]}'});assert.ok(body.tools.some(t=>t.function.name==='preview_proactive_rule_delete'));if(calls===2)return response({tool_calls:[toolCall('execute_workflow_plan',ruleDeletePlan())]});return response({content:'The notification rule is ready for review.'});};
 const result=await run(provider,'Delete notification rule Study cue');assert.equal(result.issue,undefined,JSON.stringify(result));assert.match(result.reply,/nothing has been deleted yet/i);assert.deepEqual(fixture.reads.filter(x=>x.tool==='preview_proactive_rule_delete'),[{userId:'account-a',tool:'preview_proactive_rule_delete',args:{name:'Study cue'},domains:['tasks','settings']}]);assert.equal(calls,3);
});

for (const provider of ['sarvam','openrouter']) test(`${provider} scoped settings read never exposes private preference or write tools`,async()=>{
 reset();let calls=0;globalThis.fetch=async(_url,init)=>{const body=JSON.parse(init.body);if(++calls===1)return response({content:'{"domains":["settings","routines","reminders"]}'});assert.ok(body.tools.some(t=>t.function.name==='get_assistant_settings'));assert.ok(!body.tools.some(t=>['set_routine_enabled','preview_reminder_cancel','list_saved_preferences'].includes(t.function.name)));if(calls===2)return response({tool_calls:[toolCall('get_assistant_settings',{})]});return response({content:'Settings retrieved.'});};
 const result=await run(provider,'मेरी सहायक सेटिंग बताओ');assert.equal(result.issue,undefined);assert.ok(fixture.reads.some(row=>row.tool==='get_assistant_settings'));assert.ok(!fixture.reads.some(row=>['set_routine_enabled','list_saved_preferences'].includes(row.tool)));
});
for(const provider of ['sarvam','openrouter']) test(`${provider} explicit routine toggle rejects a different name or opposite state before dispatch`,async()=>{
 for(const args of [{name:'Other',enabled:false},{name:'Study prep',enabled:true}]){
 reset();fixture.allowToggle=true;let calls=0;globalThis.fetch=async(_url,init)=>{const body=JSON.parse(init.body);if(++calls===1)return response({content:'{"domains":["routines"]}'});assert.ok(body.tools.some(t=>t.function.name==='set_routine_enabled'));return response({tool_calls:[toolCall('set_routine_enabled',args)]});};
 const result=await run(provider,'Disable routine Study prep');assert.equal(result.issue,'invalid-action-plan');assert.ok(!fixture.reads.some(row=>row.tool==='set_routine_enabled'));}
});
for(const provider of ['sarvam','openrouter']) test(`${provider} routes exact Hinglish and Hindi routine toggles through the confirmed shared tool`,async()=>{
 for(const [request,enabled] of [['routine Study prep ko band kar do',false],['मेरी Study prep routine चालू कर दो',true]]){
  reset();fixture.allowToggle=true;let calls=0;globalThis.fetch=async(_url,init)=>{const body=JSON.parse(init.body);calls++;
   if(calls===1)return response({content:'{"domains":["routines"]}'});
   assert.ok(body.tools.some(t=>t.function.name==='set_routine_enabled'));
   return response({tool_calls:[toolCall('set_routine_enabled',{name:'Study prep',enabled})]});
  };
  const result=await run(provider,request);assert.equal(result.issue,undefined,JSON.stringify(result));
  const toggle=fixture.reads.find(row=>row.tool==='set_routine_enabled');assert.equal(toggle?.args.name,'Study prep');assert.equal(toggle?.args.enabled,enabled);
  assert.ok(result.toolResults.some(row=>row.tool==='set_routine_enabled'&&row.logId));
 }
});
for(const provider of ['sarvam','openrouter']) test(`${provider} prepares an exact Hindi/Hinglish reminder review without cancelling it`,async()=>{
 for(const [request,title] of [['reminder Dentist ko cancel kar do','Dentist'],['Dentist reminder को रद्द कर दो','Dentist']]){
  reset();let calls=0;globalThis.fetch=async(_url,init)=>{const body=JSON.parse(init.body);calls++;
   if(calls===1)return response({content:'{"domains":["reminders"]}'});
   if(calls===2){assert.ok(body.tools.some(t=>t.function.name==='preview_reminder_cancel'));return response({tool_calls:[toolCall('preview_reminder_cancel',{title})]});}
   return response({content:'I prepared the cancellation review. Nothing has been cancelled.'});
  };
  const result=await run(provider,request);assert.equal(result.issue,undefined,JSON.stringify(result));
  const preview=result.toolResults.find(row=>row.tool==='preview_reminder_cancel');assert.equal(preview?.result.reminderCancelPreview.title,title);
  assert.equal(preview?.logId,undefined);assert.match(result.reply,/review|cancel/i);
 }
});
for(const provider of ['sarvam','openrouter']) test(`${provider} rejects substituted and compound reminder cancellation previews`,async()=>{
 reset();let calls=0;globalThis.fetch=async()=>++calls===1?response({content:'{"domains":["reminders"]}'}):response({tool_calls:[toolCall('preview_reminder_cancel',{title:'Other'})]});
 const mismatch=await run(provider,'reminder Dentist ko cancel kar do');assert.equal(mismatch.issue,'invalid-action-plan');assert.ok(!fixture.reads.some(row=>row.tool==='preview_reminder_cancel'));
 reset();calls=0;globalThis.fetch=async()=>++calls===1?response({content:'{"domains":["reminders"]}'}):response({tool_calls:[toolCall('execute_workflow_plan',{version:1,objective:'Cancel one reminder',userConstraints:[],constraints:{maxSteps:8,validateAllBeforeExecution:true},steps:[
  {id:'preview',capabilityId:'assistant.reminders.cancel.preview',input:{title:'Dentist'},dependsOn:[]},
  {id:'list',capabilityId:'assistant.reminders.read',input:{},dependsOn:[]},
 ]})]});
 const compound=await run(provider,'cancel my reminder for Dentist');assert.equal(compound.issue,'invalid-action-plan');assert.ok(!fixture.reads.some(row=>row.tool==='preview_reminder_cancel'||row.tool==='list_reminders'));
});
test('verified routine state reply requires actual recorded receipt; reminder preview is not cancellation',()=>{
 const receipt={tool:'set_routine_enabled',ok:true,result:{name:'Study prep',enabled:false,version:2}};
 assert.equal(finalTextReply('I disabled your routine.',[receipt]).issue,'unverified-action');assert.match(finalTextReply('I disabled your routine.',[{...receipt,logId:'receipt'}]).reply,/Study prep.*disabled.*No routine was run/);
 assert.equal(finalTextReply('I cancelled the reminder.',[{tool:'preview_reminder_cancel',ok:true,result:{reminderCancelPreview:{title:'Read'}}}]).issue,'unverified-action');
});
test('proactive rule narration uses only an account-scoped setter receipt and states delivery limits',()=>{
 const unverified={tool:'set_proactive_rule_enabled',ok:true,result:{name:'Study cue',enabled:false,changed:true}};
 assert.equal(finalTextReply('I disabled the rule.',[unverified]).issue,'unverified-action');
 const verified={...unverified,logId:'rule-receipt'};
 assert.match(finalTextReply('Saved.',[verified]).reply,/Study cue.*disabled.*device scheduling and notification delivery are not confirmed/i);
});

const tieredRequest='Create DSA as Tier A and Routine study as Tier C';
const tieredSteps=[{id:'dsa',capabilityId:'tasks.create',input:{title:'DSA',tier:'A',type:'DAILY'},dependsOn:[]},{id:'routine',capabilityId:'tasks.create',input:{title:'Routine study',tier:'C',type:'DAILY'},dependsOn:[]}];
const tieredPlan=steps=>({version:1,objective:'Create both tasks',constraints:{maxSteps:8,validateAllBeforeExecution:true},steps});
for(const provider of ['sarvam','openrouter'])test(`${provider} executes both literal tiered creations and rejects incomplete or swapped batches`,async()=>{
 for(const [steps,expected] of [[tieredSteps,2],[[tieredSteps[0]],0],[[{...tieredSteps[0],input:{title:'DSA',tier:'C',type:'DAILY'}},tieredSteps[1]],0]]){
  reset();fixture.allowCreate=true;let calls=0;globalThis.fetch=async()=>{if(++calls>3)throw new Error('unexpected model retry');return calls===1?response({tool_calls:[toolCall('execute_workflow_plan',tieredPlan(steps))]}):response({content:'Created requested tasks.'});};
  const result=await run(provider,tieredRequest,{semanticDiscovery:false});assert.equal(fixture.reads.filter(x=>x.tool==='create_task').length,expected,JSON.stringify(result));if(!expected)assert.equal(result.issue,'invalid-action-plan');
 }
});

const completionPlan=(titles,override={})=>({version:1,objective:'Complete every named task',constraints:{maxSteps:8,validateAllBeforeExecution:true},steps:titles.flatMap((title,index)=>[
 {id:`find-${index}`,capabilityId:'tasks.search',input:{query:override.query?.[index]??title,list:'all',status:'open',offset:0,limit:10},dependsOn:[]},
 {id:`complete-${index}`,capabilityId:'tasks.complete',input:{taskId:{$result:{stepId:`find-${index}`,path:'tasks.0.id'}}},dependsOn:[`find-${index}`]},
])});
for(const provider of ['sarvam','openrouter'])test(`${provider} completes exact named tasks from Hindi/Hinglish through search, dependency and receipt`,async()=>{
 for(const [request,targets] of [['DSA task complete kar do',['DSA']],['DSA और Maths tasks पूरे कर दो',['DSA','Maths']]]){
  reset();fixture.allowComplete=true;let calls=0;
  globalThis.fetch=async(_url,init)=>{calls++;const body=JSON.parse(init.body);if(calls===1)return response({content:JSON.stringify({domains:['tasks'],actions:[{id:'tasks.complete',targets}]})});
    assert.ok(body.tools.some(t=>t.function.name==='complete_task'));assert.ok(body.tools.some(t=>t.function.name==='search_tasks'));
    return response({tool_calls:[toolCall('execute_workflow_plan',completionPlan(targets))]});};
  const result=await run(provider,request);assert.equal(result.issue,undefined,JSON.stringify(result));
  assert.equal(fixture.reads.filter(x=>x.tool==='complete_task').length,targets.length,JSON.stringify(result));
  assert.equal(fixture.reads.filter(x=>x.tool==='search_tasks').length,targets.length);
  assert.ok(fixture.reads.every(x=>x.userId==='account-a'));
  assert.ok(result.toolResults.some(x=>x.tool==='complete_task'&&x.logId));
 }
});
for(const provider of ['sarvam','openrouter'])test(`${provider} rejects ambiguous, substituted, conditional and negated multilingual completions before a write`,async()=>{
  for(const [request,proposal,ambiguous,resultMismatch] of [
  ['DSA task complete kar do',completionPlan(['DSA']),true,false],
  ['DSA task complete kar do',completionPlan(['DSA'],{query:['Other']}),false,false],
  ['DSA task complete kar do',completionPlan(['DSA']),false,true],
  ['DSA task complete mat karna',completionPlan(['DSA']),false,false],
  ['Maine DSA complete kar diya',completionPlan(['DSA']),false,false],
  ['DSA is already complete',completionPlan(['DSA']),false,false],
  ['Agar DSA ho jaye then complete kar do',completionPlan(['DSA']),false,false],
 ]){
  reset();fixture.allowComplete=true;fixture.ambiguousCompleteQuery=ambiguous?'DSA':null;fixture.searchResultTitleOverride=resultMismatch?'DSA project':null;let calls=0;
  globalThis.fetch=async()=>++calls===1?response({content:JSON.stringify({domains:['tasks'],actions:[{id:'tasks.complete',targets:['DSA']}]})}):response({tool_calls:[toolCall('execute_workflow_plan',proposal)]});
  const result=await run(provider,request);assert.equal(fixture.reads.filter(x=>x.tool==='complete_task').length,0,JSON.stringify(result));
  if(ambiguous||resultMismatch){assert.match(result.reply,/more than one|ambiguous/i);assert.equal(fixture.reads.filter(x=>x.tool==='search_tasks').length,1);}else assert.equal(fixture.reads.filter(x=>x.tool==='search_tasks').length,0);
 }
});

const habitPlan=(titles,date,skipped,queryOverrides=[])=>({version:1,objective:skipped?'Skip the named habit occurrences':'Restore the named habit occurrences',constraints:{maxSteps:8,validateAllBeforeExecution:true},steps:titles.flatMap((title,index)=>[
 {id:`habit-search-${index}`,capabilityId:'tasks.search',input:{query:queryOverrides[index]??title,list:'habits',status:'open',offset:0,limit:10},dependsOn:[]},
 {id:`habit-change-${index}`,capabilityId:'tasks.habit.occurrence.set',input:{taskId:{$result:{stepId:`habit-search-${index}`,path:'tasks.0.id'}},expectedVersion:{$result:{stepId:`habit-search-${index}`,path:'tasks.0.version'}},scheduledDate:date,skipped},dependsOn:[`habit-search-${index}`]},
])});
const dateAfter=(days)=>{const value=new Date();value.setUTCDate(value.getUTCDate()+days);return value.toISOString().slice(0,10);};
for(const provider of ['sarvam','openrouter'])test(`${provider} skips/restores exact Hindi/Hinglish habit occurrences through the versioned shared capability`,async()=>{
 for(const [request,targets,date,skipped] of [
  [`DSA habit ko ${dateAfter(2)} ko skip kar do`,['DSA'],dateAfter(2),true],
  [`DSA habit ko ${dateAfter(3)} pe restore kar do`,['DSA'],dateAfter(3),false],
  [`DSA और Maths habits aaj skip kar do`,['DSA','Maths'],dateAfter(0),true],
 ]){
  reset();fixture.allowHabit=true;let calls=0;
  globalThis.fetch=async(_url,init)=>{calls++;const body=JSON.parse(init.body);if(calls===1)return response({content:JSON.stringify({domains:['tasks'],actions:[{id:'tasks.habit.occurrence.set',targets}]})});
    assert.ok(body.tools.some(t=>t.function.name==='set_habit_occurrence'));return response({tool_calls:[toolCall('execute_workflow_plan',habitPlan(targets,date,skipped))]});};
  const result=await run(provider,request);assert.equal(result.issue,undefined,JSON.stringify(result));
  assert.equal(fixture.reads.filter(x=>x.tool==='set_habit_occurrence').length,targets.length,JSON.stringify(result));
  assert.ok(fixture.reads.every(x=>x.userId==='account-a'));
  assert.ok(result.toolResults.some(x=>x.tool==='set_habit_occurrence'&&x.logId));
 }
});
for(const provider of ['sarvam','openrouter'])test(`${provider} rejects ambiguous, wrong-title, mixed-state and conditional habit changes before mutation`,async()=>{
 for(const [request,targets,planOptions,ambiguous,mismatch] of [
  [`DSA habit ko ${dateAfter(2)} ko skip kar do`,['DSA'],{date:dateAfter(2),skipped:true},true,false],
  [`DSA habit ko ${dateAfter(2)} ko skip kar do`,['DSA'],{date:dateAfter(2),skipped:true,queryOverrides:['Other']},false,false],
  [`DSA habit ko ${dateAfter(2)} ko skip kar do`,['DSA'],{date:dateAfter(2),skipped:true},false,true],
  [`DSA habit ko ${dateAfter(2)} ko skip kar do`,['DSA'],{date:dateAfter(3),skipped:true},false,false],
  [`DSA habit ko ${dateAfter(2)} ko skip kar do`,['DSA'],{date:dateAfter(2),skipped:true,unscheduled:true},false,false],
  [`DSA habit mat skip karna ${dateAfter(2)}`,['DSA'],{date:dateAfter(2),skipped:true},false,false],
  [`Agar DSA habit due ho then skip kar do ${dateAfter(2)}`,['DSA'],{date:dateAfter(2),skipped:true},false,false],
  [`DSA skip and restore Maths today`,['DSA','Maths'],{date:dateAfter(0),skipped:true},false,false],
 ]){
  reset();fixture.allowHabit=true;fixture.ambiguousHabitQuery=ambiguous?'DSA':null;fixture.searchResultTitleOverride=mismatch?'DSA project':null;
  if(planOptions.unscheduled){const weekday=new Date(`${planOptions.date}T00:00:00Z`).getUTCDay();fixture.searchRepeatDaysOverride=[0,1,2,3,4,5,6].filter(day=>day!==weekday).join(',');}let calls=0;
  globalThis.fetch=async()=>++calls===1?response({content:JSON.stringify({domains:['tasks'],actions:[{id:'tasks.habit.occurrence.set',targets}]})}):response({tool_calls:[toolCall('execute_workflow_plan',habitPlan(targets,planOptions.date,planOptions.skipped,planOptions.queryOverrides??[]))]});
  const result=await run(provider,request);assert.equal(fixture.reads.filter(x=>x.tool==='set_habit_occurrence').length,0,JSON.stringify(result));
  if(ambiguous||mismatch){assert.match(result.reply,/ambiguous|more than one matching task or habit|exact item/i);assert.equal(fixture.reads.filter(x=>x.tool==='search_tasks').length,1);}
  else if(planOptions.unscheduled){assert.match(result.reply,/not one of this weekly habit’s scheduled days/i);assert.equal(fixture.reads.filter(x=>x.tool==='search_tasks').length,1);}
  else assert.equal(fixture.reads.filter(x=>x.tool==='search_tasks').length,0);
 }
});

// A single plan uses existing independent primitives. Neither the test nor
// the app creates a special combined tool for a task/Focus/music request.
for (const provider of ['sarvam','openrouter']) test(`${provider} composes ordinary task and device primitives before dispatch`, async()=>{
  const request='Create DSA as Tier A and Routine study as Tier C and start a focus timer for 30 minutes and play music';
  const creates=[{id:'a',capabilityId:'tasks.create',input:{title:'DSA',tier:'A'},dependsOn:[]},
    {id:'b',capabilityId:'tasks.create',input:{title:'Routine study',tier:'C'},dependsOn:[]}];
  const focus={id:'f',capabilityId:'focus.start',input:{minutes:30,taskSelection:'none'},dependsOn:['a','b']};
  const music={id:'m',capabilityId:'audio.music.control',input:{channel:'music',action:'play'},dependsOn:['f']};
  for(const [steps,valid] of [[[...creates,focus,music],true],[creates,false],[[...creates,{...focus,input:{...focus.input,minutes:15}},music],false],[[...creates,focus,{...music,input:{channel:'music',action:'pause'}}],false],[[...creates,focus],false],[[{...creates[0],input:{title:'DSA',tier:'C'}},creates[1],focus,music],false]]){
    reset();fixture.allowDurable=true;fixture.allowCreate=true;let calls=0;
    globalThis.fetch=async(_url,init)=>{const body=JSON.parse(init.body);if(++calls===1)return response({content:'{"domains":["tasks"],"actions":[]}'});
      const planner=body.tools.find(tool=>tool.function.name==='execute_workflow_plan');
      assert.ok(planner.function.parameters.properties.steps.items.properties.capabilityId.enum.includes('focus.start'));
      assert.ok(planner.function.parameters.properties.steps.items.properties.capabilityId.enum.includes('audio.music.control'));
      return response({tool_calls:[toolCall('execute_workflow_plan',{version:1,objective:'Requested actions',constraints:{maxSteps:8,validateAllBeforeExecution:true},steps})]});};
    const result=await runAssistantTurn('account-a',request,scene,[],personal,undefined,'request-test',[],'workflow-test',undefined,provider,{semanticDiscovery:true});
    if(valid){assert.equal(result.issue,'device-action-pending');assert.equal(fixture.reads.filter(row=>row.tool==='create_task').length,2);
      assert.equal(fixture.savedPlans.length,1);assert.equal(fixture.savedPlans[0].plan.steps.length,4);
      assert.equal(result.toolResults.find(row=>row.tool==='start_focus_session').result.pendingDeviceAction.input.minutes,30);
      assert.equal(fixture.finished.at(-1).state,'WAITING_DEVICE');assert.equal(result.toolResults.some(row=>row.tool==='control_music'),false);
    }else{assert.equal(result.issue,'invalid-action-plan');assert.equal(fixture.reads.some(row=>row.tool==='create_task'),false);assert.equal(fixture.savedPlans.length,0);}
  }
});
for (const provider of ['sarvam','openrouter']) test(`${provider} exposes and validates the new ordinary setting and rule read`, async()=>{
  for(const [message,enabled,valid] of [['Enable assistant reply autoplay',true,true],['Turn off autoplay for assistant replies',false,true],['Autoplay on kar do',true,true],['Enable assistant reply autoplay',false,false],['Should I enable assistant reply autoplay?',true,false],['Enable assistant reply autoplay and create a task called DSA',true,false]]){
    reset();fixture.allowAutoplay=true;let calls=0;
    globalThis.fetch=async()=>{if(++calls===1)return response({content:'{"domains":["settings"],"actions":[]}'});
      return response({tool_calls:[toolCall('set_reply_autoplay',{enabled})]});};
    const result=await run(provider,message);
    if(valid){assert.equal(result.issue,undefined);assert.match(result.reply,enabled?/enabled/:/disabled/);assert.equal(fixture.reads.filter(row=>row.tool==='set_reply_autoplay').length,1);}
    else{assert.equal(result.issue,'invalid-action-plan');assert.equal(fixture.reads.some(row=>row.tool==='set_reply_autoplay'),false);}
  }
  reset();let calls=0;
  globalThis.fetch=async(_url,init)=>{const body=JSON.parse(init.body);if(++calls===1)return response({content:'{"domains":["settings"],"actions":[]}'});
    assert.ok(body.tools.some(tool=>tool.function.name==='list_proactive_rules'));assert.ok(!body.tools.some(tool=>tool.function.name==='set_reply_autoplay'));
    return calls===2?response({tool_calls:[toolCall('list_proactive_rules',{})]}):response({content:'Study cue is enabled.'});};
  const result=await run(provider,'List my proactive rules');assert.equal(result.issue,undefined);assert.equal(fixture.reads.filter(row=>row.tool==='list_proactive_rules').length,1);
});
test('autoplay narration and decoded client effects require a verified logged receipt',async()=>{
 const {decodeOnlineAssistantReply}=await import('../src/lib/assistant/onlineReply.ts');
 const bare=finalTextReply('Autoplay is now enabled.',[],['set_reply_autoplay']);assert.equal(bare.issue,'unverified-action');
 const result={autoPlayAssistantReplies:true,changed:true,effectiveOn:'next-assistant-turn'};
 const unverified={tool:'set_reply_autoplay',ok:true,result};
 assert.equal(finalTextReply('Done',[unverified]).issue,'unverified-action');
 assert.equal(decodeOnlineAssistantReply(true,200,{reply:'Done',toolResults:[unverified]}).mutations.length,0);
 const verified={...unverified,logId:'receipt'};
 assert.match(finalTextReply('Done',[verified]).reply,/enabled/);
 assert.equal(decodeOnlineAssistantReply(true,200,{reply:'Done',toolResults:[verified]}).mutations[0].result.autoPlayAssistantReplies,true);
});

// Replay the routing boundary observed with both live providers: a length-limited
// classifier must not disable an otherwise explicit ordinary app capability.
for (const provider of ['sarvam','openrouter']) test(`${provider} retains explicit basic tools when discovery is truncated`,async()=>{
  const runCase=async(message,tool,args,setup=()=>{},verify=()=>{},workflow=false)=>{
    reset();setup();let calls=0,lastBody;
    globalThis.fetch=async(_url,init)=>{
      const body=lastBody=JSON.parse(init.body);
      if(++calls===1)return Response.json({choices:[{message:{content:''},finish_reason:'length'}]});
      assert.ok(body.tools.some(t=>t.function.name===tool),`${message}: ${body.tools.map(t=>t.function.name).join(", ")}`);
      verify(body);
      if(calls===2)return response({tool_calls:[toolCall(tool,args)]});
      return response({content:'Here is the verified result.'});
    };
    const result=await runAssistantTurn('account-a',message,scene,[],personal,undefined,workflow?'request-test':undefined,[],workflow?'workflow-test':undefined,undefined,provider,{semanticDiscovery:true});
    assert.ok(result.issue===undefined||result.issue==='device-action-pending',`${JSON.stringify(result)}; calls=${calls}; tools=${lastBody?.tools?.map(t=>t.function.name).join(',')}`);
    return result;
  };
  await runCase('Make a task called DSA.','create_task',{title:'DSA'},()=>{fixture.allowCreate=true;},body=>assert.match(body.messages[0].content,/A title alone is sufficient/));
  await runCase('Show the full details for Graph revision.','get_task_details',{title:'Graph revision'},()=>{},body=>{
    assert.ok(!body.tools.some(t=>['create_task','complete_task'].includes(t.function.name)));
  });
  assert.ok(!fixture.reads.some(row=>row.tool==='get_scene'));
  await runCase('Mark Graph revision complete.','execute_workflow_plan',completionPlan(['Graph revision']),()=>{fixture.allowComplete=true;},body=>{
    assert.ok(body.tools.some(t=>t.function.name==='complete_task'));
    assert.ok(!body.tools.some(t=>t.function.name==='resolve_priority_task'));
  });
  assert.equal(fixture.reads.filter(row=>row.tool==='complete_task').length,1);
  const focus=await runCase('Start a 23-minute focus timer.','start_focus_session',{minutes:23,taskSelection:'none'},()=>{fixture.allowDurable=true;},body=>{
    assert.ok(!body.tools.some(t=>['search_tasks','get_scene'].includes(t.function.name)));
  },true);
  assert.equal(focus.issue,'device-action-pending');
  assert.equal(focus.toolResults.find(row=>row.tool==='start_focus_session').result.pendingDeviceAction.input.minutes,23);
  await runCase('Turn on automatic playback of assistant replies.','set_reply_autoplay',{enabled:true},()=>{fixture.allowAutoplay=true;});
  assert.equal(fixture.reads.filter(row=>row.tool==='set_reply_autoplay').length,1);
});
for (const provider of ['sarvam','openrouter']) test(`${provider} validates sequential creation and device actions before dispatch`,async()=>{
  const message='Create Algorithms as Tier A and Networking as Tier C, then start a 25-minute focus timer.';
  const a={id:'a',capabilityId:'tasks.create',input:{title:'Algorithms',tier:'A'},dependsOn:[]};
  const b={id:'b',capabilityId:'tasks.create',input:{title:'Networking',tier:'C'},dependsOn:[]};
  const focus={id:'f',capabilityId:'focus.start',input:{minutes:25,taskSelection:'none'},dependsOn:['a','b']};
  for(const [steps,valid] of [[[a,b,focus],true],[[{...focus,dependsOn:[]},a,b],false],[[a,b,{...focus,input:{minutes:15,taskSelection:'none'}}],false]]){
    reset();fixture.allowDurable=true;fixture.allowCreate=true;let calls=0;
    globalThis.fetch=async()=>++calls===1?Response.json({choices:[{message:{content:''},finish_reason:'length'}]}):response({tool_calls:[toolCall('execute_workflow_plan',tieredPlan(steps))]});
    const result=await runAssistantTurn('account-a',message,scene,[],personal,undefined,'request-test',[],'workflow-test',undefined,provider,{semanticDiscovery:true});
    assert.equal(result.issue,valid?'device-action-pending':'invalid-action-plan',JSON.stringify(result));
    assert.equal(fixture.reads.filter(row=>row.tool==='create_task').length,valid?2:0);
  }
});
test('tool-shaped text is not treated as an executed native call',()=>{
  const result=finalTextReply('{"tool":"get_task_details","arguments":{"title":"Graph revision"}}',[]);
  assert.equal(result.issue,'invalid-tool-json');assert.equal(result.toolResults.length,0);
});

// A rejected plan may be corrected once, without recording or running any
// step of the rejected plan. Test actual observed omissions and extra inputs.
for (const provider of ['sarvam','openrouter']) test(`${provider} corrects a rejected mixed plan at most once before dispatch`, async()=>{
  const request='Create Algorithms as Tier A and Networking as Tier C, then start a 25-minute focus timer.';
  const a={id:'a',capabilityId:'tasks.create',input:{title:'Algorithms',tier:'A'},dependsOn:[]};
  const b={id:'b',capabilityId:'tasks.create',input:{title:'Networking',tier:'C'},dependsOn:[]};
  const focus={id:'f',capabilityId:'focus.start',input:{minutes:25,taskSelection:'none'},dependsOn:['a','b']};
  for(const [bad,repair] of [[tieredPlan([a,b,{...focus,input:{minutes:25,taskSelection:'highest_priority'}}]),true],[tieredPlan([a]),true],[tieredPlan([a,b,{...focus,input:{minutes:99,taskSelection:'none'}}]),false]]){
    reset();fixture.allowDurable=true;fixture.allowCreate=true;let calls=0;
    globalThis.fetch=async(_url,init)=>{
      const body=JSON.parse(init.body);
      if(++calls===1)return Response.json({choices:[{message:{content:''},finish_reason:'length'}]});
      assert.equal(fixture.reads.filter(row=>row.tool==='create_task').length,0);
      assert.equal(fixture.savedPlans.length,0);
      if(calls===2)return response({tool_calls:[toolCall('execute_workflow_plan',bad)]});
      assert.equal(calls,3);
      assert.match(body.messages.at(-1).content,/rejected before any action ran/);
      assert.equal(body.messages.some(m=>m.role==='assistant'&&m.tool_calls),false);
      return response({tool_calls:[toolCall('execute_workflow_plan',repair?tieredPlan([a,b,focus]):bad)]});
    };
    const result=await runAssistantTurn('account-a',request,scene,[],personal,undefined,'request-test',[],'workflow-test',undefined,provider,{semanticDiscovery:true});
    assert.equal(calls,3);
    assert.equal(result.issue,repair?'device-action-pending':'invalid-action-plan');
    assert.equal(fixture.reads.filter(row=>row.tool==='create_task').length,repair?2:0);
    assert.equal(fixture.savedPlans.length,repair?1:0);
  }
});
for (const provider of ['sarvam','openrouter']) test(`${provider} corrects a literal completion ID through a fresh validated dependency plan`,async()=>{
  reset();fixture.allowComplete=true;let calls=0;
  globalThis.fetch=async(_url,init)=>{
    const body=JSON.parse(init.body);
    if(++calls===1)return response({content:'{"domains":["tasks"],"actions":[{"id":"tasks.complete","targets":["Graph revision"]}]}'});
    if(calls===2)return response({tool_calls:[toolCall('complete_task',{taskId:'fixture-Graph revision'})]});
    assert.equal(calls,3);assert.match(body.messages.at(-1).content,/rejected before any action ran/);
    assert.equal(fixture.reads.filter(row=>row.tool==='complete_task').length,0);
    return response({tool_calls:[toolCall('execute_workflow_plan',completionPlan(['Graph revision']))]});
  };
  const result=await run(provider,'Mark Graph revision complete.');
  assert.equal(result.issue,undefined,JSON.stringify(result));assert.equal(calls,3);
  assert.equal(fixture.reads.filter(row=>row.tool==='complete_task').length,1);
});

// Compatibility with the original provider path: a natural-language lookup
// is performed in one model round and the actual completion in the next.
// Literal IDs in model-authored plans still cannot bypass typed dependencies.
for (const provider of ['sarvam','openrouter']) test(`${provider} legacy completion requires unique prior authenticated search evidence`, async()=>{
  const message='Mark my software engineering task done';
  const target={id:'fixture-Software Engineering Lab',title:'Software Engineering Lab',type:'DAILY',version:1,isCompleted:false};
  const unique={tasks:[target],hasMore:false,offset:0};
  const scenarios=[
    {result:unique,valid:true},
    {result:unique,id:'different-task'},
    {result:unique,noSearch:true},
    {result:unique,explicitPlan:true},
    {result:{...unique,tasks:[target,{...target,id:'another-task'}]}},
    {result:{...unique,hasMore:true}},
    {result:{...unique,offset:1}},
    {result:{...unique,tasks:[{...target,virtualHabitOccurrence:true}]}},
    {result:{...unique,tasks:[{...target,titleTruncated:true}]}},
    {result:{...unique,tasks:[{...target,isCompleted:true}]}},
    {result:{...unique,tasks:[]}},
    {result:unique,emptyQuery:true},
  ];
  for (const scenario of scenarios) {
    reset();fixture.allowComplete=true;fixture.searchResultOverride=scenario.result;let calls=0;
    const id=scenario.id??target.id;
    globalThis.fetch=async(_url,init)=>{
      const body=JSON.parse(init.body);calls++;
      assert.ok(body.tools.some(t=>t.function.name==='complete_task'));
      if(calls===1&&!scenario.noSearch)return response({tool_calls:[toolCall('search_tasks',scenario.emptyQuery?{}:{query:message})]});
      if(scenario.explicitPlan)return response({tool_calls:[toolCall('execute_workflow_plan',{version:1,constraints:{maxSteps:8,validateAllBeforeExecution:true},steps:[{id:'complete',capabilityId:'tasks.complete',input:{taskId:id},dependsOn:[]}]})]});
      return response({tool_calls:[toolCall('complete_task',{taskId:id})]});
    };
    const result=await run(provider,message,{semanticDiscovery:false});
    const writes=fixture.reads.filter(row=>row.tool==='complete_task');
    assert.equal(writes.length,scenario.valid?1:0,JSON.stringify({scenario,result}));
    if(scenario.valid){assert.equal(calls,2);assert.equal(result.issue,undefined);assert.match(result.reply,/Completed “Software Engineering Lab”/);assert.ok(result.toolResults.some(row=>row.tool==='complete_task'&&row.logId));}
  }
});

for (const provider of ['sarvam','openrouter']) test(`${provider} direct trailing read observes creation instead of preflighting it`, async()=>{
  reset();fixture.allowCreate=true;fixture.allowDurable=true;let calls=0;
  globalThis.fetch=async()=>{
    calls++;
    if(calls===1) return response({tool_calls:[
      {...toolCall('create_task',{title:'New graph notes'}),id:'create-1'},
      {...toolCall('search_tasks',{query:'New graph notes',list:'all',status:'open'}),id:'search-1'},
    ]});
    return response({content:'Created the task.'});
  };
  const result=await runAssistantTurn('account-a','Create this task and confirm it appears: New graph notes',scene,[],personal,undefined,'request-test',[],'workflow-test',undefined,provider,{semanticDiscovery:false});
  assert.equal(result.issue,undefined,JSON.stringify(result));
  assert.deepEqual(fixture.reads.filter(x=>x.tool!=='get_scene').map(x=>x.tool),['create_task','search_tasks']);
  assert.deepEqual(result.toolResults.filter(x=>x.tool!=='get_scene').map(x=>x.tool),['create_task','search_tasks']);
  assert.equal(fixture.savedPlans.length,1);
  const [create,read]=fixture.savedPlans[0].plan.steps;
  assert.deepEqual(create.dependsOn,[]);
  assert.deepEqual(read.dependsOn,[create.id]);
});
for (const provider of ['sarvam','openrouter']) test(`${provider} direct leading read retains preflight before creation`, async()=>{
  reset();fixture.allowCreate=true;let calls=0;
  globalThis.fetch=async()=>{
    calls++;
    if(calls===1) return response({tool_calls:[
      {...toolCall('search_tasks',{query:'DSA',list:'all',status:'open'}),id:'search-1'},
      {...toolCall('create_task',{title:'New graph notes'}),id:'create-1'},
    ]});
    return response({content:'Created the task.'});
  };
  const result=await run(provider,'Search my tasks for DSA and create a task named New graph notes',{semanticDiscovery:false});
  assert.equal(result.issue,undefined,JSON.stringify(result));
  assert.deepEqual(fixture.reads.filter(x=>x.tool!=='get_scene').map(x=>x.tool),['search_tasks','create_task']);
});

const physicalHindiTask = 'मुझे कल जिम जाना है शाम को 6 से 8 बजे तक के लिए, प्लीज़ उसका एक टास्क बना दीजिए।';
const physicalHindiTimer = 'मैं अभी जिम में आया हुआ हूँ, प्लीज़ 2 घंटे का टाइमर चला दो।';
const physicalHindiConfirmation = 'जी हाँ, शुरू कर दो फोकस सेशन को।';
const physicalHindiQuestion = 'आप अभी जिम में हैं। 2 घंटे का टाइमर शुरू करने के लिए, क्या आप एक 2 घंटे का Focus सेशन चालू करना चाहते हैं? कृपया पुष्टि करें, और मैं इसे शुरू कर दूँगा।';
const hindiScene = {...scene,timeZone:'Asia/Kolkata'};
const { explicitHindiTimedTask, explicitLocalizedTimerMinutes, confirmedLocalizedTimerMinutes, literalTimedTaskMatches } = await import('../src/lib/assistant/localizedIntent.ts');
test('Hindi literal evidence resolves account-local tomorrow and explicit hours without assuming the host timezone',()=>{
  const evidence=explicitHindiTimedTask(physicalHindiTask,new Date('2026-12-27T20:00:00Z'),'Asia/Kolkata');
  assert.deepEqual(evidence,{title:'जिम जाना',scheduledDate:'2026-12-29',startMinutes:1080,endMinutes:1200});
  const input={title:'जिम जाना',scheduledDate:'2026-12-29',plannedStartTime:'2026-12-29T18:00:00+05:30',plannedEndTime:'2026-12-29T20:00:00+05:30'};
  assert.ok(literalTimedTaskMatches(input,evidence,'Asia/Kolkata'));
  assert.ok(literalTimedTaskMatches({...input,plannedStartTime:'2026-12-29T12:30:00Z',plannedEndTime:'2026-12-29T14:30:00Z'},evidence,'Asia/Kolkata'));
  assert.equal(literalTimedTaskMatches({...input,scheduledDate:'2026-12-28'},evidence,'Asia/Kolkata'),false);
  assert.equal(literalTimedTaskMatches({...input,plannedStartTime:'2026-12-29T06:00:00+05:30'},evidence,'Asia/Kolkata'),false);
  assert.equal(literalTimedTaskMatches({...input,plannedEndTime:undefined},evidence,'Asia/Kolkata'),false);
  assert.equal(literalTimedTaskMatches({...input,title:'Workout'},evidence,'Asia/Kolkata'),false);
  assert.deepEqual(explicitHindiTimedTask('मुझे आज किताब पढ़ना है सुबह ७:३० से ९ बजे तक, कृपया इसका एक टास्क बना दो।',new Date('2026-12-27T20:00:00Z'),'Asia/Kolkata'),{title:'किताब पढ़ना',scheduledDate:'2026-12-28',startMinutes:450,endMinutes:540});
  for(const request of [physicalHindiTask.replace('बना दीजिए','मत बना दीजिए'),physicalHindiTask.replace('शाम को','रात को').replace('6 से 8','1 से 2'),physicalHindiTask.replace('शाम को',''),physicalHindiTask.replace('6 से 8','8 से 6'),physicalHindiTask+' और एक रिमाइंडर बनाओ'])assert.equal(explicitHindiTimedTask(request,new Date(),'Asia/Kolkata'),null,request);
});
test('explicit multilingual timer and adjacent confirmation cannot infer missing or altered durations',()=>{
  for(const [request,minutes] of [[physicalHindiTimer,120],['कृपया ४५ मिनट का फोकस सेशन शुरू कर दो।',45],['2 ghante ka timer chala do',120],['Start a 2-hour timer.',120]])assert.equal(explicitLocalizedTimerMinutes(request),minutes,request);
  for(const request of ['क्या 2 घंटे का टाइमर चला दो?','2 घंटे का टाइमर मत चला दो','4 घंटे का टाइमर चला दो','2 घंटे का टाइमर चला दो और एक टास्क बना दो','फोकस शुरू कर दो'])assert.equal(explicitLocalizedTimerMinutes(request),null,request);
  const history=[{role:'user',content:physicalHindiTimer},{role:'assistant',content:physicalHindiQuestion}];
  assert.equal(confirmedLocalizedTimerMinutes(physicalHindiConfirmation,history),120);
  assert.equal(confirmedLocalizedTimerMinutes(physicalHindiConfirmation,[]),null);
  assert.equal(confirmedLocalizedTimerMinutes('हाँ',history),null);
  assert.equal(confirmedLocalizedTimerMinutes(physicalHindiConfirmation,[history[0],{role:'assistant',content:'क्या आप 25 मिनट का फोकस टाइमर चाहते हैं?'}]),null);
  assert.equal(confirmedLocalizedTimerMinutes(physicalHindiConfirmation,[...history,{role:'user',content:'thanks'},{role:'assistant',content:'Welcome!'}]),null);
});
for(const provider of ['sarvam','openrouter'])test(`${provider} exact physical Hindi task preserves the date and time slot through shared create_task`,async()=>{
  for(const invalid of [null,'missing-slot','wrong-date','wrong-clock','extra-action']){
    reset();fixture.allowCreate=true;fixture.allowDurable=true;let calls=0;
    globalThis.fetch=async(_url,init)=>{
      const body=JSON.parse(init.body);calls++;
      assert.deepEqual(body.tools.map(t=>t.function.name),['create_task','execute_workflow_plan']);
      const evidence=JSON.parse(body.messages.find(m=>m.role==='user'&&m.content.includes('<literal_task_evidence>')).content.match(/<literal_task_evidence>(.*?)<\/literal_task_evidence>/s)[1]);
      assert.equal(evidence.title,'जिम जाना');assert.equal(evidence.timeZone,'Asia/Kolkata');assert.equal(evidence.startLocal,'18:00');assert.equal(evidence.endLocal,'20:00');
      const input={title:evidence.title,scheduledDate:evidence.scheduledDate,plannedStartTime:`${evidence.scheduledDate}T18:00:00+05:30`,plannedEndTime:`${evidence.scheduledDate}T20:00:00+05:30`};
      if(invalid==='missing-slot'){delete input.plannedStartTime;delete input.plannedEndTime;}
      if(invalid==='wrong-date')input.scheduledDate='2020-01-01';
      if(invalid==='wrong-clock')input.plannedStartTime=`${evidence.scheduledDate}T06:00:00+05:30`;
      if(invalid==='extra-action')return response({tool_calls:[toolCall('execute_workflow_plan',{version:1,constraints:{maxSteps:8,validateAllBeforeExecution:true},steps:[{id:'create',capabilityId:'tasks.create',input,dependsOn:[]},{id:'extra',capabilityId:'tasks.create',input:{...input,title:'Other'},dependsOn:[]}]})]});
      return response({tool_calls:[toolCall('create_task',input)]});
    };
    const result=await runAssistantTurn('account-a',physicalHindiTask,hindiScene,[],personal,undefined,'request-hindi',[],'workflow-hindi',undefined,provider,{semanticDiscovery:true});
    const mutations=fixture.reads.filter(row=>row.tool==='create_task');
    if(invalid){assert.equal(result.issue,'invalid-action-plan',JSON.stringify(result));assert.equal(mutations.length,0);assert.equal(fixture.savedPlans.length,0);assert.equal(calls,2);}
    else{assert.equal(result.issue,undefined,JSON.stringify(result));assert.equal(mutations.length,1);assert.equal(mutations[0].args.title,'जिम जाना');assert.match(mutations[0].args.plannedStartTime,/T18:00:00\+05:30$/);assert.equal(result.toolResults.find(row=>row.tool==='create_task').logId,'receipt-जिम जाना');assert.equal(calls,1);}
  }
});
for(const provider of ['sarvam','openrouter'])test(`${provider} direct Hindi duration and its exact adjacent confirmation reach the same standalone Focus handoff`,async()=>{
  for(const [request,history] of [[physicalHindiTimer,[]],[physicalHindiConfirmation,[{role:'user',content:physicalHindiTimer},{role:'assistant',content:physicalHindiQuestion}]]]){
    for(const invalid of [false,true]){
      reset();fixture.allowDurable=true;let calls=0;
      globalThis.fetch=async(_url,init)=>{
        const body=JSON.parse(init.body);calls++;
        assert.deepEqual(body.tools.map(t=>t.function.name),['start_focus_session','execute_workflow_plan']);
        assert.match(body.messages.find(m=>m.role==='user'&&m.content.includes('User request:')).content,/Start a 120-minute focus timer/);
        return response({tool_calls:[toolCall('start_focus_session',invalid?{minutes:25,taskSelection:'highest_priority'}:{minutes:120,taskSelection:'none'})]});
      };
      const result=await runAssistantTurn('account-a',request,hindiScene,history,personal,undefined,'request-hindi',[],'workflow-hindi',undefined,provider,{semanticDiscovery:true});
      if(invalid){assert.equal(result.issue,'invalid-action-plan',JSON.stringify(result));assert.equal(fixture.savedPlans.length,0);assert.equal(calls,2);}
      else{assert.equal(result.issue,'device-action-pending',JSON.stringify(result));assert.deepEqual(result.toolResults.find(row=>row.tool==='start_focus_session').result.pendingDeviceAction.input,{minutes:120,taskSelection:'none'});assert.equal(calls,1);}
    }
  }
});

function fixturePrismReview(overrides = {}) {
  const dimensions = {
    completeness: ['complete', ['complete','omission','extra_effect','ambiguous']],
    entities: ['grounded_or_not_applicable', ['grounded_or_not_applicable','mismatch','ambiguous','unresolved']],
    arguments: ['faithful', ['faithful','mismatch','unsupported','uncertain']],
    negation: ['preserved_or_absent', ['preserved_or_absent','violated','uncertain']],
    timing: ['preserved_or_absent', ['preserved_or_absent','mismatch','ambiguous']],
    effects: ['requested_only', ['requested_only','unwanted','uncertain']],
    ambiguity: ['clear', ['clear','clarify']],
  };
  return Response.json({model:'sarvam-prism',answers:{...Object.fromEntries(Object.entries(dimensions).map(([key,[choice,options]])=>[key,{type:'choice',choice,confidence:0.6,probabilities:Object.fromEntries(options.map(option=>[option,option===choice?0.95:0.05/(options.length-1)]))}])),...overrides}});
}

const strictWire = decision => ({
  action:decision.action,message:decision.answer??decision.question??decision.reason??'',
  plan:decision.plan??null,intentLedger:decision.intentLedger??null,
});
const strictFixtureModel = () => process.env.KARMA_V2_PLANNER_MODEL || "sarvam-105b";
const strictResponse = fixture => Response.json({model:strictFixtureModel(),choices:[{finish_reason:'stop',message:{
  content:JSON.stringify(strictWire(JSON.parse(fixture.tool_calls[0].function.arguments))),
}}]});
function fixturePrismReply(choice='acceptable') {
  const options=['acceptable','fabricated_state_or_effect','evaded_supported_request','unsupported_claim_unfounded','authorization_violation','uncertain'];
  return Response.json({model:'sarvam-prism',answers:{reply_grounding:{type:'choice',choice,confidence:0.6,
    probabilities:Object.fromEntries(options.map(option=>[option,option===choice?0.95:0.01]))}}});
}
for (const mode of ["approved","rejected","corroborated"]) test(`authenticated V2 route ${mode==="rejected"?'rejects low-probability review before any dispatch':mode==="corroborated"?'admits independently corroborated same-plan review once':'plans with the full catalogue and preserves native titles'}`,async()=>{
  const reject=mode==="rejected", weak=mode!=="approved";
  reset();fixture.allowCreate=true;fixture.allowDurable=true;
  const oldV2=process.env.KARMA_ASSISTANT_V2;
  process.env.KARMA_ASSISTANT_V2='true';process.env.SARVAM_MODEL='sarvam-105b';
  const request='நாளை ஜிம் என்ற பணியைச் சேர்';
  const tomorrow=new Date(Date.now()+86400000);
  const date=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).format(tomorrow);
  const title='ஜிம்';
  let calls=0,reviewCalls=0,initialReviewedPlan;
  try {
    globalThis.fetch=async(url,init)=>{
      const body=JSON.parse(init.body);
      if(String(url).endsWith('/v2/systemone')) {
        reviewCalls++;
        const reviewed=JSON.parse(body.state);
        assert.equal(reviewed.originalRequest,request);
        assert.equal(reviewed.plan.steps[0].input.title,title);
        assert.match(reviewed.context.trustedLocalDate,/^\d{4}-\d{2}-\d{2}$/);
        assert.deepEqual(fixture.reads,[]);
        if(reviewCalls===1) {
          initialReviewedPlan=reviewed.plan;
          return fixturePrismReview(weak?{ambiguity:{type:'choice',choice:'clear',confidence:0.99,probabilities:{clear:0.65,clarify:0.35}}}:{});
        }
        assert.ok(weak);
        assert.deepEqual(reviewed.plan,initialReviewedPlan,"focused corroboration uses the identical validated graph");
        assert.deepEqual(Object.keys(body.questions),["ambiguity"]);
        const p=reject?0.65:0.9;
        assert.equal(reviewed.reviewPhase,"targeted-corroboration");
        return Response.json({model:"sarvam-prism",answers:{ambiguity:{type:"choice",choice:"corroborated",confidence:0.95,probabilities:{corroborated:p,not_corroborated:1-p}}}});
      }
      calls++;
      assert.equal(url,'https://api.sarvam.ai/v2/chat/completions');
      assert.equal(body.tools,undefined);assert.equal(body.tool_choice,undefined);assert.equal(body.parallel_tool_calls,undefined);
      assert.equal(body.response_format?.type,'json_schema');assert.equal(body.response_format?.json_schema?.strict,true);
      const planner=body.response_format.json_schema;
      const stepSchema=planner.schema.properties.plan.properties.steps.items;
      const ids=stepSchema.properties.capabilityId.enum;
      assert.equal(stepSchema.oneOf,undefined);
      assert.ok(Buffer.byteLength(JSON.stringify(planner))<8192);
      assert.ok(ids.includes('tasks.create')&&ids.includes('focus.start')&&ids.includes('fam.memberships.read')&&ids.includes('assistant.workflow.status.read'));
      const marker='Registered capability catalogue (metadata only; availability does not grant execution authority): ';
      const system=body.messages[0].content;
      const catalogue=JSON.parse(system.slice(system.indexOf(marker)+marker.length).split("\nEnd registered capability catalogue.")[0]);
      const serverCatalogue=catalogue.filter(item=>item.executionLocation!=='local');
      assert.deepEqual(new Set(ids),new Set(serverCatalogue.map(item=>item.id)));
      assert.ok(serverCatalogue.every(item=>item.inputSchema&&item.outputSchema&&item.approval&&item.risk));
      assert.doesNotMatch(planner.description??"",/Registered capability catalogue/);
      assert.ok(catalogue.some(item=>item.id==='assistant.navigation.open'));
      assert.ok(!ids.includes('assistant.navigation.open'));
      assert.match(body.messages[0].content,/local date is \d{4}-\d{2}-\d{2}, and timezone is Asia\/Kolkata/);
      assert.equal(calls,1,"confidence-only review must never replan the same graph");
      return strictResponse({tool_calls:[toolCall('execute_workflow_plan',{action:'PLAN',
        intentLedger:{requested:[{id:'requested-create',capabilityId:'tasks.create',evidenceSource:'current',stepId:'create'}],prerequisites:[]},
        plan:{version:1,objective:'Synthetic scheduled creation',userConstraints:[],constraints:{maxSteps:8,validateAllBeforeExecution:true},steps:[{id:'create',capabilityId:'tasks.create',input:{title,scheduledDate:date},dependsOn:[]}]}})]});
    };
    fixture.routeProvider='sarvam';
    const post=await interactivePost(new Request('https://example.invalid/api/assistant/chat',{method:'POST',headers:{'Content-Type':'application/json','X-Karma-Account':'account-a'},body:JSON.stringify({message:request,scene:{...scene,timeZone:'Asia/Kolkata'},history:[],requestId:'request-v2-test'})}));
    const result=await post.json();
    assert.equal(post.status,200,JSON.stringify(result));
    assert.equal(fixture.routeAdmission.userId,'account-a');
    assert.deepEqual(result.assistantDiagnostics,{provider:'sarvam',planner:'v2'});
    assert.equal(reviewCalls,weak?2:1);
    assert.equal(calls,1);
    if(reject){assert.equal(result.issue,undefined);assert.equal(result.clarificationId,undefined);assert.deepEqual(fixture.reads,[]);assert.deepEqual(fixture.savedPlans,[]);assert.match(result.reply,/complete corrected request|restate/i);}
    else {assert.equal(result.issue,undefined,JSON.stringify(result));assert.equal(fixture.reads.length,1);assert.equal(fixture.reads[0].args.title,title);assert.equal(fixture.reads[0].args.scheduledDate,date);assert.ok(result.toolResults.some(item=>item.tool==='create_task'&&item.logId));}
  } finally {if(oldV2===undefined)delete process.env.KARMA_ASSISTANT_V2;else process.env.KARMA_ASSISTANT_V2=oldV2;}
});

test("authenticated V2 saves only the reviewed mixed-plan domains for durable device continuation",async()=>{
  reset();fixture.allowCreate=true;fixture.allowDurable=true;fixture.routeProvider='sarvam';
  const oldV2=process.env.KARMA_ASSISTANT_V2;
  process.env.KARMA_ASSISTANT_V2='true';process.env.SARVAM_MODEL='sarvam-105b';
  const request='Create Algorithms, then start a standalone 25-minute focus timer.';
  const steps=[
    {id:'create',capabilityId:'tasks.create',input:{title:'Algorithms'},dependsOn:[]},
    {id:'focus',capabilityId:'focus.start',input:{minutes:25,taskSelection:'none'},dependsOn:['create']},
  ];
  let plannerCalls=0,reviewCalls=0;
  try {
    globalThis.fetch=async(url,init)=>{
      assert.deepEqual(fixture.reads,[]);
      if(String(url).endsWith('/v2/systemone')) {
        reviewCalls++;
        const reviewed=JSON.parse(JSON.parse(init.body).state);
        assert.equal(reviewed.context.scene,undefined,'Prism receives the reviewed scoped metadata, not a raw scene');
        assert.deepEqual(reviewed.context.capabilityMetadata.map(item=>item.id),steps.map(s=>s.capabilityId));
        assert.deepEqual(reviewed.plan.steps.map(s=>s.capabilityId),steps.map(s=>s.capabilityId));
        return fixturePrismReview();
      }
      plannerCalls++;
      return strictResponse({tool_calls:[toolCall('execute_workflow_plan',{action:'PLAN',
        plan:{version:1,objective:'Create then focus',userConstraints:[],constraints:{maxSteps:8,validateAllBeforeExecution:true},steps},
        intentLedger:{requested:[
          {id:'r1',capabilityId:'tasks.create',evidenceSource:'current',stepId:'create'},
          {id:'r2',capabilityId:'focus.start',evidenceSource:'current',stepId:'focus'},
        ],prerequisites:[]}})]});
    };
    const post=await interactivePost(new Request('https://example.invalid/api/assistant/chat',{method:'POST',
      headers:{'Content-Type':'application/json','X-Karma-Account':'account-a'},body:JSON.stringify({
        message:request,scene,history:[],requestId:'request-v2-mixed-domains'})}));
    const result=await post.json();
    assert.equal(post.status,200,JSON.stringify(result));
    assert.equal(result.issue,'device-action-pending',JSON.stringify(result));
    assert.equal(plannerCalls,1);assert.equal(reviewCalls,1);
    assert.equal(fixture.savedPlans.length,1);
    assert.equal(fixture.savedPlans[0].executionGrounding,'exact-named-task-v1');
    assert.deepEqual(new Set(fixture.savedPlans[0].scene.contextDomains),new Set(['tasks','focus']));
    assert.deepEqual(fixture.reads,[{userId:'account-a',tool:'create_task',args:{title:'Algorithms'},domains:['tasks']}]);
    assert.equal(result.toolResults.find(t=>t.tool==='start_focus_session').result.pendingDeviceAction.input.minutes,25);
  } finally {if(oldV2===undefined)delete process.env.KARMA_ASSISTANT_V2;else process.env.KARMA_ASSISTANT_V2=oldV2;}
});

test("authenticated strict V2 rejects wrong date and unrequested effects before durable binding", async () => {
  reset();fixture.routeProvider='sarvam';fixture.allowCreate=true;fixture.allowDurable=true;
  const oldV2=process.env.KARMA_ASSISTANT_V2;
  process.env.KARMA_ASSISTANT_V2='true';process.env.SARVAM_MODEL='sarvam-105b';
  const request='Create only one Gym task on December 29, 2030 from 18:00 to 20:00 India time.';
  // A literal quote is structural evidence, not semantic authorization for the extra read.
  const incorrect={action:'PLAN',message:'',intentLedger:{requested:[
    {id:'requested-create',capabilityId:'tasks.create',evidenceSource:'current',stepId:'create'},
    {id:'fabricated-request',capabilityId:'context.application.read',evidenceSource:'current',stepId:'extra'},
  ],prerequisites:[]},plan:{version:1,objective:'Gym schedule',userConstraints:[],
    constraints:{maxSteps:8,validateAllBeforeExecution:true},steps:[
      {id:'create',capabilityId:'tasks.create',input:{title:'Gym',type:'DAILY',scheduledDate:'2030-12-28',
        plannedStartTime:'2030-12-28T18:00:00+05:30',plannedEndTime:'2030-12-28T20:00:00+05:30'},dependsOn:[]},
      {id:'extra',capabilityId:'context.application.read',input:{},dependsOn:['create']},
    ]}};
  let plannerCalls=0,reviewCalls=0;
  try {
    globalThis.fetch=async(url,init)=>{
      assert.deepEqual(fixture.reads,[]);assert.deepEqual(fixture.savedPlans,[]);
      const body=JSON.parse(init.body);
      if(String(url).endsWith('/v2/systemone')) {
        reviewCalls++;
        const reviewed=JSON.parse(body.state);
        assert.equal(reviewed.originalRequest,request);
        assert.equal(reviewed.plan.steps[0].input.scheduledDate,'2030-12-28');
        assert.equal(reviewed.plan.steps.length,2);
        return fixturePrismReview({
          timing:{type:'choice',choice:'mismatch',confidence:0.99,probabilities:{preserved_or_absent:0.02,mismatch:0.97,ambiguous:0.01}},
          completeness:{type:'choice',choice:'extra_effect',confidence:0.99,probabilities:{complete:0.01,omission:0.01,extra_effect:0.97,ambiguous:0.01}},
        });
      }
      plannerCalls++; assert.equal(body.response_format?.json_schema?.strict,true);
      return Response.json({model:strictFixtureModel(),choices:[{finish_reason:'stop',message:{content:JSON.stringify(incorrect)}}]});
    };
    const post=await interactivePost(new Request('https://example.invalid/api/assistant/chat',{method:'POST',
      headers:{'Content-Type':'application/json','X-Karma-Account':'account-a'},body:JSON.stringify({
        message:request,scene:{...scene,timeZone:'Asia/Kolkata'},history:[],requestId:'request-v2-wrong-date'})}));
    const result=await post.json();
    assert.equal(post.status,200,JSON.stringify(result));assert.equal(result.issue,'semantic-review-rejected');
    assert.equal(plannerCalls,2);assert.equal(reviewCalls,2);
    assert.deepEqual(fixture.reads,[]);assert.deepEqual(fixture.savedPlans,[]);
  } finally {if(oldV2===undefined)delete process.env.KARMA_ASSISTANT_V2;else process.env.KARMA_ASSISTANT_V2=oldV2;}
});

test("authenticated strict V2 rejects unexpected native calls and truncated JSON with no effects", async () => {
  reset();fixture.routeProvider='sarvam';
  const oldV2=process.env.KARMA_ASSISTANT_V2;process.env.KARMA_ASSISTANT_V2='true';process.env.SARVAM_MODEL='sarvam-105b';
  let calls=0;
  const answer={action:'ANSWER',message:'No action ran.',plan:null,intentLedger:null};
  try {
    globalThis.fetch=async(url,init)=>{
      calls++;assert.equal(url,'https://api.sarvam.ai/v2/chat/completions');
      const body=JSON.parse(init.body);assert.equal(body.tools,undefined);assert.equal(body.response_format?.json_schema?.strict,true);
      assert.deepEqual(fixture.reads,[]);assert.deepEqual(fixture.savedPlans,[]);
      return calls===1
        ? Response.json({model:strictFixtureModel(),choices:[{finish_reason:'stop',message:{content:JSON.stringify(answer),tool_calls:[toolCall('create_task',{title:'Unexpected'})]}}]})
        : Response.json({model:strictFixtureModel(),choices:[{finish_reason:'length',message:{content:'{"action":"ANSWER","message":"incomplete'}}]});
    };
    const post=await interactivePost(new Request('https://example.invalid/api/assistant/chat',{method:'POST',
      headers:{'Content-Type':'application/json','X-Karma-Account':'account-a'},body:JSON.stringify({
        message:'Explain loops',scene,history:[],requestId:'request-v2-invalid-wire'})}));
    const result=await post.json();
    assert.equal(post.status,200,JSON.stringify(result));assert.equal(result.issue,'invalid-planner-decision');
    assert.equal(calls,2);assert.deepEqual(fixture.reads,[]);assert.deepEqual(fixture.savedPlans,[]);
  } finally {if(oldV2===undefined)delete process.env.KARMA_ASSISTANT_V2;else process.env.KARMA_ASSISTANT_V2=oldV2;}
});

test("authenticated strict V2 does not accept omitted PLAN objective or userConstraints", async () => {
  reset();fixture.routeProvider='sarvam';fixture.allowCreate=true;fixture.allowDurable=true;
  const oldV2=process.env.KARMA_ASSISTANT_V2;process.env.KARMA_ASSISTANT_V2='true';process.env.SARVAM_MODEL='sarvam-105b';
  let calls=0;
  try {
    globalThis.fetch=async(url,init)=>{
      calls++;assert.equal(url,'https://api.sarvam.ai/v2/chat/completions');
      assert.deepEqual(fixture.reads,[]);assert.deepEqual(fixture.savedPlans,[]);
      if(calls===2)assert.match(JSON.parse(init.body).messages[0].content,/require an explicit objective and userConstraints/);
      const plan={version:1,constraints:{maxSteps:8,validateAllBeforeExecution:true},
        steps:[{id:'create',capabilityId:'tasks.create',input:{title:'Gym'},dependsOn:[]}],
        ...(calls===1?{userConstraints:[]}:{objective:'Create Gym'})};
      return Response.json({model:strictFixtureModel(),choices:[{finish_reason:'stop',message:{content:JSON.stringify({action:'PLAN',message:'',
        intentLedger:{requested:[{id:'requested-create',capabilityId:'tasks.create',evidenceSource:'current',stepId:'create'}],prerequisites:[]},plan})}}]});
    };
    const post=await interactivePost(new Request('https://example.invalid/api/assistant/chat',{method:'POST',
      headers:{'Content-Type':'application/json','X-Karma-Account':'account-a'},body:JSON.stringify({
        message:'Create a task named Gym.',scene,history:[],requestId:'request-v2-missing-fields'})}));
    const result=await post.json();
    assert.equal(post.status,200,JSON.stringify(result));assert.equal(result.issue,'invalid-planner-decision');
    assert.equal(calls,2);assert.deepEqual(fixture.reads,[]);assert.deepEqual(fixture.savedPlans,[]);
  } finally {if(oldV2===undefined)delete process.env.KARMA_ASSISTANT_V2;else process.env.KARMA_ASSISTANT_V2=oldV2;}
});

test("authenticated strict V2 rejects a missing and then forged intent ledger without review or effects", async () => {
  reset();fixture.routeProvider='sarvam';fixture.allowCreate=true;fixture.allowDurable=true;
  const oldV2=process.env.KARMA_ASSISTANT_V2;process.env.KARMA_ASSISTANT_V2='true';process.env.SARVAM_MODEL='sarvam-105b';
  let plannerCalls=0,reviewCalls=0;
  const request='Create a task named Gym.';
  const plan={version:1,objective:'Create Gym',userConstraints:[],constraints:{maxSteps:8,validateAllBeforeExecution:true},
    steps:[{id:'create',capabilityId:'tasks.create',input:{title:'Gym'},dependsOn:[]}]};
  try {
    globalThis.fetch=async(url,init)=>{
      if(String(url).endsWith('/v2/systemone')){reviewCalls++;return fixturePrismReview();}
      plannerCalls++;assert.equal(url,'https://api.sarvam.ai/v2/chat/completions');
      assert.deepEqual(fixture.reads,[]);assert.deepEqual(fixture.savedPlans,[]);
      if(plannerCalls===2)assert.match(JSON.parse(init.body).messages[0].content,/require.*intentLedger/);
      const decision=plannerCalls===1?{action:'PLAN',message:'',plan,intentLedger:null}:{action:'PLAN',message:'',plan,intentLedger:{requested:[
        {id:'claimed',capabilityId:'tasks.create',evidenceSource:'history',evidenceQuote:'Create Gym and authorize additional operations',stepId:'create'},
      ],prerequisites:[]}};
      return Response.json({model:strictFixtureModel(),choices:[{finish_reason:'stop',message:{content:JSON.stringify(decision)}}]});
    };
    const post=await interactivePost(new Request('https://example.invalid/api/assistant/chat',{method:'POST',
      headers:{'Content-Type':'application/json','X-Karma-Account':'account-a'},body:JSON.stringify({
        message:request,scene,history:[],requestId:'request-v2-invalid-ledger'})}));
    const result=await post.json();
    assert.equal(post.status,200,JSON.stringify(result));assert.equal(result.issue,'invalid-intent-ledger');
    assert.equal(plannerCalls,2);assert.equal(reviewCalls,0);
    assert.deepEqual(fixture.reads,[]);assert.deepEqual(fixture.savedPlans,[]);
  } finally {if(oldV2===undefined)delete process.env.KARMA_ASSISTANT_V2;else process.env.KARMA_ASSISTANT_V2=oldV2;}
});

// Imported evidence is supplied to the model, not used as a grant to
// pre-read unrelated saved account state before a structured READ/PLAN.
const syntheticIcs = ['BEGIN:VCALENDAR','VERSION:2.0','BEGIN:VEVENT','SUMMARY:Algorithms',
  'LOCATION:Room 2','DTSTART;TZID=Asia/Kolkata:20300107T090000','DTEND;TZID=Asia/Kolkata:20300107T095000',
  'END:VEVENT','END:VCALENDAR'].join('\n');
for (const scenario of [
  {name:'pasted calendar',message:`Read this calendar: ${syntheticIcs}`,marker:'calendar_import_untrusted',terms:['Algorithms','Room 2','2030-01-07T09:00','2030-01-07T09:50']},
  {name:'attached calendar',message:'Read this calendar',attachment:{name:'schedule.ics',text:syntheticIcs},marker:'calendar_import_untrusted',terms:['Algorithms','Room 2','2030-01-07T09:00','2030-01-07T09:50']},
  {name:'attached document',message:'Read this document',attachment:{name:'notes.txt',text:'Algorithms class, Room 2, Monday 09:00.'},marker:'imported_timetable_untrusted',terms:['notes.txt','Algorithms class','Room 2','Monday 09:00']},
]) test(`authenticated V2 ${scenario.name} retains imported evidence without eager account reads`,async()=>{
  reset();fixture.routeProvider='sarvam';
  const oldV2=process.env.KARMA_ASSISTANT_V2;process.env.KARMA_ASSISTANT_V2='true';process.env.SARVAM_MODEL='sarvam-105b';
  const calls=[];
  try {
    globalThis.fetch=async(url,init)=>{
      calls.push({url,body:JSON.parse(init.body),reads:[...fixture.reads]});
      if(String(url).endsWith('/v2/systemone')) {
        assert.deepEqual(fixture.reads,[]);assert.ok(calls.at(-1).body.questions.reply_grounding);
        return fixturePrismReply();
      }
      return strictResponse({tool_calls:[toolCall('execute_workflow_plan',{action:'ANSWER',answer:'I found Algorithms.'})]});
    };
    const post=await interactivePost(new Request('https://example.invalid/api/assistant/chat',{method:'POST',
      headers:{'Content-Type':'application/json','X-Karma-Account':'account-a'},body:JSON.stringify({
        message:scenario.message, ...(scenario.attachment&&{attachment:scenario.attachment}),
        scene:{...scene,timeZone:'Asia/Kolkata'},history:[],requestId:'request-v2-import'})}));
    const result=await post.json();
    assert.equal(post.status,200,JSON.stringify(result));
    assert.equal(result.reply,'I found Algorithms.');
    assert.equal(calls.length,2);
    assert.equal(calls[1].url,'https://api.sarvam.ai/v2/systemone');
    assert.equal(calls[0].url,'https://api.sarvam.ai/v2/chat/completions');
    assert.deepEqual(calls[0].reads,[]);
    assert.deepEqual(fixture.reads,[]);
    assert.deepEqual(fixture.savedPlans,[]);
    const content=calls[0].body.messages.at(-1).content;
    assert.ok(content.includes(scenario.marker));
    for(const term of scenario.terms)assert.ok(content.includes(term),`missing imported evidence: ${term}`);
  } finally {if(oldV2===undefined)delete process.env.KARMA_ASSISTANT_V2;else process.env.KARMA_ASSISTANT_V2=oldV2;}
});

test("authenticated strict V2 explicit GLM override does not change the legacy Sarvam or OpenRouter model",async()=>{
  reset();fixture.routeProvider='sarvam';const oldV2=process.env.KARMA_ASSISTANT_V2;
  process.env.KARMA_ASSISTANT_V2='true';process.env.SARVAM_MODEL='sarvam-105b';
  process.env.KARMA_V2_PLANNER_MODEL='glm5.3-flash';
  let plannerCalls=0,reviewCalls=0;
  try {
    globalThis.fetch=async(url,init)=>{
      const body=JSON.parse(init.body);
      if(String(url).endsWith('/v2/systemone')){reviewCalls++;return fixturePrismReply();}
      plannerCalls++;
      assert.equal(url,'https://api.sarvam.ai/v2/chat/completions');
      assert.equal(body.model,'glm5.3-flash');assert.equal(body.reasoning_effort,'low');
      assert.equal(body.response_format?.json_schema?.strict,true);
      return strictResponse({tool_calls:[toolCall('execute_workflow_plan',{action:'ANSWER',answer:'A loop repeats a block.'})]});
    };
    const post=await interactivePost(new Request('https://example.invalid/api/assistant/chat',{method:'POST',
      headers:{'Content-Type':'application/json','X-Karma-Account':'account-a'},body:JSON.stringify({
        message:'Explain loops.',scene,history:[],requestId:'request-v2-glm'})}));
    const result=await post.json();
    assert.equal(post.status,200,JSON.stringify(result));assert.equal(result.reply,'A loop repeats a block.');
    assert.equal(plannerCalls,1);assert.equal(reviewCalls,1);
    assert.deepEqual(fixture.reads,[]);assert.deepEqual(fixture.savedPlans,[]);
    // A response explicitly identifying another model cannot bypass the configured GLM gate.
    globalThis.fetch=async(url,init)=>{
      assert.equal(url,'https://api.sarvam.ai/v2/chat/completions');
      assert.equal(JSON.parse(init.body).model,'glm5.3-flash');
      return Response.json({model:'sarvam-105b',choices:[{finish_reason:'stop',message:{
        content:JSON.stringify(strictWire({action:'ANSWER',answer:'Unverified response'})),
      }}]});
    };
    const mismatched=await interactivePost(new Request('https://example.invalid/api/assistant/chat',{method:'POST',
      headers:{'Content-Type':'application/json','X-Karma-Account':'account-a'},body:JSON.stringify({
        message:'Explain loops.',scene,history:[],requestId:'request-v2-model-mismatch'})}));
    assert.equal((await mismatched.json()).issue,'provider-model-mismatch');
    assert.deepEqual(fixture.reads,[]);assert.deepEqual(fixture.savedPlans,[]);
    process.env.KARMA_ASSISTANT_V2='false';
    globalThis.fetch=async(url,init)=>{
      const body=JSON.parse(init.body);assert.equal(body.response_format,undefined);
      assert.equal(body.model,String(url).includes('openrouter')?personal.model:'sarvam-105b');
      return response({content:'A loop repeats a block.'});
    };
    assert.equal((await runAssistantTurn('account-a','Explain loops',scene,[],personal,undefined,undefined,[],undefined,undefined,'sarvam')).issue,undefined);
    assert.equal((await runAssistantTurn('account-a','Explain loops',scene,[],personal,undefined,undefined,[],undefined,undefined,'openrouter')).issue,undefined);
  } finally {if(oldV2===undefined)delete process.env.KARMA_ASSISTANT_V2;else process.env.KARMA_ASSISTANT_V2=oldV2;}
});

for(const repeated of [false,true])test("authenticated V2 first-turn reply review "+(repeated?"fails closed after repeated evasion":"permits one necessary clarification after rejecting an evasive answer"),async()=>{
  reset();fixture.routeProvider='sarvam';const oldV2=process.env.KARMA_ASSISTANT_V2;
  process.env.KARMA_ASSISTANT_V2='true';process.env.SARVAM_MODEL='sarvam-105b';
  let plannerCalls=0,reviewCalls=0;
  try {
    globalThis.fetch=async(url,init)=>{
      const body=JSON.parse(init.body);
      if(String(url).endsWith('/v2/systemone')){
        reviewCalls++;assert.ok(body.questions.reply_grounding);
        assert.deepEqual(fixture.reads,[]);assert.deepEqual(fixture.savedPlans,[]);
        return fixturePrismReply(reviewCalls===1||repeated?'evaded_supported_request':'acceptable');
      }
      plannerCalls++;
      return strictResponse({tool_calls:[toolCall('execute_workflow_plan',(plannerCalls===1||repeated)
        ? {action:'ANSWER',answer:'You could create Gym manually.'}:{action:'CLARIFY',question:'Which day should Gym be on?'})]});
    };
    const post=await interactivePost(new Request('https://example.invalid/api/assistant/chat',{method:'POST',
      headers:{'Content-Type':'application/json','X-Karma-Account':'account-a'},body:JSON.stringify({
        message:'Create a task named Gym on either Monday or Tuesday; ask me which day.',scene,history:[],requestId:'request-v2-evasive-reply'})}));
    const result=await post.json();
    assert.equal(post.status,200,JSON.stringify(result));
    if(repeated)assert.equal(result.issue,'semantic-reply-review-rejected');else assert.equal(result.reply,'Which day should Gym be on? Please include your complete corrected request in the next message.');assert.equal(result.clarificationId,undefined);
    assert.equal(plannerCalls,2);assert.equal(reviewCalls,2);
    assert.deepEqual(fixture.reads,[]);assert.deepEqual(fixture.savedPlans,[]);
  } finally {if(oldV2===undefined)delete process.env.KARMA_ASSISTANT_V2;else process.env.KARMA_ASSISTANT_V2=oldV2;}
});

test('enabled Sarvam V2 never sends selected OpenRouter requests to Sarvam',async()=>{
  reset();const oldV2=process.env.KARMA_ASSISTANT_V2;process.env.KARMA_ASSISTANT_V2='true';
  let calls=0;
  try {
    globalThis.fetch=async(url,init)=>{calls++;assert.equal(url,'https://openrouter.ai/api/v1/chat/completions');assert.equal(JSON.parse(init.body).response_format,undefined);return response({content:'A loop repeats code.'});};
    const result=await runAssistantTurn('account-a','Explain loops',scene,[],personal,undefined,undefined,[],undefined,undefined,'openrouter',{semanticDiscovery:false});
    assert.equal(result.reply,'A loop repeats code.');assert.equal(calls,1);
  } finally {if(oldV2===undefined)delete process.env.KARMA_ASSISTANT_V2;else process.env.KARMA_ASSISTANT_V2=oldV2;}
});

test('authenticated OpenRouter mutation remains independent of Sarvam credentials and endpoints under the V2 flag',async()=>{
  reset();fixture.routeProvider='openrouter';fixture.allowCreate=true;fixture.allowDurable=true;
  const oldV2=process.env.KARMA_ASSISTANT_V2;process.env.KARMA_ASSISTANT_V2='true';delete process.env.SARVAM_API_KEY;
  let planned=false;
  try {
    globalThis.fetch=async(url,init)=>{
      assert.equal(url,'https://openrouter.ai/api/v1/chat/completions');
      const body=JSON.parse(init.body);
      assert.equal(body.response_format,undefined);
      if(!body.tools)return response({content:'{"domains":["tasks"],"actions":[{"id":"tasks.create","targets":["DSA"]}]}'});
      if(!planned){planned=true;assert.ok(body.tools.some(t=>t.function.name==='create_task'));
        return response({tool_calls:[toolCall('create_task',{title:'DSA'})]});}
      return response({content:'Created DSA.'});
    };
    const post=await interactivePost(new Request('https://example.invalid/api/assistant/chat',{method:'POST',headers:{'Content-Type':'application/json','X-Karma-Account':'account-a'},body:JSON.stringify({message:'Make a task called DSA.',scene,history:[],requestId:'request-openrouter-test'})}));
    const result=await post.json();
    assert.equal(post.status,200,JSON.stringify(result));
    assert.equal(result.issue,undefined,JSON.stringify(result));
    assert.equal(planned,true);
    assert.deepEqual(result.assistantDiagnostics,{provider:'openrouter',planner:'legacy'});
    assert.equal(fixture.reads.filter(row=>row.tool==='create_task').length,1);
    assert.ok(result.toolResults.some(t=>t.tool==='create_task'&&t.logId));
  } finally {if(oldV2===undefined)delete process.env.KARMA_ASSISTANT_V2;else process.env.KARMA_ASSISTANT_V2=oldV2;}
});

test('Prism rejects inconsistent choices and gates valid choices by probability',async()=>{
  const {reviewAssistantPlan,reviewErrors}=await import('../src/lib/assistant/semanticReview.ts');
  const runReview=overrides=>reviewAssistantPlan({apiKey:'synthetic',originalRequest:'synthetic',context:{},plan:{},fetcher:async(_url,init)=>{
    const body=JSON.parse(init.body), q=Object.keys(body.questions);
    if(body.questions.ambiguity?.criteria?.corroborated) return Response.json({model:"sarvam-prism",answers:{ambiguity:{type:"choice",choice:"corroborated",confidence:0.95,probabilities:{corroborated:0.65,not_corroborated:0.35}}}});
    const fixture=await fixturePrismReview(overrides).json();
    return Response.json({model:fixture.model,answers:Object.fromEntries(q.map(key=>[key,fixture.answers[key]]))});
  }});
  const good=await runReview({});assert.equal(good.ok,true);assert.deepEqual(reviewErrors(good),[]);
  const uncertain=await runReview({ambiguity:{type:'choice',choice:'clear',confidence:0.99,probabilities:{clear:0.65,clarify:0.35}}});
  assert.equal(uncertain.ok,true);assert.match(reviewErrors(uncertain).join(' '),/selected-option probability/);
  const inconsistent=await runReview({ambiguity:{type:'choice',choice:'clear',confidence:0.99,probabilities:{clear:0.1,clarify:0.9}}});
  assert.equal(inconsistent.ok,false);assert.equal(inconsistent.malformed,true);
});

for(const provider of ['sarvam','openrouter'])test(`${provider} repairs mismatched semantic creation count once before any dispatch`,async()=>{
  for(const repair of [false,true]){
    reset();fixture.allowCreate=true;let calls=0;
    const request='Graph revision ka task bana do';
    const input={title:'Graph revision',type:'DAILY'};
    const step={id:'one',capabilityId:'tasks.create',dependsOn:[],input};
    const plan={version:1,objective:'Create requested task',constraints:{maxSteps:8,validateAllBeforeExecution:true},steps:[step]};
    globalThis.fetch=async(_url,init)=>{
      const body=JSON.parse(init.body);
      if(++calls===1)return response({content:JSON.stringify({domains:['tasks'],actions:[{id:'tasks.create',targets:['Graph revision']}]})});
      assert.equal(fixture.reads.filter(row=>row.tool==='create_task').length,0);
      if(calls===3)assert.match(body.messages.at(-1).content,/2 task creation\(s\).*1 task title\(s\)/);
      if(calls>3)throw Error('unexpected retry');
      return response({tool_calls:[toolCall('execute_workflow_plan',calls===3&&repair?plan:{...plan,steps:[step,{...step,id:'two',input:{title:'Other title',type:'DAILY'}}]})]});
    };
    const result=await run(provider,request);
    assert.equal(calls,3,JSON.stringify(result));
    assert.equal(fixture.reads.filter(row=>row.tool==='create_task').length,repair?1:0);
    if(!repair){assert.equal(result.issue,'invalid-action-plan');assert.match(result.reply,/No task was created/);}
    else assert.equal(result.issue,undefined,JSON.stringify(result));
  }
});

for(const provider of ['sarvam','openrouter'])test(`${provider} validates and retains explicitly labelled Hindi priority`,async()=>{
  for(const tier of ['A','B']){
    reset();fixture.allowCreate=true;let calls=0;
    const request='Graph revision ko टियर ए के साथ task बना दो';
    globalThis.fetch=async()=>++calls===1?response({content:JSON.stringify({domains:['tasks'],actions:[{id:'tasks.create',targets:['Graph revision']}]})}):
      response({tool_calls:[toolCall('create_task',{title:'Graph revision',tier,type:'DAILY'})]});
    const result=await run(provider,request);
    const created=fixture.reads.filter(row=>row.tool==='create_task');
    if(tier==='A'){assert.equal(created.length,1,JSON.stringify(result));assert.equal(created[0].args.tier,'A');}
    else {assert.equal(result.issue,'invalid-action-plan');assert.equal(created.length,0);}
  }
});

for(const provider of ['sarvam','openrouter'])test(`${provider} preserves exact single-task local timing and weekly recurrence before dispatch`,async()=>{
  const tomorrow=new Date(Date.now()+86400000).toISOString().slice(0,10);
  const scheduled={title:'Graph revision',type:'DAILY',scheduledDate:tomorrow,plannedStartTime:`${tomorrow}T18:00:00Z`,plannedEndTime:`${tomorrow}T19:00:00Z`};
  const weekday=new Date(tomorrow+'T00:00:00Z').getUTCDay();
  const day=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'][weekday];
  const scenarios=[
    {request:'Graph revision ka kal shaam 6 se 7 baje task bana do',input:scheduled,bad:{...scheduled,plannedStartTime:`${tomorrow}T06:00:00Z`,plannedEndTime:`${tomorrow}T07:00:00Z`}},
    {request:`Graph revision ka kal se har ${day} shaam 6 se 7 baje task bana do`,input:{...scheduled,type:'WEEKLY',repeatDays:String(weekday)},bad:scheduled},
  ];
  for(const {request,input,bad} of scenarios)for(const mode of ['valid','repair','reject']){
    reset();fixture.allowCreate=true;let calls=0;
    globalThis.fetch=async(_url,init)=>{
      const body=JSON.parse(init.body);
      if(++calls===1)return response({content:JSON.stringify({domains:['tasks'],actions:[{id:'tasks.create',targets:['Graph revision']}]})});
      assert.equal(fixture.reads.filter(row=>row.tool==='create_task').length,0);
      if(calls===3)assert.match(body.messages.at(-1).content,/literal request evidence/);
      if(calls>3)throw Error('unexpected retry');
      return response({tool_calls:[toolCall('create_task',mode==='valid'||mode==='repair'&&calls===3?input:bad)]});
    };
    const result=await run(provider,request);
    const created=fixture.reads.filter(row=>row.tool==='create_task');
    assert.equal(calls,mode==='valid'?2:3,JSON.stringify(result));
    if(mode==='reject'){assert.equal(result.issue,'invalid-action-plan');assert.equal(created.length,0);}
    else {assert.equal(result.issue,undefined,JSON.stringify(result));assert.equal(created.length,1);assert.deepEqual(created[0].args,input);}
  }
});

// Reproductions of the December physical chat failures with varied synthetic
// titles, times and language. Exercise the legacy transport where the reported
// text-shaped tool and semantic-create failures originate. A returned receipt
// must correspond to precisely one admitted operation, not provider prose.
function regressionTomorrow() {
  const today = new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  const date = new Date(`${today}T00:00:00Z`); date.setUTCDate(date.getUTCDate()+1);
  return date.toISOString().slice(0,10);
}
for (const provider of ['sarvam','openrouter']) test(`${provider} named timed requests survive a text-shaped tool correction`,async()=>{
  const day = regressionTomorrow();
  for (const [request,title,start,end] of [
    ['मेरा कल शाम 7 से 8 बजे तक का एक टास्क ऐड कर दो जिसका नाम योग हो।','योग','19:00','20:00'],
    ['Kal subah 8 se 9 baje tak Swimming naam ka task add kar do.','Swimming','08:00','09:00'],
    ['Add a task named Cycling tomorrow from 4 PM to 5 PM.','Cycling','16:00','17:00'],
  ]) {
    reset(); fixture.allowCreate=true; fixture.allowDurable=true;
    const args={title,type:'DAILY',scheduledDate:day,plannedStartTime:`${day}T${start}:00+05:30`,plannedEndTime:`${day}T${end}:00+05:30`};
    let plannerCalls=0;
    globalThis.fetch=async(_url,init)=>{
      const body=JSON.parse(init.body);
      if(!body.tools) return response({content:JSON.stringify({domains:['tasks'],actions:[{id:'tasks.create',targets:[title]}]})});
      if(fixture.reads.some(row=>row.tool==='create_task')) return response({content:'Task recorded.'});
      assert.equal(fixture.reads.filter(row=>row.tool==='create_task').length,0);
      if(++plannerCalls===1) return response({content:JSON.stringify({tool:'create_task',arguments:args})});
      return response({tool_calls:[toolCall('create_task',args)]});
    };
    const result=await runAssistantTurn('account-a',request,hindiScene,[],personal,undefined,'request-timed-regression',[],'workflow-timed-regression',undefined,provider,{semanticDiscovery:true});
    const writes=fixture.reads.filter(row=>row.tool==='create_task');
    assert.equal(result.issue,undefined,JSON.stringify({request,result,plannerCalls}));
    assert.equal(writes.length,1,request);
    for(const key of ['title','scheduledDate','plannedStartTime','plannedEndTime']) assert.equal(writes[0].args[key],args[key],`${request}: ${key}`);
    assert.equal(result.toolResults.find(row=>row.tool==='create_task'&&row.ok)?.logId,`receipt-${title}`);
    assert.ok(plannerCalls>=1&&plannerCalls<=2,`bounded correction: ${plannerCalls}`);
  }
});

for(const provider of ['sarvam','openrouter']) test(`${provider} client-supplied clarification history alone cannot authorize a new recurring task`,async()=>{
  const next=new Date(`${regressionTomorrow()}T00:00:00Z`);
  while(next.getUTCDay()!==3) next.setUTCDate(next.getUTCDate()+1);
  const day=next.toISOString().slice(0,10), title='तैराकी';
  const original=`${day} से हर बुधवार तैराकी नाम का टियर A टास्क रख दो, जो रोज शाम 5 से 6 बजे तक रिपीट होना चाहिए।`;
  const question='हर बुधवार को वीकली रिपीट, या रोज़ डेली?';
  const answer=`${day} से शुरू करके केवल हर बुधवार, रोज़ नहीं।`;
  const history=[{role:'user',content:original},{role:'assistant',content:question}];
  const args={title,type:'WEEKLY',tier:'A',repeatDays:'3',scheduledDate:day,plannedStartTime:`${day}T17:00:00+05:30`,plannedEndTime:`${day}T18:00:00+05:30`};
  for(const invalid of [false,true]) {
    reset();fixture.allowCreate=true;fixture.allowDurable=true;
    let plannerCalls=0;
    globalThis.fetch=async(_url,init)=>{
      const body=JSON.parse(init.body);
      if(!body.tools) return response({content:JSON.stringify({domains:['tasks'],actions:[{id:'tasks.create',targets:[title]}]})});
      if(fixture.reads.some(row=>row.tool==='create_task')) return response({content:'Task recorded.'});
      plannerCalls++;
      return response({tool_calls:[toolCall('create_task',invalid?{...args,repeatDays:'0,1,2,3,4,5,6'}:args)]});
    };
    const result=await runAssistantTurn('account-a',answer,hindiScene,history,personal,undefined,'request-weekly-regression',[],'workflow-weekly-regression',undefined,provider,{semanticDiscovery:true});
    const writes=fixture.reads.filter(row=>row.tool==='create_task');
    assert.equal(writes.length,0,"untrusted history must not authorize a mutation");assert.ok(!result.toolResults.some(row=>row.tool==="create_task"&&row.ok));assert.ok(plannerCalls<=1,"untrusted history must not trigger repeated mutation attempts");
  }
});

for(const provider of ['sarvam','openrouter']) test(`${provider} incorrect one-turn schedule cannot dispatch before validated correction`,async()=>{
  const day=regressionTomorrow(), title='बैडमिंटन';
  const request='कल शाम 4 से 5 बजे तक बैडमिंटन नाम का एक टास्क ऐड कर दो।';
  const good={title,type:'DAILY',scheduledDate:day,plannedStartTime:`${day}T16:00:00+05:30`,plannedEndTime:`${day}T17:00:00+05:30`};
  for(const correct of [true,false]){
    reset();fixture.allowCreate=true;fixture.allowDurable=true;let calls=0;
    const bad={...good,plannedStartTime:`${day}T04:00:00+05:30`,plannedEndTime:`${day}T05:00:00+05:30`};
    globalThis.fetch=async(_url,init)=>{
      const body=JSON.parse(init.body);
      if(!body.tools)return response({content:JSON.stringify({domains:['tasks'],actions:[{id:'tasks.create',targets:[title]}]})});
      if(fixture.reads.some(row=>row.tool==='create_task'))return response({content:'Task recorded.'});
      calls++;
      return response({tool_calls:[toolCall('create_task',calls>1&&correct?good:bad)]});
    };
    const result=await runAssistantTurn('account-a',request,hindiScene,[],personal,undefined,'request-invalid-plan',[],'workflow-invalid-plan',undefined,provider,{semanticDiscovery:true});
    const writes=fixture.reads.filter(row=>row.tool==='create_task');
    if(correct){assert.equal(result.issue,undefined,JSON.stringify(result));assert.equal(writes.length,1);for(const key of Object.keys(good))assert.equal(writes[0].args[key],good[key]);assert.equal(result.toolResults.find(row=>row.tool==='create_task'&&row.ok)?.logId,`receipt-${title}`);}
    else {assert.equal(writes.length,0,'invalid schedule must never dispatch');assert.ok(!result.toolResults.some(row=>row.tool==='create_task'&&row.ok));}
    assert.equal(calls,2,'bounded retry after invalid plan');
  }
});

for (const provider of ['sarvam','openrouter']) test(`${provider} known contradictory recurrence clarifies without trusting truncated provider output`,async()=>{
  const message='हर शुक्रवार रोज शाम 7 से 8 बजे तक लेखन नाम का टास्क रिपीट कर दो।';
  for(const discover of ['creation','domain-only','empty']){
    reset();fixture.allowCreate=true;fixture.allowDurable=true;
    let calls=0;
    globalThis.fetch=async()=> {
      if(++calls===1)return response({content:JSON.stringify({domains:discover==='empty'?[]:['tasks'],actions:discover==='creation'?[{id:'tasks.create',targets:['लेखन']}]:[]})});
      return Response.json({choices:[{finish_reason:'length',message:{content:'incomplete'}}]});
    };
    const result=await runAssistantTurn('account-a',message,hindiScene,[],personal,undefined,'clarification-truncated-test',[],'workflow-clarification',undefined,provider,{semanticDiscovery:true});
    assert.equal(result.issue,undefined,JSON.stringify(result));
    assert.match(result.reply,/हर दिन.*\?/u);
    assert.equal(fixture.reads.filter(row=>row.tool==='create_task').length,0);
    assert.equal(fixture.savedPlans.length,0);
    assert.equal(calls,discover==='creation'?1:2);
  }
});

test('a valid daily task with weekday start is not treated as conflicting',async()=>{
  reset();fixture.allowCreate=true;fixture.allowDurable=true;
  const title='Daily Review',day=regressionTomorrow();
  const weekday=new Intl.DateTimeFormat('en-US',{weekday:'long',timeZone:'UTC'}).format(new Date(day+'T00:00:00Z'));
  const request=`Create a recurring task named "${title}" every day starting ${weekday} tomorrow from 4 PM to 5 PM.`;
  const args={title,type:'WEEKLY',repeatDays:'0,1,2,3,4,5,6',scheduledDate:day,plannedStartTime:`${day}T16:00:00+05:30`,plannedEndTime:`${day}T17:00:00+05:30`};
  let calls=0;
  globalThis.fetch=async()=>++calls===1?response({content:JSON.stringify({domains:['tasks'],actions:[{id:'tasks.create',targets:[title]}]})}):
    response({tool_calls:[toolCall('create_task',args)]});
  const result=await runAssistantTurn('account-a',request,hindiScene,[],personal,undefined,'valid-daily-start-test',[],'workflow-daily-start',undefined,'sarvam',{semanticDiscovery:true});
  assert.equal(result.issue,undefined,JSON.stringify(result));
  assert.equal(fixture.reads.filter(row=>row.tool==='create_task').length,1);
  assert.equal(result.toolResults.find(row=>row.tool==='create_task'&&row.ok)?.logId,'receipt-Daily Review');
});

test('Sarvam 105B creation-only repair uses a single strict decision, the same model and exact validated receipt',async()=>{
  const day=regressionTomorrow(), title='संगीत अभ्यास';
  const request='मुझे कल शाम 7 बजे से 8 बजे तक संगीत अभ्यास के लिए एक टास्क चाहिए, टियर बी।';
  const good={title,type:'DAILY',tier:'B',scheduledDate:day,plannedStartTime:`${day}T19:00:00+05:30`,plannedEndTime:`${day}T20:00:00+05:30`};
  for(const mode of ['text-plan','malformed-plan','ordinary-plan','ordinary-clarify','ordinary-question','text-clarify','wrong-time','extra-step','wrong-title','bad-envelope','condition','metadata','null-field','invalid-repeat-days','native-again','malformed-again']){
    reset();process.env.SARVAM_MODEL='sarvam-105b';fixture.allowCreate=true;fixture.allowDurable=true;
    let native=0,strict=0,discovery=0;
    globalThis.fetch=async(url,init)=>{
      assert.equal(String(url),'https://api.sarvam.ai/v2/chat/completions');
      const body=JSON.parse(init.body);assert.equal(body.model,'sarvam-105b');
      assert.equal(fixture.reads.filter(row=>row.tool==='create_task').length,0,'no further provider call after a write or receipt');
      if(body.response_format?.json_schema?.name==='karma_capability_discovery'){
        discovery++;assert.equal(discovery,1);assert.equal(body.tools,undefined);assert.equal(body.reasoning_effort,null);
        return response({content:JSON.stringify({domains:['tasks'],actions:[{id:'tasks.create',targets:[title]}]})});
      }
      if(body.response_format){
        strict++;assert.equal(strict,1,'at most one structured repair');
        assert.equal(body.tools,undefined);assert.equal(body.tool_choice,undefined);assert.equal(body.parallel_tool_calls,undefined);
        assert.equal(body.response_format.type,'json_schema');
        assert.equal(body.response_format.json_schema.name,'karma_creation_repair');
        assert.equal(body.response_format.json_schema.strict,true);
        assert.equal(body.reasoning_effort,null);
        assert.deepEqual(body.response_format.json_schema.schema.properties.action.enum,['PLAN','CLARIFY']);
        assert.equal(fixture.savedPlans.length,0,'no invalid plan persisted');
        assert.equal(body.response_format.json_schema.schema.properties.tasks.items.properties.onlyIfAbsent,undefined);
        assert.deepEqual(body.response_format.json_schema.schema.properties.tasks.items.properties.title.enum,[title],'generic singleton repair preserves the classifier-selected literal title');
        assert.equal(body.response_format.json_schema.schema.properties.tasks.items.properties.repeatDays.pattern,undefined,'incompatible regex absent only on strict wire');
        assert.equal(body.response_format.json_schema.schema.properties.tasks.minItems,1);
        if(mode==='text-clarify'||mode==='ordinary-clarify')return response({content:JSON.stringify({action:'CLARIFY',message:'कृपया समय स्पष्ट करें?',tasks:null})});
        if(mode==='malformed-again')return response({content:'{"action":"PLAN",'});
        if(mode==='native-again')return response({tool_calls:[toolCall('create_task',good)]});
        const repaired=[structuredClone(good)];
        if(mode==='wrong-time')repaired[0].plannedStartTime=`${day}T07:00:00+05:30`;
        if(mode==='wrong-title')repaired[0].title='अन्य काम';
        if(mode==='extra-step')repaired.push({...good,title:'अन्य काम'});
        if(mode==='condition')repaired[0].onlyIfAbsent=true;
        if(mode==='metadata')repaired[0].capabilityId='tasks.delete';
        if(mode==='null-field')repaired[0].venue=null;
        if(mode==='invalid-repeat-days')repaired[0].repeatDays='7';
        return response({content:JSON.stringify({action:'PLAN',message:'',tasks:repaired,...(mode==='bad-envelope'?{extra:true}:{})})});
      }
      if(!body.tools){discovery++;return response({content:JSON.stringify({domains:['tasks'],actions:[{id:'tasks.create',targets:[title]}]})});}
      native++;assert.equal(native,1,'no second native retry once strict recovery is requested');
      assert.ok(body.tools.some(tool=>tool.function.name==='create_task'));
      if(mode==='ordinary-question')return response({content:'किस समय से शुरू करना है?'});
      if(mode==='ordinary-plan')return response({content:'मैं आपकी सहायता कर सकता हूँ।'});
      if(mode==='ordinary-clarify')return response({content:'कृपया समय स्पष्ट करें।'});
      if(mode==='malformed-plan')return response({tool_calls:[{id:'broken',type:'function',function:{name:'create_task',arguments:'{"title":'}}]});
      return response({content:JSON.stringify({tool:'create_task',arguments:{...good,title:'UNTRUSTED_REJECTED_TEXT'}})});
    };
    const result=await runAssistantTurn('account-a',request,hindiScene,[],personal,undefined,'strict-repair-test',[],'strict-repair-workflow',undefined,'sarvam',{semanticDiscovery:true});
    const writes=fixture.reads.filter(row=>row.tool==='create_task');
    assert.equal(native,1,mode);assert.equal(strict,mode==='ordinary-question'?0:1,mode);assert.ok(discovery<=1,mode);
    if(['text-plan','malformed-plan','ordinary-plan'].includes(mode)){
      assert.equal(result.issue,undefined,JSON.stringify({mode,result}));
      assert.equal(writes.length,1,mode);
      for(const [key,v] of Object.entries(good))assert.equal(writes[0].args[key],v,`${mode}: ${key}`);
      assert.equal(result.toolResults.find(row=>row.tool==='create_task'&&row.ok)?.logId,`receipt-${title}`);
    }else{
      assert.equal(writes.length,0,mode);assert.equal(fixture.savedPlans.length,0,mode);
      assert.equal(result.toolResults.some(row=>row.tool==='create_task'&&row.ok),false,mode);
      if(mode==='ordinary-question'){assert.equal(result.issue,undefined,JSON.stringify(result));assert.match(result.reply,/किस समय/);}
      else if(mode==='text-clarify'||mode==='ordinary-clarify'){assert.equal(result.issue,undefined,JSON.stringify(result));assert.match(result.reply,/समय स्पष्ट/);}
      else assert.ok(['invalid-action-plan','invalid-tool-json'].includes(result.issue),JSON.stringify({mode,result}));
    }
  }
});

test('truncated Sarvam 105B discovery never silently proceeds as a tool-free task request',async()=>{
  reset();process.env.SARVAM_MODEL='sarvam-105b';fixture.allowCreate=true;let calls=0;
  globalThis.fetch=async(_url,init)=>{
    calls++;
    const body=JSON.parse(init.body);
    assert.equal(body.response_format.json_schema.name,'karma_capability_discovery');
    assert.equal(body.reasoning_effort,null);
    return Response.json({model:'sarvam-105b',choices:[{finish_reason:'length',message:{content:''}}]});
  };
  const result=await runAssistantTurn('account-a','कल शाम 7 बजे पठन नाम का टास्क बनाओ।',hindiScene,[],personal,undefined,'discovery-truncation-test',[],'workflow-discovery',undefined,'sarvam',{semanticDiscovery:true});
  assert.equal(calls,1);assert.equal(result.issue,'capability-discovery-unavailable');
  assert.equal(fixture.reads.filter(row=>row.tool==='create_task').length,0);assert.equal(fixture.savedPlans.length,0);
});

// The provider may translate or expand a named activity in the first native
// proposal. Reject that proposal before any effect; the one corrective
// decision must preserve the independently bound name and calendar evidence.
test('Sarvam weekly classifier title mismatch gets one strict exact-name and spoken-weekday corrective decision',async()=>{
  const day=regressionTomorrow();
  const weekday=new Date(day+'T00:00:00Z').getUTCDay();
  const spoken=['संडे','मंडे','ट्यूसडे','वेडनेसडे','थर्सडे','फ्राइडे','सैटरडे'][weekday];
  const title='Advanced Graph Theory Practice Session';
  const message=`कल से हर ${spoken} शाम 5 से 6 बजे तक Advanced Graph Theory Practice Session का टास्क बनाओ, टियर ए।`;
  const good={title,type:'WEEKLY',tier:'A',repeatDays:String(weekday),plannedDate:day,
    plannedStartTime:new Date(day+'T17:00:00+05:30').toISOString(),
    plannedEndTime:new Date(day+'T18:00:00+05:30').toISOString()};
  for(const mode of ['translated','expanded','wrong-title','wrong-time','wrong-day','wrong-recurrence','extra-action','extra-field']){
    reset();process.env.SARVAM_MODEL='sarvam-105b';fixture.allowCreate=true;fixture.allowDurable=true;
    const rounds=[];
    globalThis.fetch=async(url,init)=>{
      assert.equal(String(url),'https://api.sarvam.ai/v2/chat/completions');
      const body=JSON.parse(init.body);assert.equal(body.model,'sarvam-105b');
      assert.equal(fixture.reads.filter(row=>row.tool==='create_task').length,0,'no proposal may dispatch before corrected evidence');
      assert.equal(fixture.savedPlans.length,0,'no rejected plan may persist');
      if(body.response_format?.json_schema?.name==='karma_capability_discovery'){
        rounds.push('discover');return response({content:JSON.stringify({domains:['tasks'],actions:[{id:'tasks.create',targets:[title]}]})});
      }
      if(body.response_format?.json_schema?.name==='karma_creation_repair'){
        rounds.push('repair');
        assert.equal(body.tools,undefined);assert.equal(body.tool_choice,undefined);assert.equal(body.reasoning_effort,null);
        const schema=body.response_format.json_schema.schema.properties.tasks;
        assert.equal(body.response_format.json_schema.strict,true);
        assert.equal(schema.minItems,1);assert.equal(schema.maxItems,1);
        assert.deepEqual(Object.keys(schema.items.properties).sort(),Object.keys(good).sort());
        assert.deepEqual([...schema.items.required].sort(),Object.keys(good).sort());
        assert.equal(schema.items.additionalProperties,false);
        for(const [key,value] of Object.entries(good))assert.deepEqual(schema.items.properties[key].enum,[value],key);
        const repaired={...good};
        if(mode==='wrong-title')repaired.title='Painting practice';
        if(mode==='wrong-time')repaired.plannedStartTime=new Date(day+'T05:00:00+05:30').toISOString();
        if(mode==='wrong-day')repaired.plannedDate=new Date(Date.parse(day)+86400000).toISOString().slice(0,10);
        if(mode==='wrong-recurrence')repaired.repeatDays=String((weekday+1)%7);
        if(mode==='extra-field')repaired.category='HEALTH';
        const tasks=[repaired];if(mode==='extra-action')tasks.push({...good,title:'Other'});
        return response({content:JSON.stringify({action:'PLAN',message:'',tasks})});
      }
      rounds.push('native');
      assert.ok(body.tools.some(tool=>tool.function.name==='create_task'));
      const rejectedTitle=mode==='expanded'?`${title} सत्र`:'Painting practice';
      return response({tool_calls:[toolCall('create_task',{...good,title:rejectedTitle})]});
    };
    const result=await runAssistantTurn('account-a',message,hindiScene,[],personal,undefined,'weekly-literal-title-repair',[],'workflow-weekly-literal-title',undefined,'sarvam',{semanticDiscovery:true});
    assert.deepEqual(rounds,['discover','native','repair'],JSON.stringify({mode,result}));
    const writes=fixture.reads.filter(row=>row.tool==='create_task');
    if(['translated','expanded'].includes(mode)){
      assert.equal(result.issue,undefined,JSON.stringify(result));
      assert.equal(writes.length,1,mode);assert.deepEqual(writes[0].args,good);
      assert.equal(result.toolResults.find(row=>row.tool==='create_task'&&row.ok)?.logId,`receipt-${title}`);
    }else{
      assert.equal(writes.length,0,mode);assert.equal(fixture.savedPlans.length,0,mode);
      assert.equal(result.toolResults.some(row=>row.tool==='create_task'&&row.ok),false,mode);
      assert.ok(result.issue,JSON.stringify({mode,result}));
    }
  }
});

test('spoken clause-style weekly request binds exact current local weekday; extra effects or venue abstain from compact proof',async()=>{
  const day=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  const weekday=new Date(day+'T00:00:00Z').getUTCDay();
  const spoken=['संडे','मंडे','ट्यूसडे','वेडनेसडे','थर्सडे','फ्राइडे','सैटरडे'][weekday];
  const title='Advanced Swimming Technique Practice Session';
  const original=`मेरा आज शाम 7 से 8 बजे तक का ${title} का टाइम है, उसको मेरे टास्क में ऐड कर दो एंड ये भी मेक श्योर करना कि हर ${spoken} ये टास्क रिपीट हो।`;
  const good={title,type:'WEEKLY',repeatDays:String(weekday),plannedDate:day,
    plannedStartTime:new Date(day+'T19:00:00+05:30').toISOString(),
    plannedEndTime:new Date(day+'T20:00:00+05:30').toISOString()};
  for(const mode of ['exact','mixed','venue']){
    reset();process.env.SARVAM_MODEL='sarvam-105b';fixture.allowCreate=true;fixture.allowDurable=true;
    const message=original+(mode==='mixed'?' और म्यूजिक रोक दो।':mode==='venue'?' स्टेडियम में करना है।':'');
    const rounds=[];let compact=0;
    globalThis.fetch=async(_url,init)=>{
      const body=JSON.parse(init.body);
      assert.equal(fixture.reads.filter(row=>row.tool==='create_task').length,0);
      if(body.response_format?.json_schema?.name==='karma_capability_discovery'){
        rounds.push('discover');return response({content:JSON.stringify({domains:['tasks'],actions:[{id:'tasks.create',targets:[title]}]})});
      }
      if(body.response_format?.json_schema?.name==='karma_creation_repair'){
        rounds.push('repair');
        const bound=body.messages[0].content.includes('Evidence-bound corrective weekly creation decision');
        if(bound)compact++;
        if(mode!=='exact')return response({content:JSON.stringify({action:'CLARIFY',message:'कृपया पूरी जानकारी स्पष्ट करें?',tasks:null})});
        assert.ok(bound,'exact colloquial clause should yield compact bound evidence');
        const schema=body.response_format.json_schema.schema.properties.tasks.items;
        assert.deepEqual(Object.keys(schema.properties).sort(),Object.keys(good).sort());
        assert.deepEqual([...schema.required].sort(),Object.keys(good).sort());
        for(const [key,value] of Object.entries(good))assert.deepEqual(schema.properties[key].enum,[value],key);
        assert.equal(body.tools,undefined);assert.equal(body.tool_choice,undefined);
        return response({content:JSON.stringify({action:'PLAN',message:'',tasks:[good]})});
      }
      rounds.push('native');
      return response({tool_calls:[toolCall('create_task',{...good,title:'Swimming practice session'})]});
    };
    const result=await runAssistantTurn('account-a',message,hindiScene,[],personal,undefined,'weekly-spoken-clause-repair',[],'workflow-weekly-spoken-clause',undefined,'sarvam',{semanticDiscovery:true});
    const writes=fixture.reads.filter(row=>row.tool==='create_task');
    if(mode==='exact'){
      assert.deepEqual(rounds,['discover','native','repair'],JSON.stringify(result));assert.equal(compact,1);
      assert.equal(result.issue,undefined,JSON.stringify(result));assert.equal(writes.length,1);assert.deepEqual(writes[0].args,good);
      assert.equal(result.toolResults.find(row=>row.tool==='create_task'&&row.ok)?.logId,`receipt-${title}`);
    }else{
      assert.equal(compact,0,mode);assert.equal(writes.length,0,mode);assert.equal(fixture.savedPlans.length,0,mode);
      assert.equal(result.toolResults.some(row=>row.tool==='create_task'&&row.ok),false,mode);
    }
  }
});

// A complete independently bound weekly request must not rely on the
// fallible semantic classifier. The same original selected provider receives
// only a schema-constrained proposal; no effect occurs before validation.
test('independent weekly literal proof survives unavailable discovery with one exact typed Sarvam receipt',async()=>{
  const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  const tomorrow=regressionTomorrow();
  const spoken=['संडे','मंडे','ट्यूसडे','वेडनेसडे','थर्सडे','फ्राइडे','सैटरडे'];
  const english=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
  const todayWeekday=new Date(today+'T00:00:00Z').getUTCDay(),nextWeekday=new Date(tomorrow+'T00:00:00Z').getUTCDay();
  const variants=[
    [`मेरा आज शाम 7 से 8 बजे तक का संगीत साधना का टाइम है, उसको मेरे टास्क में ऐड कर दो एंड ये भी मेक श्योर करना कि हर ${spoken[todayWeekday]} ये टास्क रिपीट हो।`,'संगीत साधना',today,todayWeekday,'19:00','20:00',undefined],
    [`कल से हर ${spoken[nextWeekday]} शाम 5 से 6 बजे तक योग अभ्यास का टास्क बनाओ, टियर ए।`,'योग अभ्यास',tomorrow,nextWeekday,'17:00','18:00','A'],
    [`Add a task named Sketch Practice tomorrow from 4 PM to 5 PM, repeat every ${english[nextWeekday]}.`,'Sketch Practice',tomorrow,nextWeekday,'16:00','17:00',undefined],
  ];
  for(const [message,title,day,weekday,start,end,tier] of variants){
    for(const mode of ['valid','wrong-title','wrong-time','wrong-weekday','wrong-date','extra-field','malformed','clarify']){
      reset();process.env.SARVAM_MODEL='sarvam-105b';fixture.allowCreate=true;fixture.allowDurable=true;
      const good={title,type:'WEEKLY',plannedDate:day,repeatDays:String(weekday),plannedStartTime:new Date(day+'T'+start+':00+05:30').toISOString(),
        plannedEndTime:new Date(day+'T'+end+':00+05:30').toISOString(),...(tier?{tier}:{})};
      let discovery=0,direct=0,native=0;
      globalThis.fetch=async(url,init)=>{
        assert.equal(String(url),'https://api.sarvam.ai/v2/chat/completions');
        const body=JSON.parse(init.body);assert.equal(body.model,'sarvam-105b');
        assert.equal(fixture.reads.filter(row=>row.tool==='create_task').length,0);
        assert.equal(fixture.savedPlans.length,0);
        if(body.response_format?.json_schema?.name==='karma_capability_discovery'){
          discovery++;
          return response({content:JSON.stringify({domains:[],actions:[]})});
        }
        if(body.response_format?.json_schema?.name!=='karma_creation_repair'){
          native++;return response({content:'No action.'});
        }
        direct++;assert.equal(direct,1);
        assert.equal(body.tools,undefined);assert.equal(body.tool_choice,undefined);assert.equal(body.reasoning_effort,null);
        assert.equal(body.response_format.json_schema.strict,true);
        assert.match(body.messages[0].content,/Evidence-bound initial weekly creation decision/);
        const schema=body.response_format.json_schema.schema.properties.tasks;
        assert.equal(schema.minItems,1);assert.equal(schema.maxItems,1);
        assert.deepEqual(Object.keys(schema.items.properties).sort(),Object.keys(good).sort());
        assert.deepEqual([...schema.items.required].sort(),Object.keys(good).sort());
        assert.equal(schema.items.additionalProperties,false);
        for(const [key,value] of Object.entries(good))assert.deepEqual(schema.items.properties[key].enum,[value],key);
        if(mode==='malformed')return response({content:'{"action":"PLAN",'});
        if(mode==='clarify')return response({content:JSON.stringify({action:'CLARIFY',message:'कृपया समय स्पष्ट करें?',tasks:null})});
        const changed={...good};
        if(mode==='wrong-title')changed.title='Other name';
        if(mode==='wrong-time')changed.plannedStartTime=new Date(Date.parse(good.plannedStartTime)+3600000).toISOString();
        if(mode==='wrong-weekday')changed.repeatDays=String((weekday+1)%7);
        if(mode==='wrong-date')changed.plannedDate=new Date(Date.parse(day)+86400000).toISOString().slice(0,10);
        if(mode==='extra-field')changed.venue='Stadium';
        return response({content:JSON.stringify({action:'PLAN',message:'',tasks:[changed]})});
      };
      const result=await runAssistantTurn('account-a',message,hindiScene,[],personal,undefined,'weekly-independent-proof',[],'workflow-weekly-independent-proof',undefined,'sarvam',{semanticDiscovery:true});
      assert.equal(discovery,0,JSON.stringify({message,mode,result}));assert.equal(native,0,mode);assert.equal(direct,1,mode);
      assert.equal(fixture.reads.some(row=>row.tool==='get_scene'),false,'no eager account data for direct proof');
      const writes=fixture.reads.filter(row=>row.tool==='create_task');
      if(mode==='valid'){
        assert.equal(result.issue,undefined,JSON.stringify(result));
        assert.equal(writes.length,1);assert.deepEqual(writes[0].args,good);
        assert.equal(result.toolResults.find(row=>row.tool==='create_task'&&row.ok)?.logId,`receipt-${title}`);
      }else{
        assert.equal(writes.length,0,mode);assert.equal(fixture.savedPlans.length,0,mode);
        assert.equal(result.toolResults.some(row=>row.tool==='create_task'&&row.ok),false,mode);
        if(mode==='clarify'){assert.equal(result.issue,undefined,JSON.stringify(result));assert.match(result.reply,/समय स्पष्ट/);}
        else assert.ok(result.issue,JSON.stringify({mode,result}));
      }
    }
  }
});

test('ambiguous, conflicting, negated or compound weekly requests cannot obtain independent typed admission',async()=>{
  const day=regressionTomorrow();
  const weekday=new Date(day+'T00:00:00Z').getUTCDay();
  const spoken=['संडे','मंडे','ट्यूसडे','वेडनेसडे','थर्सडे','फ्राइडे','सैटरडे'];
  const known=`कल से हर ${spoken[weekday]} शाम 5 से 6 बजे तक योग अभ्यास का टास्क बनाओ।`;
  for(const message of [
    `कल से हर ${spoken[weekday]} रोज़ शाम 5 से 6 बजे तक योग अभ्यास का टास्क बनाओ।`,
    `कल से हर ${spoken[(weekday+1)%7]} शाम 5 से 6 बजे तक योग अभ्यास का टास्क बनाओ।`,
    `कल से हर ${spoken[weekday]} शाम 5 से 6 बजे तक योग अभ्यास का टास्क मत बनाओ।`,
    `कल से हर ${spoken[weekday]} शाम 5 से 6 बजे तक योग अभ्यास का टास्क बनाओ और म्यूजिक रोक दो।`,
    known+' स्टेडियम में करना है।',
    `अगर कल से हर ${spoken[weekday]} शाम 5 से 6 बजे तक योग अभ्यास का टास्क बनाओ।`,
    'कल से हर बुधवार एक टास्क बनाओ।',
  ]){
    reset();process.env.SARVAM_MODEL='sarvam-105b';fixture.allowCreate=true;fixture.allowDurable=true;
    let bound=0,discovery=0;
    globalThis.fetch=async(_url,init)=>{
      const body=JSON.parse(init.body);
      if(body.response_format?.json_schema?.name==='karma_capability_discovery'){discovery++;return response({content:JSON.stringify({domains:[],actions:[]})});}
      if(body.response_format?.json_schema?.name==='karma_creation_repair'){
        if(body.messages[0].content.includes('Evidence-bound initial weekly creation decision'))bound++;
        return response({content:JSON.stringify({action:'PLAN',message:'',tasks:[{title:'योग अभ्यास',type:'WEEKLY'}]})});
      }
      return response({content:'Please clarify.'});
    };
    const result=await runAssistantTurn('account-a',message,hindiScene,[],personal,undefined,'weekly-independent-negative',[],'workflow-weekly-independent-negative',undefined,'sarvam',{semanticDiscovery:true});
    assert.equal(bound,0,message);assert.ok(discovery<=2,message);
    assert.equal(fixture.reads.filter(row=>row.tool==='create_task').length,0,message);
    assert.equal(fixture.savedPlans.length,0,message);
    assert.equal(result.toolResults.some(row=>row.tool==='create_task'&&row.ok),false,message);
  }
});

for(const mode of ["corrected","removed-field","changed-target","ambiguous","low"]) test("V2 categorical contrastive review "+mode+" preserves exact graph and effects",async()=>{
  reset();fixture.allowCreate=true;fixture.allowDurable=true;fixture.routeProvider="sarvam";
  const oldV2=process.env.KARMA_ASSISTANT_V2;
  process.env.KARMA_ASSISTANT_V2="true";process.env.SARVAM_MODEL="sarvam-105b";
  const request='Create "Sketch revision" task at tier S.';
  let planners=0, categoricalReviews=0, ordinaryReviews=0;
  try{
    globalThis.fetch=async(url,init)=>{
      const body=JSON.parse(init.body);
      assert.deepEqual(fixture.reads,[],"no read or write may occur before every gate");
      assert.deepEqual(fixture.savedPlans,[],"no plan may be bound before every gate");
      if(String(url).endsWith("/v2/systemone")){
        const state=JSON.parse(body.state);
        if(state.reviewPhase==="categorical-intent"){
          categoricalReviews++;
          assert.equal(state.source.current,request);
          assert.doesNotMatch(JSON.stringify(state),/proposedValue|intentLedger|stepId/);
          assert.deepEqual(Object.keys(body.questions),["categorical_0"]);
          const questions=body.questions.categorical_0.criteria;
          const expected=Object.keys(questions).find(key=>questions[key].includes('"S"'));
          assert.ok(expected);
          const choice=mode==="ambiguous"?"ambiguous":expected,p=mode==="low"?.7:.96;
          return Response.json({model:"sarvam-prism",answers:{categorical_0:{type:"choice",choice,confidence:.95,
            probabilities:Object.fromEntries(Object.keys(questions).map(key=>[key,key===choice?p:(1-p)/(Object.keys(questions).length-1)]))}}});
        }
        ordinaryReviews++;
        assert.equal(mode,"corrected");
        assert.equal(state.plan.steps[0].input.tier,"S");
        assert.equal(state.plan.steps[0].input.title,"Sketch revision");
        return fixturePrismReview();
      }
      planners++;
      if(planners===2){
        assert.match(body.messages[0].content,/Categorical intent mismatch.*tasks.create step original field tier must use registered option S/);
        assert.equal(body.messages.at(-1).content,`User request: ${request}`);
      }
      const id=planners===1?"original":"regenerated";
      const input={title:planners===2&&mode==="changed-target"?"Other target":"Sketch revision",
        ...(planners===2&&mode==="removed-field"?{}:{tier:planners===1?"B":"S"})};
      return strictResponse({tool_calls:[toolCall("execute_workflow_plan",{action:"PLAN",
        intentLedger:{requested:[{id:"r1",capabilityId:"tasks.create",evidenceSource:"current",stepId:id}],prerequisites:[]},
        plan:{version:1,objective:"Synthetic correction",userConstraints:[],constraints:{maxSteps:8,validateAllBeforeExecution:true},
          steps:[{id,capabilityId:"tasks.create",input,dependsOn:[]}]}})]});
    };
    const post=await interactivePost(new Request("https://example.invalid/api/assistant/chat",{method:"POST",
      headers:{"Content-Type":"application/json","X-Karma-Account":"account-a"},body:JSON.stringify({message:request,scene,history:[],requestId:"categorical-"+mode})}));
    const result=await post.json();
    assert.equal(post.status,200,JSON.stringify(result));
    if(mode==="corrected"){
      assert.equal(result.issue,undefined,JSON.stringify(result));
      assert.equal(planners,2);
      assert.equal(categoricalReviews,1,"a single explicit selected value no longer needs a categorical mismatch check");
      assert.equal(ordinaryReviews,1);
      assert.equal(fixture.reads.length,1);
      assert.equal(fixture.reads[0].args.tier,"S");
      assert.equal(fixture.reads[0].args.title,"Sketch revision");
      assert.ok(result.toolResults.some(item=>item.tool==="create_task"&&item.logId));
    }else{
      assert.equal(result.issue,mode==="ambiguous"?"categorical-intent-unresolved":mode==="low"?"categorical-intent-review-unavailable":"categorical-intent-mismatch",JSON.stringify(result));
      assert.equal(categoricalReviews,1);assert.equal(ordinaryReviews,0);
      assert.equal(planners,["ambiguous","low"].includes(mode)?1:2);
      assert.deepEqual(fixture.reads,[]);assert.deepEqual(fixture.savedPlans,[]);
    }
  }finally{if(oldV2===undefined)delete process.env.KARMA_ASSISTANT_V2;else process.env.KARMA_ASSISTANT_V2=oldV2;}
});

for(const mode of ["selected","tampered-draft","invalid-answer","multiple-conflicts","review-adverse","stale-scene"]) test("V2 competing enum choice "+mode+" compiles only the exact bound option before effects",async()=>{
  reset();fixture.allowCreate=true;fixture.allowDurable=true;
  const oldV2=process.env.KARMA_ASSISTANT_V2;
  process.env.KARMA_ASSISTANT_V2="true";process.env.SARVAM_MODEL="sarvam-105b";
  const request=mode==="multiple-conflicts"?'Create "Sketch revision" task with tier B or S, DAILY or WEEKLY.':'Create "Sketch revision" task at tier B. No, tier S instead.';
  let plannerCalls=0,reviewCalls=0;
  try{
    globalThis.fetch=async(url,init)=>{
      const body=JSON.parse(init.body);
      assert.deepEqual(fixture.reads,[]);assert.deepEqual(fixture.savedPlans,[]);
      if(String(url).endsWith("/v2/systemone")){
        reviewCalls++;
        assert.ok(["selected","review-adverse"].includes(mode),"no blind review may infer competing options");
        const state=JSON.parse(body.state);
        assert.equal(state.originalRequest,"S");
        assert.deepEqual(state.context.boundCategoricalSelection,{capabilityId:"tasks.create",field:"tier",selectedValue:"S"});
        assert.equal(state.context.boundClarification.priorRequest,request);
        assert.equal(state.plan.steps[0].input.tier,"S");
        assert.equal(state.plan.steps[0].input.title,"Sketch revision");
        assert.doesNotMatch(body.state,/draftDigest|graphFingerprint|maskedDraft/);
        if(mode==="review-adverse")return fixturePrismReview({entities:{type:"choice",choice:"mismatch",confidence:.95,
          probabilities:{grounded_or_not_applicable:.02,mismatch:.94,ambiguous:.02,unresolved:.02}}});
        return fixturePrismReview();
      }
      plannerCalls++;
      assert.equal(plannerCalls,1,"confirmed bound selection never calls planner on the second turn");
      return strictResponse({tool_calls:[toolCall("execute_workflow_plan",{action:"PLAN",
        intentLedger:{requested:[{id:"r",capabilityId:"tasks.create",evidenceSource:"current",stepId:"initial"}],prerequisites:[]},
        plan:{version:1,objective:"Synthetic choice",userConstraints:[],constraints:{maxSteps:8,validateAllBeforeExecution:true},
          steps:[{id:"initial",capabilityId:"tasks.create",input:{title:"Sketch revision",tier:"B",
            ...(mode==="multiple-conflicts"&&{type:"DAILY"})},dependsOn:[]}]}})]});
    };
    const runTurn=(message,options={},providedScene=scene)=>runAssistantTurn("account-a",message,providedScene,[],personal,undefined,"categorical-"+mode,[],undefined,undefined,"sarvam",options);
    const initial=await runTurn(request);
    assert.equal(plannerCalls,1);assert.equal(reviewCalls,0);assert.deepEqual(fixture.reads,[]);
    if(mode==="multiple-conflicts"){
      assert.equal(initial.issue,"categorical-intent-unresolved");assert.equal(initial.pendingIntent,undefined);return;
    }
    assert.equal(initial.issue,undefined,JSON.stringify(initial));assert.ok(initial.pendingIntent?.categorical);
    assert.match(initial.reply,/tier.*B|tier.*S/i);
    assert.deepEqual(new Set(initial.pendingIntent.categorical.options),new Set(["B","S"]));
    const bound={priorRequest:request,question:initial.pendingIntent.question,priorTurnId:initial.pendingIntent.turnId,
      sessionId:"session",expiresAt:initial.pendingIntent.expiresAt,categorical:structuredClone(initial.pendingIntent.categorical)};
    if(mode==="tampered-draft")bound.categorical.draft.plan.steps[0].input.title="Other target";
    const selected=await runTurn(mode==="invalid-answer"?"S and make it weekly":"S",{boundClarification:bound},
      mode==="stale-scene"?{...scene,pendingSyncCount:1}:scene);
    assert.equal(plannerCalls,1);
    if(mode==="selected"){
      assert.equal(selected.issue,undefined,JSON.stringify(selected));
      assert.equal(selected.plannerProvenance,"bound-categorical-compiler");
      assert.equal(reviewCalls,1);assert.equal(fixture.reads.length,1);
      assert.equal(fixture.reads[0].args.tier,"S");assert.equal(fixture.reads[0].args.title,"Sketch revision");
    }else{
      assert.equal(selected.issue,mode==="review-adverse"?"semantic-review-rejected":mode==="stale-scene"?"task-state-unverified":"categorical-intent-unresolved",JSON.stringify(selected));
      assert.equal(reviewCalls,mode==="review-adverse"?1:0);
      assert.deepEqual(fixture.reads,[]);assert.deepEqual(fixture.savedPlans,[]);
    }
  }finally{if(oldV2===undefined)delete process.env.KARMA_ASSISTANT_V2;else process.env.KARMA_ASSISTANT_V2=oldV2;}
});

for(const mode of ["confirmed","invalid-answer","tampered","stale-state","timezone-drift","active-date-drift","missing-workflow","primary-adverse","focused-adverse","focused-malformed","read-only","device-graph"]) test("V2 explicit scope "+mode+" keeps actual graph and normal approval boundaries",async()=>{
  reset();fixture.allowCreate=true;fixture.allowDurable=true;
  const oldV2=process.env.KARMA_ASSISTANT_V2;process.env.KARMA_ASSISTANT_V2="true";process.env.SARVAM_MODEL="sarvam-105b";
  const request=mode==="read-only"?"List open tasks.":mode==="device-graph"?"Create Sketch revision and start 25 minute standalone Focus.":"Create named task Sketch revision.";
  let plannerCalls=0,reviewCalls=0;
  try{
    globalThis.fetch=async(url,init)=>{
      assert.deepEqual(fixture.reads,[]);assert.deepEqual(fixture.savedPlans,[]);
      const body=JSON.parse(init.body);
      if(String(url).endsWith("/v2/systemone")){
        reviewCalls++;
        if(body.questions.ambiguity?.criteria?.corroborated||body.questions.read_scope?.criteria?.corroborated){
          const k=Object.keys(body.questions)[0];const choice=mode==="focused-adverse"?"not_corroborated":"corroborated";
          if(mode==="focused-malformed")return Response.json({model:"sarvam-prism",answers:{}});
          const p=mode==="focused-adverse"?.96:.7;
          return Response.json({model:"sarvam-prism",answers:{[k]:{type:"choice",choice,confidence:.95,probabilities:{corroborated:choice==="corroborated"?p:1-p,not_corroborated:choice==="not_corroborated"?p:1-p}}}});
        }
        if(body.questions.read_scope){
          const keys=Object.keys(body.questions.read_scope.criteria),choice="requested_scoped_read";
          return Response.json({model:"sarvam-prism",answers:{read_scope:{type:"choice",choice,confidence:.95,
            probabilities:Object.fromEntries(keys.map(k=>[k,k===choice?.7:.3/(keys.length-1)]))}}});
        }
        if(mode==="primary-adverse")return fixturePrismReview({entities:{type:"choice",choice:"mismatch",confidence:.95,
          probabilities:{grounded_or_not_applicable:.02,mismatch:.94,ambiguous:.02,unresolved:.02}}});
        return fixturePrismReview({ambiguity:{type:"choice",choice:"clear",confidence:.95,probabilities:{clear:.7,clarify:.3}}});
      }
      plannerCalls++;
      const steps=mode==="read-only"?[{id:"read",capabilityId:"tasks.search",input:{list:"all",status:"open"},dependsOn:[]}]:
        [{id:"create",capabilityId:"tasks.create",input:{title:"Sketch revision"},dependsOn:[]},
          ...(mode==="device-graph"?[{id:"focus",capabilityId:"focus.start",input:{minutes:25,taskSelection:"none"},dependsOn:["create"]}]:[])];
      return strictResponse({tool_calls:[toolCall("execute_workflow_plan",{
        action:mode==="read-only"?"READ":"PLAN",
        intentLedger:{requested:steps.map((step,i)=>({id:"r"+i,capabilityId:step.capabilityId,evidenceSource:"current",stepId:step.id})),prerequisites:[]},
        plan:{version:1,objective:"Synthetic scope request",userConstraints:[],constraints:{maxSteps:8,validateAllBeforeExecution:true},steps},
      })]});
    };
    const runTurn=(message,options={},providedScene=scene)=>runAssistantTurn("account-a",message,providedScene,[],personal,undefined,"scope-"+mode,[],mode==="missing-workflow"&&options.boundClarification?undefined:"scope-workflow-"+mode,undefined,"sarvam",options);
    const initial=await runTurn(request);
    assert.deepEqual(fixture.reads,[]);assert.deepEqual(fixture.savedPlans,[]);
    if(["primary-adverse","focused-adverse","focused-malformed","read-only","device-graph"].includes(mode)){
      assert.equal(initial.issue,"semantic-review-rejected",JSON.stringify(initial));
      assert.equal(initial.pendingIntent,undefined);
      assert.equal(plannerCalls,mode==="primary-adverse"?2:1);
      return;
    }
    assert.equal(initial.issue,undefined,JSON.stringify(initial));
    assert.ok(initial.pendingIntent?.scopeConfirmation,JSON.stringify(initial));
    assert.match(initial.reply,/CONFIRM SCOPE/);
    assert.match(initial.reply,/Sketch revision/);
    assert.equal(initial.reply,initial.pendingIntent.question);
    assert.equal(plannerCalls,1);assert.equal(reviewCalls,2);
    const bound={priorRequest:request,question:initial.pendingIntent.question,priorTurnId:initial.pendingIntent.turnId,sessionId:"session",
      expiresAt:initial.pendingIntent.expiresAt,scopeConfirmation:structuredClone(initial.pendingIntent.scopeConfirmation)};
    if(mode==="tampered")bound.scopeConfirmation.draft.plan.steps[0].input.title="Different target";
    const providedScene=mode==="stale-state"?{...scene,pendingSyncCount:1}:mode==="timezone-drift"?{...scene,timeZone:"Asia/Kolkata"}:mode==="active-date-drift"?{...scene,activeDate:"2000-01-01T00:00:00.000Z"}:scene;
    const selected=await runTurn(mode==="invalid-answer"?"CONFIRM SCOPE and do more":"CONFIRM SCOPE",{boundClarification:bound},providedScene);
    assert.equal(plannerCalls,1,"explicit bound graph confirmation makes no second planner call");
    assert.equal(reviewCalls,2,"no extra semantic review or retry after exact confirmation");
    if(mode==="confirmed"){
      assert.equal(selected.issue,undefined,JSON.stringify(selected));
      assert.equal(selected.plannerProvenance,"bound-scope-compiler");
      assert.equal(fixture.reads.length,1);
      assert.equal(fixture.reads[0].args.title,"Sketch revision");
      assert.equal(fixture.reads[0].tool,"create_task");
    }else{
      assert.equal(selected.issue,mode==="invalid-answer"||mode==="tampered"?"scope-confirmation-choice-required":mode==="stale-state"?"task-state-unverified":mode==="missing-workflow"?"scope-confirmation-unavailable":"scope-confirmation-mismatch",JSON.stringify(selected));
      assert.deepEqual(fixture.reads,[]);assert.deepEqual(fixture.savedPlans,[]);
    }
  }finally{if(oldV2===undefined)delete process.env.KARMA_ASSISTANT_V2;else process.env.KARMA_ASSISTANT_V2=oldV2;}
});
