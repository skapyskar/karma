/** Real tools.ts dispatcher and logged-mutation path; DB/service adapters are synthetic.
 * No production database, credentials, external requests or generated Prisma client. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const fixture=globalThis.__controlExecutorFixture={};
const unexpected='()=>{throw new Error("Unexpected dependency")}' ;
const stubs={
  '@/lib/activeDeviceRequest':`export async function withActiveDeviceWrite(userId,run){const f=globalThis.__controlExecutorFixture;f.activeDeviceTransactions.push(userId);return run(f.tx);}`,
  './workflow':`export async function requestAssistantWorkflowCancellation(userId,requestId,preventLateStart){const f=globalThis.__controlExecutorFixture;f.cancellationCalls.push({userId,requestId,preventLateStart});return f.cancellationOutcome;}export async function getSavedAssistantWorkflowPlan(userId,id){const f=globalThis.__controlExecutorFixture;f.savedPlanCalls.push({userId,id});return f.savedPlan;}`,
  './sarvamLanguageExecution':`export async function executeSarvamLanguageForAccount(){throw new Error("Unexpected Sarvam language request");}`,
  './workflowResume':`export async function resumeApprovedAssistantWorkflow(userId,id,signal){const f=globalThis.__controlExecutorFixture;f.resumeCalls.push({userId,id,aborted:signal?.aborted??false});return f.resumeOutcome;}`,
  './approval':`export const proposeChanges=${unexpected},proposeTimetable=${unexpected};export async function replayAssistantOperation(){return null;}`,
  '../../../prisma/generated/client':'export const Prisma={DbNull:null};',
  '@/lib/db':`export const prisma={dayLog:{findMany:async query=>{const f=globalThis.__controlExecutorFixture;f.productivityQueries.push(query);f.abortProductivityRead?.abort();return f.productivityLogs;}},user:{findUnique:async query=>{const f=globalThis.__controlExecutorFixture;f.productivityUserQueries.push(query);return f.currentUsers[query.where.id]??null;}},assistantSettings:{findUnique:async query=>{const f=globalThis.__controlExecutorFixture;f.availabilityReads.push(query);f.abortAvailabilityRead?.abort();if(f.failAvailabilityRead)throw new Error("private database details");return {availabilityProfile:f.profile};}},fam:{count:async query=>{const f=globalThis.__controlExecutorFixture;f.famCountReads.push(query);return f.ownedCount;}},famInvite:{findMany:async q=>{const f=globalThis.__controlExecutorFixture;f.inviteReads.push(q);return f.invites;},findFirst:async q=>{const f=globalThis.__controlExecutorFixture;f.inviteReads.push(q);return f.invite;}},famMembership:{findMany:async query=>{const f=globalThis.__controlExecutorFixture;f.famListReads.push(query);return f.famMembershipRows;},findFirst:async query=>{const f=globalThis.__controlExecutorFixture;f.famReads.push(query);f.abortFamRead?.abort();return typeof f.membership==="function"?f.membership(query):f.membership;}},task:{findMany:async query=>{const f=globalThis.__controlExecutorFixture;f.taskReads.push(query);f.abortTaskRead?.abort();return f.taskRows;}},assistantRoutine:{findFirst:async({where})=>{const f=globalThis.__controlExecutorFixture;f.routineReads.push(where);f.abortRoutineRead?.abort();return f.routine;},findMany:async({where})=>{const f=globalThis.__controlExecutorFixture;f.routineCandidateReads.push(where);return f.routineCandidates;}},assistantRule:{findMany:async query=>{const f=globalThis.__controlExecutorFixture;f.proactiveRuleReads.push(query);f.abortProactiveRuleRead?.abort();return f.proactiveRules.filter(rule=>rule.userId===query.where.userId&&!rule.deletedAt).map(rule=>({...rule}));}},assistantWorkflow:{findUnique:async({where})=>{const f=globalThis.__controlExecutorFixture;f.workflowLookup.push(where);return f.resumeWorkflow;},findFirst:async()=>({status:globalThis.__controlExecutorFixture.resumeWorkflow?.status??'OUTCOME_UNKNOWN'})}};`,
  './reminderService':`export const createReminderForUser=${unexpected},findActiveRemindersForUser=async userId=>{const f=globalThis.__controlExecutorFixture;f.reminderReads.push(userId);return f.reminders;};`,
  '@/lib/dates':`export const dayLogKey=date=>date.toISOString().slice(0,10);`,
  '@/lib/fam':`export async function getMembership(userId,famId){const f=globalThis.__controlExecutorFixture;f.membershipRechecks.push({userId,famId});return f.membership;}export const famDailyTotals=${unexpected},famMemberContribution=${unexpected},famHabitDistribution=${unexpected};export async function readFamAchievements(famId){const f=globalThis.__controlExecutorFixture;f.famAchievementReads.push(famId);return f.famAchievements;}export async function readFamActivity(famId,_client,cursor){const f=globalThis.__controlExecutorFixture;f.famActivityReads.push({famId,cursor});return f.famActivityPage;}export async function getFamGlobalRank(famId){const f=globalThis.__controlExecutorFixture;f.famRankReads.push(famId);return f.famGlobalRank;}export async function readFamRankings(scope,limit,offset){const f=globalThis.__controlExecutorFixture;f.famRankingsReads.push({scope,limit,offset});return f.famRankings;}`,
  '@/lib/gamification':`export function levelProgress(xp){const level=Math.floor(xp/100);return {level,currentLevelXP:xp-level*100,neededLevelXP:100,remaining:100-(xp-level*100),percent:xp%100};}export function rankForLevel(level){return {title:level>=2?'Operator':'Novice'};}`,
  '@/lib/services/taskService':`const fixture=globalThis.__controlExecutorFixture;
    export class TaskDomainError extends Error {constructor(message,status){super(message);this.status=status;}}
    export const completeTaskForUser=${unexpected},setHabitOccurrenceSkippedForUser=${unexpected};
    export async function withTaskTransaction(userId,run){fixture.transactions.push(userId);return run(fixture.tx);}
    export async function createTaskForUser(userId,input,tx,timeZone){fixture.created.push({userId,input,tx,timeZone});return {id:'new-task',title:input.title,version:1,type:input.type};}`,
};
registerHooks({resolve(s,c,n){if(c.parentURL?.endsWith('/assistant/tools.ts')&&Object.hasOwn(stubs,s))return {url:`data:text/javascript,${encodeURIComponent(stubs[s])}`,shortCircuit:true};if(s.startsWith('.')&&!s.endsWith('.ts')&&c.parentURL?.startsWith('file:')&&existsSync(fileURLToPath(new URL(`${s}.ts`,c.parentURL))))return n(`${s}.ts`,c);return n(s,c);}});
const {executeAssistantTool,ASSISTANT_CAPABILITIES}=await import('../src/lib/assistant/tools.ts');
const {validateWorkflowPlan}=await import('../src/lib/assistant/workflowPlan.ts');
const {assistantOperationFingerprint,CONFIRMED_ASSISTANT_ACTION_TOOLS}=await import('../src/lib/assistant/operationReceipt.ts');
const {explicitProactiveRuleStateRequest,proactiveRuleStateMatchesRequest}=await import('../src/lib/assistant/capabilityControls.ts');
const args={name:'Study prep',enabled:false};
const scene={screen:'assistant',contextDomains:['routines','reminders','workflows']};
function reset(){Object.assign(fixture,{transactions:[],activeDeviceTransactions:[],created:[],reads:[],writes:[],providerReads:[],providerWrites:[],aiChatProvider:"openrouter",autoPlayAssistantReplies:false,logs:[],reminderReads:[],reminders:[],taskReads:[],taskRows:[],productivityQueries:[],productivityUserQueries:[],productivityLogs:[{date:new Date('2026-12-01T00:00:00.000Z'),totalXP:17,tasksDone:2,streakAtEnd:3}],famListReads:[],famReads:[],membershipRechecks:[],famMembershipRows:[],famAchievementReads:[],famAchievements:[],famActivityReads:[],famActivities:[],famActivityPage:{activities:[],hasMore:false,nextCursor:null},famRankReads:[],famGlobalRank:{rank:2,totalFams:9,score:71.5},famRankingsReads:[],famRankings:{rankings:[{famId:"fam-1",name:"Study Fam",score:71.5}],total:35},membership:null,currentUsers:{'account-a':{xp:235,coins:12,streakDays:3}},routineReads:[],routineCandidateReads:[],routine:null,routineCandidates:[],proactiveRuleReads:[],proactiveRuleWrites:[],proactiveRules:[{id:'rule-1',userId:'account-a',name:'Study cue',enabled:true,version:4,deletedAt:null}],abortProactiveRuleRead:null,cancellationCalls:[],cancellationOutcome:{found:true,status:'CANCEL_REQUESTED'},workflowLookup:[],savedPlanCalls:[],resumeCalls:[],resumeWorkflow:{id:'workflow-db-id',status:'AUTHORIZED'},savedPlan:{plan:{steps:[{capabilityId:'tasks.create'}]}},resumeOutcome:{resumed:true,status:'COMMITTED',outcomes:[]},prior:null,workflowActive:true,source:{id:'r',name:'Study prep',enabled:true,version:3},updateCount:1,abortAfterRead:null});fixture.tx={assistantSettings:{findUnique:async({where})=>{fixture.providerReads.push(where);return where.userId?{aiChatProvider:fixture.aiChatProvider,autoPlayAssistantReplies:fixture.autoPlayAssistantReplies??false}:null;},upsert:async query=>{fixture.providerWrites.push(query);if(query.update.aiChatProvider!==undefined)fixture.aiChatProvider=query.update.aiChatProvider;if(query.update.autoPlayAssistantReplies!==undefined)fixture.autoPlayAssistantReplies=query.update.autoPlayAssistantReplies;return {aiChatProvider:fixture.aiChatProvider,autoPlayAssistantReplies:fixture.autoPlayAssistantReplies??false,onlineEnabled:false};}},assistantRoutine:{findFirst:async query=>{fixture.reads.push(query);fixture.abortAfterRead?.abort();return query.where.userId==='account-a'?fixture.source:null;},updateMany:async query=>{fixture.writes.push(query);return {count:fixture.updateCount};}},assistantRule:{count:async()=>fixture.proactiveRules.filter(rule=>!rule.deletedAt).length,create:async({data})=>{const rule={id:"created-rule",...data,enabled:true,version:1,deletedAt:null};fixture.proactiveRules.push(rule);return rule;},findMany:async query=>{fixture.proactiveRuleReads.push(query);fixture.abortProactiveRuleRead?.abort();return fixture.proactiveRules.filter(rule=>rule.userId===query.where.userId&&!rule.deletedAt).map(rule=>({...rule}));},updateMany:async query=>{fixture.proactiveRuleWrites.push(query);const rule=fixture.proactiveRules.find(row=>row.id===query.where.id&&row.userId===query.where.userId&&row.version===query.where.version&&row.enabled===query.where.enabled&&!row.deletedAt);if(!rule)return {count:0};rule.enabled=query.data.enabled;rule.version+=query.data.version.increment;return {count:1};}},assistantActionLog:{findUnique:async()=>fixture.prior,create:async({data})=>{fixture.logs.push(data);return {id:'receipt-1'};}},assistantWorkflow:{updateMany:async()=>({count:fixture.workflowActive?1:0}),findFirst:async()=>({status:'CANCEL_REQUESTED'})}};}
function run(userId='account-a',input=args,signal){return executeAssistantTool(userId,'set_routine_enabled',input,scene,signal,'operation-1','request-1','workflow-1');}
test('productivity read returns scoped current gamification and the bounded 16-week history',async()=>{
 reset();const context={screen:'stats',contextDomains:['productivity']};
 const out=await executeAssistantTool('account-a','get_productivity',{days:112},context);
 assert.equal(out.ok,true);assert.equal(out.result.days,112);assert.equal(out.result.activity[0].date,'2026-12-01');
 assert.deepEqual({xp:out.result.current.xp,coins:out.result.current.coins,streakDays:out.result.current.streakDays,rank:out.result.current.rank},
  {xp:235,coins:12,streakDays:3,rank:'Operator'});
 assert.equal(out.result.current.levelProgress.level,out.result.current.level);
 assert.deepEqual(fixture.productivityQueries[0].where,{userId:'account-a',date:{gte:fixture.productivityQueries[0].where.date.gte,lte:fixture.productivityQueries[0].where.date.lte}});
 assert.deepEqual(fixture.productivityUserQueries,[{where:{id:'account-a'},select:{xp:true,coins:true,streakDays:true}}]);
 assert.equal((await executeAssistantTool('account-a','get_productivity',{days:113},context)).ok,false);
 assert.equal(fixture.productivityQueries.length,1);
 assert.equal((await executeAssistantTool('account-b','get_productivity',{days:7},context)).result.current,null);
 assert.equal(fixture.productivityUserQueries.at(-1).where.id,'account-b');
 reset();const controller=new AbortController();fixture.abortProductivityRead=controller;
 const cancelled=await executeAssistantTool('account-a','get_productivity',{days:16},context,controller.signal);
 assert.equal(cancelled.ok,false);assert.match(cancelled.result.error,/cancelled/i);
 assert.equal(ASSISTANT_CAPABILITIES.find(item=>item.id==='productivity.history.read').tool.parameters.properties.days.maximum,112);
});
test('Fam achievements reuse the account membership boundary and return a read-only cabinet',async()=>{
 reset();fixture.famMembershipRows=[{famId:'fam-1',fam:{name:'Study Fam'}}];fixture.membership={famId:'fam-1'};
 fixture.famAchievements=[{key:'FIRST_1000_POINTS',label:'First 1,000 Points',unlocked:true,unlockedAt:new Date('2026-12-20T00:00:00.000Z')},{key:'SQUAD_OF_FIVE',label:'Squad of Five',unlocked:false,unlockedAt:null}];
 const out=await executeAssistantTool('account-a','get_fam_achievements',{famName:'Study Fam'},{screen:'fam',contextDomains:['fam']});
 assert.equal(out.ok,true);assert.equal(out.result.famName,'Study Fam');assert.equal(out.result.achievements[0].unlockedAt,'2026-12-20T00:00:00.000Z');
 assert.deepEqual(fixture.famListReads[0].where,{userId:'account-a'});assert.deepEqual(fixture.membershipRechecks,[{userId:'account-a',famId:'fam-1'}]);
 assert.deepEqual(fixture.famAchievementReads,['fam-1']);assert.equal(fixture.logs.length,0);assert.equal(fixture.writes.length,0);
 assert.equal(ASSISTANT_CAPABILITIES.find(item=>item.id==='fam.achievements.read').risk,'read');
 reset();fixture.famMembershipRows=[{famId:'fam-1',fam:{name:'Study Fam'}}];
 const ambiguous=await executeAssistantTool('account-a','get_fam_achievements',{}, {screen:'fam',contextDomains:['fam']});
 assert.equal(ambiguous.result.needsClarification,true);assert.deepEqual(ambiguous.result.famOptions,['Study Fam']);assert.equal(fixture.famAchievementReads.length,0);
});
test('Fam activity uses exact account membership, returns only visible fields, and stays read-only',async()=>{
 reset();fixture.famMembershipRows=[{famId:'fam-1',fam:{name:'Study Fam'}}];fixture.membership={famId:'fam-1'};
 fixture.famActivityPage={activities:[{id:'a-1',type:'GOAL_COMPLETED',message:'Goal completed',createdAt:new Date('2026-12-20T00:00:00.000Z'),actor:{username:'private-member',name:'Private Member'}}],hasMore:true,nextCursor:{id:'a-1',createdAt:'2026-12-20T00:00:00.000Z'}};
 const out=await executeAssistantTool('account-a','get_fam_activity',{famName:'Study Fam'},{screen:'fam',contextDomains:['fam']});
 assert.equal(out.ok,true);assert.deepEqual(out.result.activities,[{type:'GOAL_COMPLETED',message:'Goal completed',createdAt:'2026-12-20T00:00:00.000Z'}]);
 assert.equal(Object.hasOwn(out.result.activities[0],'actor'),false);assert.equal(out.result.hasMore,true);assert.equal(out.result.nextCursor,'fam-1~2026-12-20T00:00:00.000Z~a-1');
 assert.deepEqual(fixture.famActivityReads,[{famId:'fam-1',cursor:undefined}]);
 fixture.famActivityPage={activities:[],hasMore:false,nextCursor:null};
 const older=await executeAssistantTool('account-a','get_fam_activity',{famName:'Study Fam',before:out.result.nextCursor},{screen:'fam',contextDomains:['fam']});
 assert.equal(older.ok,true);assert.equal(older.result.hasMore,false);assert.deepEqual(fixture.famActivityReads[1],{famId:'fam-1',cursor:{createdAt:'2026-12-20T00:00:00.000Z',id:'a-1'}});
 fixture.famMembershipRows.push({famId:'fam-2',fam:{name:'Other Fam'}});
 const wrongFam=await executeAssistantTool('account-a','get_fam_activity',{famName:'Other Fam',before:out.result.nextCursor},{screen:'fam',contextDomains:['fam']});
 assert.match(wrongFam.result.error,/different Fam/);assert.equal(fixture.membershipRechecks.length,2);
 assert.deepEqual(fixture.famListReads[0].where,{userId:'account-a'});assert.deepEqual(fixture.membershipRechecks,[{userId:'account-a',famId:'fam-1'},{userId:'account-a',famId:'fam-1'}]);
 assert.equal(fixture.logs.length,0);assert.equal(fixture.writes.length,0);
 assert.equal(ASSISTANT_CAPABILITIES.find(item=>item.id==='fam.activity.read').tool.name,'get_fam_activity');
 assert.equal(ASSISTANT_CAPABILITIES.find(item=>item.id==='fam.activity.read').tool.parameters.properties.before.type,'string');
 const {capabilitiesForDiscoveredContext}=await import('../src/lib/assistant/capabilityRegistry.ts');
 const selected=capabilitiesForDiscoveredContext(ASSISTANT_CAPABILITIES,['fam'],['fam']).map(item=>item.tool.name);
 assert.ok(selected.includes('get_fam_activity'));assert.ok(selected.includes('get_fam_achievements'));assert.ok(selected.includes('get_fam_rank'));
});
test('Fam activity cursor can be consumed by a dependent second page read',async()=>{
 const checked=validateWorkflowPlan({version:1,constraints:{maxSteps:8,validateAllBeforeExecution:true},steps:[
  {id:'first-page',capabilityId:'fam.activity.read',input:{famName:'Study Fam'},dependsOn:[]},
  {id:'older-page',capabilityId:'fam.activity.read',input:{famName:'Study Fam',before:{$result:{stepId:'first-page',path:'nextCursor'}}},dependsOn:['first-page']},
 ]},ASSISTANT_CAPABILITIES);
 assert.equal(checked.valid,true,JSON.stringify(checked));
 const calls=[];
 const outcome=await (await import('../src/lib/assistant/workflowPlan.ts')).executeValidatedWorkflowPlan({plan:checked.plan,execute:async(_step,args)=>{
  calls.push(args);return {ok:true,result:args.before?{hasMore:false,nextCursor:''}:{hasMore:true,nextCursor:'fam-1~2026-12-20T00:00:00.000Z~a-1'}};
 }});
 assert.equal(outcome.status,'COMPLETED');assert.equal(calls[1].before,'fam-1~2026-12-20T00:00:00.000Z~a-1');
});
test('Fam rank reads the selected membership using the shared weighted rank service',async()=>{
 reset();fixture.famMembershipRows=[{famId:'fam-1',fam:{name:'Study Fam'}}];fixture.membership={famId:'fam-1'};
 const out=await executeAssistantTool('account-a','get_fam_rank',{famName:'Study Fam'},{screen:'fam',contextDomains:['fam']});
 assert.equal(out.ok,true);assert.deepEqual(out.result,{famName:'Study Fam',globalRank:{rank:2,totalFams:9,score:71.5}});
 assert.deepEqual(fixture.famRankReads,['fam-1']);assert.deepEqual(fixture.membershipRechecks,[{userId:'account-a',famId:'fam-1'}]);
 assert.equal(ASSISTANT_CAPABILITIES.find(item=>item.id==='fam.rank.read').risk,'read');
});
test('Fam ranking browser is dynamically selected and pages only within the UI scopes',async()=>{
 reset();const context={screen:'fam',contextDomains:['fam']};
 const out=await executeAssistantTool('account-a','get_fam_rankings',{scope:'monthly',limit:20,offset:20},context);
 assert.equal(out.ok,true);assert.deepEqual(out.result,{scope:'monthly',offset:20,limit:20,total:35,rankings:[{famId:'fam-1',name:'Study Fam',score:71.5}]});
 assert.deepEqual(fixture.famRankingsReads,[{scope:'monthly',limit:20,offset:20}]);
 const {capabilitiesForDiscoveredContext}=await import('../src/lib/assistant/capabilityRegistry.ts');
 assert.ok(capabilitiesForDiscoveredContext(ASSISTANT_CAPABILITIES,['fam'],['fam']).some(item=>item.id==='fam.rankings.read'));
 assert.equal((await executeAssistantTool('account-a','get_fam_rankings',{scope:'global',limit:21},context)).ok,false);
 assert.equal((await executeAssistantTool('account-a','get_fam_rankings',{scope:'weekly'},context)).ok,false);
 assert.equal(fixture.famRankingsReads.length,1);
});
test('real executor toggles only the named account-owned routine and records a receipt',async()=>{reset();const out=await run();assert.equal(out.ok,true);assert.equal(out.logId,'receipt-1');assert.equal(out.result.enabled,false);assert.equal(out.result.changed,true);assert.deepEqual(fixture.reads[0].where,{userId:'account-a',normalizedName:'study prep',deletedAt:null});assert.deepEqual(fixture.writes[0],{where:{id:'r',userId:'account-a',version:3,enabled:true,deletedAt:null},data:{enabled:false}});assert.equal(fixture.logs[0].operationFingerprint,assistantOperationFingerprint('set_routine_enabled',args));assert.ok(CONFIRMED_ASSISTANT_ACTION_TOOLS.includes('set_routine_enabled'));assert.ok(ASSISTANT_CAPABILITIES.some(c=>c.id==='assistant.routines.enabled.set'));});
test('routine toggle rejects cross-account, stale CAS and cancellation without a receipt',async()=>{reset();await assert.rejects(run('other'),/No exact/);assert.equal(fixture.writes.length,0);assert.equal(fixture.logs.length,0);reset();fixture.updateCount=0;await assert.rejects(run(),/routine changed/);assert.equal(fixture.logs.length,0);reset();const controller=new AbortController();fixture.abortAfterRead=controller;await assert.rejects(run('account-a',args,controller.signal),/cancelled/);assert.equal(fixture.writes.length,0);assert.equal(fixture.logs.length,0);reset();fixture.workflowActive=false;assert.equal((await run()).ok,false);assert.equal(fixture.writes.length,0);});
test('operation replay returns prior routine receipt; unrecorded toggle never writes',async()=>{reset();fixture.prior={id:'prior',toolName:'set_routine_enabled',operationFingerprint:assistantOperationFingerprint('set_routine_enabled',args),resultJson:{name:'Study prep',enabled:false,version:3,changed:true},undoJson:null};assert.equal((await run()).logId,'prior');assert.equal(fixture.writes.length,0);await assert.rejects(run('account-a',{...args,enabled:true}),/reused with different arguments/);reset();assert.equal((await executeAssistantTool('account-a','set_routine_enabled',args,scene)).ok,false);assert.equal(fixture.writes.length,0);});
test('proactive rule toggle is exact, account-scoped, version-checked and receipt-backed',async()=>{
 reset();const context={screen:'assistant',contextDomains:['settings']},input={name:'study cue',enabled:false};
 const capability=ASSISTANT_CAPABILITIES.find(item=>item.id==='assistant.rules.enabled.set');assert.equal(capability.outputSchemaStatus,'declared');assert.equal(capability.recovery,'receipt-reconcile');assert.equal(capability.outputSchema.properties.enabled.type,'boolean');
 const out=await executeAssistantTool('account-a','set_proactive_rule_enabled',input,context,undefined,'rule-operation','rule-request','rule-workflow');
 assert.equal(out.ok,true);assert.equal(out.logId,'receipt-1');assert.deepEqual(out.result,{name:'Study cue',enabled:false,changed:true,version:5,message:'Saved rule state only; device scheduling and notification delivery are not confirmed.'});
 assert.deepEqual(fixture.proactiveRuleReads[0].where,{userId:'account-a',deletedAt:null});
 assert.deepEqual(fixture.activeDeviceTransactions,['account-a']);
 assert.deepEqual(fixture.proactiveRuleWrites[0],{where:{id:'rule-1',userId:'account-a',version:4,enabled:true,deletedAt:null},data:{enabled:false,version:{increment:1}}});
 assert.equal(fixture.proactiveRules[0].enabled,false);assert.equal(fixture.logs[0].operationFingerprint,assistantOperationFingerprint('set_proactive_rule_enabled',input));
 assert.ok(CONFIRMED_ASSISTANT_ACTION_TOOLS.includes('set_proactive_rule_enabled'));
 fixture.prior={id:'prior-rule',toolName:'set_proactive_rule_enabled',operationFingerprint:assistantOperationFingerprint('set_proactive_rule_enabled',input),resultJson:out.result,undoJson:null};
 const replay=await executeAssistantTool('account-a','set_proactive_rule_enabled',input,context,undefined,'rule-operation','rule-request','rule-workflow');
 assert.equal(replay.logId,'prior-rule');assert.equal(fixture.proactiveRuleWrites.length,1);
});
test('proactive rule creation reuses validated local defaults and records one account-scoped receipt',async()=>{
 reset();
 const args={name:'Weekday morning briefing',triggerType:'DAY_START',triggerTime:'08:00',weekdays:[1,2,3,4,5]};
 const context={screen:'assistant',contextDomains:['settings']};
 const capability=ASSISTANT_CAPABILITIES.find(item=>item.id==='assistant.rules.create');
 assert.ok(capability);assert.equal(capability.outputSchemaStatus,'declared');assert.equal(capability.recovery,'receipt-reconcile');
 const out=await executeAssistantTool('account-a','create_proactive_rule',args,context,undefined,'create-rule-op','create-rule-request','create-rule-workflow');
 assert.equal(out.ok,true);assert.equal(out.logId,'receipt-1');
 assert.deepEqual(out.result,{id:'created-rule',name:'Weekday morning briefing',triggerType:'DAY_START',enabled:true,version:1,
  message:'Saved rule state only; Android schedules notifications when the app reconciles rules. Delivery is not confirmed.'});
 const created=fixture.proactiveRules.find(rule=>rule.id==='created-rule');
 assert.equal(created.userId,'account-a');assert.equal(created.actionType,'NOTIFY');assert.equal(created.timeZone,'UTC');
 assert.equal(created.weekdays,'1,2,3,4,5');assert.equal(created.notificationTitle,'Your day is ready');
 assert.deepEqual(fixture.activeDeviceTransactions,['account-a']);
 assert.equal(fixture.logs[0].operationFingerprint,assistantOperationFingerprint('create_proactive_rule',args));
 assert.ok(CONFIRMED_ASSISTANT_ACTION_TOOLS.includes('create_proactive_rule'));
 const result=out.result;
 fixture.prior={id:'prior-create-rule',toolName:'create_proactive_rule',operationFingerprint:assistantOperationFingerprint('create_proactive_rule',args),resultJson:result,undoJson:null};
 const replay=await executeAssistantTool('account-a','create_proactive_rule',args,context,undefined,'create-rule-op','create-rule-request','create-rule-workflow');
 assert.equal(replay.logId,'prior-create-rule');assert.equal(fixture.proactiveRules.filter(rule=>rule.id==='created-rule').length,1);
});
test('proactive rule creation rejects duplicate names, over-capacity and missing durable workflow',async()=>{
 reset();const context={screen:'assistant',contextDomains:['settings']};
 const args={name:'Study cue',triggerType:'FOCUS_ENDED',triggerTime:null,weekdays:[]};
 await assert.rejects(executeAssistantTool('account-a','create_proactive_rule',args,context,undefined,'op','request','workflow'),/already has that exact name/i);
 assert.equal(fixture.logs.length,0);
 reset();fixture.proactiveRules=Array.from({length:20},(_,index)=>({id:`rule-${index}`,userId:'account-a',name:`Rule ${index}`,enabled:false,version:1,deletedAt:null}));
 await assert.rejects(executeAssistantTool('account-a','create_proactive_rule',{...args,name:'New rule'},context,undefined,'op','request','workflow'),/up to 20 active or disabled rules/i);
 assert.equal(fixture.logs.length,0);
 reset();const unrecorded=await executeAssistantTool('account-a','create_proactive_rule',{...args,name:'Focus reset'},context);
 assert.equal(unrecorded.ok,false);assert.equal(fixture.proactiveRules.length,1);assert.equal(fixture.logs.length,0);
});
test('custom notification rule preview validates the full definition and remains read-only/account-scoped',async()=>{
 reset();const context={screen:'assistant',contextDomains:['settings']};
 const definition={name:'Weekday stretch',triggerType:'DAY_START',notificationTitle:'Stretch break',notificationBody:'Take a short stretch before starting the day.',
  timeZone:'Asia/Kolkata',triggerTime:'07:30',weekdays:[1,2,3,4,5],quietHoursStart:'22:00',quietHoursEnd:'06:00',maxPerDay:1,expiresAt:null};
 const capability=ASSISTANT_CAPABILITIES.find(item=>item.id==='assistant.rules.create.preview');
 assert.ok(capability);assert.equal(capability.policy,'preview');assert.equal(capability.outputSchemaStatus,'declared');assert.equal(capability.recovery,'none');
 const out=await executeAssistantTool('account-a','preview_proactive_rule_create',{definition},context);
 assert.equal(out.ok,true,JSON.stringify(out));assert.deepEqual(out.result.proactiveRuleCreateProposal,{definition});
 assert.deepEqual(fixture.proactiveRuleReads[0].where,{userId:'account-a',deletedAt:null});
 assert.equal(fixture.proactiveRuleWrites.length,0);assert.equal(fixture.logs.length,0);assert.equal(fixture.activeDeviceTransactions.length,0);
 const missing=await executeAssistantTool('account-a','preview_proactive_rule_create',{definition:Object.fromEntries(Object.entries(definition).filter(([key])=>key!=='expiresAt'))},context);
 assert.equal(missing.ok,false);assert.match(missing.result.error,/expiresAt is required/i);
 const invalid=await executeAssistantTool('account-a','preview_proactive_rule_create',{definition:{...definition,triggerTime:'25:00'}},context);
 assert.match(invalid.result.error,/valid local time/i);assert.equal(fixture.proactiveRuleWrites.length,0);
 reset();fixture.proactiveRules=Array.from({length:20},(_,index)=>({id:`rule-${index}`,userId:'account-a',name:`Rule ${index}`,deletedAt:null}));
 const full=await executeAssistantTool('account-a','preview_proactive_rule_create',{definition},context);
 assert.match(full.result.error,/up to 20/);assert.equal(fixture.proactiveRuleWrites.length,0);
 reset();const controller=new AbortController();fixture.abortProactiveRuleRead=controller;
 const cancelled=await executeAssistantTool('account-a','preview_proactive_rule_create',{definition},context,controller.signal);
 assert.equal(cancelled.ok,false);assert.match(cancelled.result.error,/cancelled/i);assert.equal(fixture.proactiveRuleWrites.length,0);
});
test('proactive rule toggle rejects ambiguous, cross-account, cancelled and unrecorded changes',async()=>{
 reset();const context={screen:'assistant',contextDomains:['settings']},input={name:'Study cue',enabled:false};
 fixture.proactiveRules.push({id:'rule-2',userId:'account-a',name:' study  CUE ',enabled:true,version:1,deletedAt:null});
 await assert.rejects(executeAssistantTool('account-a','set_proactive_rule_enabled',input,context,undefined,'op','request','workflow'),/More than one saved rule/);
 assert.equal(fixture.proactiveRuleWrites.length,0);assert.equal(fixture.logs.length,0);
 reset();await assert.rejects(executeAssistantTool('account-b','set_proactive_rule_enabled',input,context,undefined,'op','request','workflow'),/No exact saved rule/);
 assert.deepEqual(fixture.proactiveRuleReads[0].where,{userId:'account-b',deletedAt:null});assert.equal(fixture.proactiveRuleWrites.length,0);
 reset();const controller=new AbortController();fixture.abortProactiveRuleRead=controller;
 await assert.rejects(executeAssistantTool('account-a','set_proactive_rule_enabled',input,context,controller.signal,'op','request','workflow'),/cancelled/i);
 assert.equal(fixture.proactiveRuleWrites.length,0);assert.equal(fixture.logs.length,0);
 reset();assert.equal((await executeAssistantTool('account-a','set_proactive_rule_enabled',input,context)).ok,false);assert.equal(fixture.proactiveRuleWrites.length,0);
});
test('proactive rule intent accepts one explicit named English or Hinglish toggle and rejects compounds',()=>{
 assert.deepEqual(explicitProactiveRuleStateRequest('Disable notification rule “Study cue”.'),{name:'Study cue',enabled:false});
 assert.deepEqual(explicitProactiveRuleStateRequest('Study cue ko chalu kar do'),{name:'Study cue',enabled:true});
 assert.deepEqual(explicitProactiveRuleStateRequest('Study cue को बंद कर दो'),{name:'Study cue',enabled:false});
 assert.equal(proactiveRuleStateMatchesRequest({name:'STUDY CUE',enabled:false},'Disable notification rule “Study cue”.'),true);
 for(const message of ['Disable Study cue and enable Reading cue','If I open focus, disable rule Study cue','disable notification rule','which rules should I disable?']) {
   assert.equal(explicitProactiveRuleStateRequest(message),null,message);
 }
});
test('AI provider change is account-scoped, durable, and preserves cloud consent and other settings',async()=>{
 reset();
 const args={provider:'sarvam'};
 const out=await executeAssistantTool('account-a','set_ai_chat_provider',args,{...scene,contextDomains:['settings']},undefined,'provider-operation','provider-request','provider-workflow');
 assert.equal(out.ok,true);assert.equal(out.result.aiChatProvider,'sarvam');assert.equal(out.result.changed,true);assert.equal(out.result.effectiveOn,'next-assistant-turn');assert.equal(out.result.onlineConsentChanged,false);
 assert.deepEqual(fixture.providerReads,[{userId:'account-a'}]);
 assert.deepEqual(fixture.providerWrites[0].where,{userId:'account-a'});
 assert.deepEqual(fixture.providerWrites[0].update,{aiChatProvider:'sarvam'});
 assert.equal(fixture.providerWrites[0].create.userId,'account-a');
 assert.equal(fixture.logs[0].operationFingerprint,assistantOperationFingerprint('set_ai_chat_provider',args));
 assert.ok(CONFIRMED_ASSISTANT_ACTION_TOOLS.includes('set_ai_chat_provider'));
 assert.ok(ASSISTANT_CAPABILITIES.some(c=>c.id==='assistant.settings.provider.set'));
});
test('AI provider change rejects missing workflow context, wrong data scope, and cancellation before any write',async()=>{
 reset();const args={provider:'sarvam'};
 assert.equal((await executeAssistantTool('account-a','set_ai_chat_provider',args,{...scene,contextDomains:['tasks']},undefined,'id','request','workflow')).ok,false);
 assert.equal((await executeAssistantTool('account-a','set_ai_chat_provider',args,{...scene,contextDomains:['settings']})).ok,false);
 const controller=new AbortController();controller.abort();
 assert.equal((await executeAssistantTool('account-a','set_ai_chat_provider',args,{...scene,contextDomains:['settings']},controller.signal,'id','request','workflow')).ok,false);
 assert.equal(fixture.providerWrites.length,0);assert.equal(fixture.logs.length,0);
});
test('AI provider operation replay returns the saved receipt without repeating the update',async()=>{
 reset();const args={provider:'sarvam'};
 fixture.prior={id:'prior-provider',toolName:'set_ai_chat_provider',operationFingerprint:assistantOperationFingerprint('set_ai_chat_provider',args),resultJson:{aiChatProvider:'sarvam',changed:true,effectiveOn:'next-assistant-turn',onlineConsentChanged:false},undoJson:null};
 const out=await executeAssistantTool('account-a','set_ai_chat_provider',args,{...scene,contextDomains:['settings']},undefined,'provider-operation','provider-request','provider-workflow');
 assert.equal(out.logId,'prior-provider');assert.equal(out.result.aiChatProvider,'sarvam');assert.equal(fixture.providerWrites.length,0);
});
test('real reminder cancellation tool makes no write and returns only a review',async()=>{reset();fixture.reminders=[{id:'r',title:'Read DSA',scheduledAt:new Date('2026-12-28T00:00:00Z'),repeatDays:null,deliveries:[{deviceId:'private',notificationId:2}]}];const out=await executeAssistantTool('account-a','preview_reminder_cancel',{title:'Read DSA'},scene);assert.equal(out.ok,true);assert.deepEqual(fixture.reminderReads,['account-a']);assert.deepEqual(out.result.reminderCancelPreview,{id:'r',title:'Read DSA',scheduledAt:'2026-12-28T00:00:00.000Z',repeatDays:null});assert.equal(fixture.transactions.length,0);assert.equal(fixture.logs.length,0);fixture.reminders.push(fixture.reminders[0]);assert.equal((await executeAssistantTool('account-a','preview_reminder_cancel',{title:'Read DSA'},scene)).ok,false);});
test('workflow cancel reuses the exact account-scoped cancellation service and reports pending device work',async()=>{reset();const out=await executeAssistantTool('account-a','cancel_assistant_workflow',{requestId:'abcdefgh'},scene);assert.equal(out.ok,true);assert.deepEqual(fixture.cancellationCalls,[{userId:'account-a',requestId:'abcdefgh',preventLateStart:false}]);assert.equal(out.result.status,'CANCEL_REQUESTED');assert.equal(out.result.cancellationConfirmed,false);assert.match(out.result.message,/may still finish/);assert.equal(fixture.logs.length,0);});
test('workflow cancel does not reserve unknown IDs or claim missing work was cancelled',async()=>{reset();fixture.cancellationOutcome={found:false,status:null};const out=await executeAssistantTool('account-a','cancel_assistant_workflow',{requestId:'abcdefgh'},scene);assert.equal(out.ok,false);assert.match(out.result.error,/No saved workflow/);assert.equal(fixture.cancellationCalls[0].preventLateStart,false);});
test('workflow cancel rejects the active assistant request ID to prevent self-cancellation',async()=>{reset();const out=await executeAssistantTool('account-a','cancel_assistant_workflow',{requestId:'abcdefgh'},scene,undefined,undefined,'abcdefgh','active-workflow');assert.equal(out.ok,false);assert.match(out.result.error,/cannot cancel its own/);assert.equal(fixture.cancellationCalls.length,0);});
test('workflow resume reuses the approved account-scoped resume service and reports its recorded state',async()=>{reset();const out=await executeAssistantTool('account-a','resume_assistant_workflow',{requestId:'abcdefgh'},scene);assert.equal(out.ok,true);assert.deepEqual(fixture.workflowLookup,[{userId_requestId:{userId:'account-a',requestId:'abcdefgh'}}]);assert.deepEqual(fixture.savedPlanCalls,[{userId:'account-a',id:'workflow-db-id'}]);assert.deepEqual(fixture.resumeCalls,[{userId:'account-a',id:'workflow-db-id',aborted:false}]);assert.equal(out.result.status,'COMMITTED');assert.equal(out.result.resumed,true);});
test('workflow resume refuses other accounts, unapproved plans, device workflows and self-resume',async()=>{reset();fixture.resumeWorkflow=null;assert.equal((await executeAssistantTool('account-a','resume_assistant_workflow',{requestId:'abcdefgh'},scene)).ok,false);assert.equal(fixture.resumeCalls.length,0);reset();fixture.resumeWorkflow.status='WAITING_DEVICE';assert.equal((await executeAssistantTool('account-a','resume_assistant_workflow',{requestId:'abcdefgh'},scene)).result.resumed,false);assert.equal(fixture.resumeCalls.length,0);reset();fixture.savedPlan.plan.steps[0].capabilityId='focus.start';assert.equal((await executeAssistantTool('account-a','resume_assistant_workflow',{requestId:'abcdefgh'},scene)).result.reason,'device_handoff_required');assert.equal(fixture.resumeCalls.length,0);reset();assert.equal((await executeAssistantTool('account-a','resume_assistant_workflow',{requestId:'request-1'},scene,undefined,undefined,'request-1')).ok,false);assert.equal(fixture.workflowLookup.length,0);});
test('task details include bounded recorded rewards under the authenticated account and stay read-only',async()=>{
 reset();
 const day=new Date('2026-12-27T00:00:00Z');
 fixture.taskRows=[{title:'DSA',description:'Graph review',venue:null,type:'DAILY',tier:'A',category:'ACADEMICS',plannedDate:new Date('2026-12-28T00:00:00Z'),scheduledDate:null,plannedStartTime:null,plannedEndTime:null,deadline:null,deadlineTime:null,repeatDays:null,allocatedDuration:25,frequency:1,completedFrequency:1,isCompleted:true,isSkipped:false,version:2,
  rewards:[{id:30n,day,tier:'A',ticks:1,xp:18,coins:2,finished:true},{id:29n,day:new Date('2026-12-26T00:00:00Z'),tier:'A',ticks:1,xp:12,coins:1,finished:true},{id:28n,day:new Date('2026-12-25T00:00:00Z'),tier:'A',ticks:1,xp:9,coins:1,finished:true}],_count:{rewards:33}}];
 const out=await executeAssistantTool('account-a','get_task_details',{title:'DSA',list:'all',status:'all',rewardLimit:2,rewardDay:'2026-12-28T00:00:00.000Z',rewardId:'31'},{screen:'assistant',contextDomains:['tasks']});
 assert.equal(out.ok,true);assert.equal(out.result.task.title,'DSA');
 assert.deepEqual(out.result.rewardHistory,{events:[{id:'30',day:day.toISOString(),tier:'A',ticks:1,xp:18,coins:2,finished:true},{id:'29',day:'2026-12-26T00:00:00.000Z',tier:'A',ticks:1,xp:12,coins:1,finished:true}],totalEvents:33,hasMore:true,nextCursor:{day:'2026-12-26T00:00:00.000Z',id:'29'}});
 assert.equal(fixture.taskReads[0].where.userId,'account-a');assert.equal(fixture.taskReads[0].where.title.equals,'DSA');
 assert.deepEqual(fixture.taskReads[0].select.rewards.where,{OR:[{day:{lt:new Date('2026-12-28T00:00:00.000Z')}},{day:new Date('2026-12-28T00:00:00.000Z'),id:{lt:31n}}]});
 assert.equal(fixture.taskReads[0].select.rewards.take,3);assert.equal(fixture.logs.length,0);
 const reads=fixture.taskReads.length;const partialCursor=await executeAssistantTool('account-a','get_task_details',{title:'DSA',rewardDay:'2026-12-28T00:00:00.000Z'},scene);
 assert.equal(partialCursor.ok,false);assert.equal(fixture.taskReads.length,reads);
});
test('duplicate exact task titles reveal no task or reward details',async()=>{
 reset();
 fixture.taskRows=Array.from({length:2},(_,index)=>({title:'DSA',description:`private-${index}`,venue:null,type:'DAILY',tier:'A',category:'ACADEMICS',plannedDate:new Date(`2026-12-${28-index}T00:00:00Z`),scheduledDate:null,plannedStartTime:null,plannedEndTime:null,deadline:null,deadlineTime:null,repeatDays:null,allocatedDuration:25,frequency:1,completedFrequency:1,isCompleted:true,isSkipped:false,version:2,rewards:[{day:new Date(),tier:'A',ticks:1,xp:99,coins:9,finished:true}],_count:{rewards:1}}));
 const out=await executeAssistantTool('account-a','get_task_details',{title:'DSA'},{screen:'assistant',contextDomains:['tasks']});
 assert.equal(out.ok,true);assert.equal(out.result.found,false);assert.equal(out.result.ambiguous,true);
 assert.equal(Object.hasOwn(out.result,'rewardHistory'),false);assert.equal(JSON.stringify(out.result).includes('private-'),false);
});
test('task detail cancellation discards a completed reward read',async()=>{
 reset();fixture.taskRows=[{title:'DSA',description:null,venue:null,type:'DAILY',tier:'A',category:'ACADEMICS',plannedDate:new Date('2026-12-28T00:00:00Z'),scheduledDate:null,plannedStartTime:null,plannedEndTime:null,deadline:null,deadlineTime:null,repeatDays:null,allocatedDuration:25,frequency:1,completedFrequency:1,isCompleted:true,isSkipped:false,version:2,rewards:[],_count:{rewards:0}}];
 const controller=new AbortController();fixture.abortTaskRead=controller;
 const out=await executeAssistantTool('account-a','get_task_details',{title:'DSA'},{screen:'assistant',contextDomains:['tasks']},controller.signal);
 assert.equal(out.ok,false);assert.match(out.result.error,/cancelled/i);
});
test('routine delete preview only returns an exact account-scoped snapshot and performs no write',async()=>{reset();fixture.routine={id:'routine-1',name:'Study prep',version:3};const out=await executeAssistantTool('account-a','preview_routine_delete',{name:'Study prep'},{screen:'assistant',contextDomains:['routines']});assert.equal(out.ok,true);assert.deepEqual(out.result,{routineDeleteProposal:fixture.routine});assert.deepEqual(fixture.routineReads,[{userId:'account-a',deletedAt:null,normalizedName:'study prep'}]);assert.equal(fixture.logs.length,0);assert.equal(fixture.writes.length,0);});
test('proactive rule deletion only prepares one account-scoped, versioned preview',async()=>{
 reset();const context={screen:'assistant',contextDomains:['settings']};
 const out=await executeAssistantTool('account-a','preview_proactive_rule_delete',{name:'Study cue'},context);
 assert.equal(out.ok,true);assert.deepEqual(out.result.proactiveRuleDeleteProposal,{id:'rule-1',name:'Study cue',version:4});
 assert.deepEqual(fixture.proactiveRuleReads[0],{where:{userId:'account-a',deletedAt:null},take:21,select:{id:true,name:true,version:true}});
 assert.equal(fixture.logs.length,0);assert.equal(fixture.proactiveRuleWrites.length,0);
 fixture.proactiveRules.push({id:'rule-2',userId:'account-a',name:'Study cue',enabled:false,version:1,deletedAt:null});
 const ambiguous=await executeAssistantTool('account-a','preview_proactive_rule_delete',{name:'Study cue'},context);
 assert.equal(ambiguous.ok,true);assert.equal(ambiguous.result.proactiveRuleDeleteProposal,undefined);assert.equal(ambiguous.result.ruleDeleteCandidates.length,2);
 const other=await executeAssistantTool('account-b','preview_proactive_rule_delete',{name:'Study cue'},context);
 assert.equal(other.result.proactiveRuleDeleteProposal,undefined);assert.equal(fixture.proactiveRuleReads.at(-1).where.userId,'account-b');
 const controller=new AbortController();fixture.abortProactiveRuleRead=controller;
 const cancelled=await executeAssistantTool('account-a','preview_proactive_rule_delete',{name:'Study cue'},context,controller.signal);
 assert.equal(cancelled.ok,false);assert.match(cancelled.result.error,/cancelled/i);
});
test('proactive rule update preview validates a full definition and remains read-only/account-scoped',async()=>{
 reset();const definition={triggerType:'DAY_START',notificationTitle:'Morning cue',notificationBody:'Start the day',timeZone:'Asia/Kolkata',triggerTime:'08:00',weekdays:'1,2,3,4,5',quietHoursStart:null,quietHoursEnd:null,maxPerDay:1,expiresAt:null};
 fixture.proactiveRules=[{id:'rule-1',userId:'account-a',name:'Study cue',version:4,deletedAt:null,...definition}];
 const context={screen:'assistant',contextDomains:['settings']};
 const out=await executeAssistantTool('account-a','preview_proactive_rule_update',{name:'Study cue',updates:{triggerTime:'09:00'}},context);
 assert.equal(out.ok,true);assert.equal(out.result.proactiveRuleUpdateProposal.version,4);
 assert.equal(out.result.proactiveRuleUpdateProposal.current.triggerTime,'08:00');assert.equal(out.result.proactiveRuleUpdateProposal.proposed.triggerTime,'09:00');
 assert.deepEqual(fixture.proactiveRuleReads[0].where,{userId:'account-a',deletedAt:null});assert.equal(fixture.proactiveRuleWrites.length,0);assert.equal(fixture.logs.length,0);
 const other=await executeAssistantTool('account-b','preview_proactive_rule_update',{name:'Study cue',updates:{triggerTime:'10:00'}},context);
 assert.equal(other.result.proactiveRuleUpdateProposal,undefined);assert.equal(fixture.proactiveRuleReads.at(-1).where.userId,'account-b');
 const invalid=await executeAssistantTool('account-a','preview_proactive_rule_update',{name:'Study cue',updates:{maxPerDay:8}},context);
 assert.equal(invalid.result.proactiveRuleUpdateProposal,undefined);assert.equal(fixture.proactiveRuleWrites.length,0);
 fixture.proactiveRules.push({...fixture.proactiveRules[0],id:'rule-2'});
 const ambiguous=await executeAssistantTool('account-a','preview_proactive_rule_update',{name:'Study cue',updates:{triggerTime:'10:00'}},context);
 assert.equal(ambiguous.result.proactiveRuleUpdateProposal,undefined);assert.equal(ambiguous.result.ruleUpdateCandidates.length,2);
 fixture.proactiveRules.pop();const controller=new AbortController();fixture.abortProactiveRuleRead=controller;
 const cancelled=await executeAssistantTool('account-a','preview_proactive_rule_update',{name:'Study cue',updates:{triggerTime:'10:00'}},context,controller.signal);
 assert.equal(cancelled.ok,false);assert.match(cancelled.result.error,/cancelled/i);assert.equal(fixture.proactiveRuleWrites.length,0);
});
test('routine update preview validates the replacement against the real registry without writing',async()=>{
 reset();
 fixture.routine={id:'routine-1',name:'Study prep',version:3,stepsJson:[{capabilityId:'productivity.history.read',input:{days:7}}]};
 const out=await executeAssistantTool('account-a','preview_routine_update',{name:'Study prep',newName:'Study review'},scene);
 assert.equal(out.ok,true);
 assert.equal(out.result.routineUpdateProposal.currentVersion,3);
 assert.equal(out.result.routineUpdateProposal.currentName,'Study prep');
 assert.equal(out.result.routineUpdateProposal.name,'Study review');
 assert.deepEqual(out.result.routineUpdateProposal.steps,fixture.routine.stepsJson);
 assert.deepEqual(fixture.routineReads,[{userId:'account-a',deletedAt:null,normalizedName:'study prep'}]);
 assert.equal(fixture.transactions.length,0);assert.equal(fixture.writes.length,0);assert.equal(fixture.logs.length,0);
 const invalid=await executeAssistantTool('account-a','preview_routine_update',{name:'Study prep',steps:[{capabilityId:'nonexistent',input:{}}]},scene);
 assert.equal(invalid.ok,false);assert.equal(fixture.writes.length,0);
 const missing=await executeAssistantTool('account-a','preview_routine_update',{name:'Study prep'},scene);
 assert.equal(missing.ok,false);
 fixture.routine=null;
 const absent=await executeAssistantTool('account-b','preview_routine_update',{name:'Study prep',newName:'Study review'},scene);
 assert.equal(absent.result.routineUpdateProposal,undefined);
 assert.equal(fixture.routineReads.at(-1).userId,'account-b');assert.equal(fixture.writes.length,0);
});

test('routine previews discard results when cancellation occurs during account-scoped lookup',async()=>{
 for(const tool of ['preview_routine_delete','preview_routine_update']){
  reset();const controller=new AbortController();fixture.abortRoutineRead=controller;
  fixture.routine={id:'r',name:'Study prep',version:3,stepsJson:[{capabilityId:'productivity.history.read',input:{days:7}}]};
  const out=await executeAssistantTool('account-a',tool,{name:'Study prep',...(tool==='preview_routine_update'?{newName:'Study review'}:{})},scene,controller.signal);
  assert.equal(out.ok,false);assert.match(out.result.error,/cancelled/);assert.equal(fixture.writes.length,0);
  fixture.abortRoutineRead=null;
 }
});

test('Fam leave proposals use current membership, reject owners and never mutate',async()=>{
 reset();fixture.famReads=[];fixture.membership={role:'MEMBER',fam:{id:'fam-1',name:'Study group',ownerId:'other'}};
 const out=await executeAssistantTool('account-a','propose_fam_leave',{famId:'fam-1'},{screen:'assistant',contextDomains:['fam']});
 assert.equal(out.ok,true);assert.deepEqual(out.result.famLeaveProposal,{famId:'fam-1',famName:'Study group'});
 assert.deepEqual(fixture.famReads[0].where,{userId:'account-a',famId:'fam-1'});assert.equal(fixture.transactions.length,0);assert.equal(fixture.writes.length,0);
 for(const membership of [null,{role:'OWNER',fam:{id:'fam-1',name:'Study',ownerId:'account-a'}},{role:'MEMBER',fam:{id:'fam-1',name:'Study',ownerId:'account-a'}}]){
  fixture.membership=membership;assert.equal((await executeAssistantTool('account-a','propose_fam_leave',{famId:'fam-1'},{screen:'assistant',contextDomains:['fam']})).ok,false);
 }
 fixture.membership={role:'MEMBER',fam:{id:'fam-1',name:'Study',ownerId:'other'}};
 const controller=new AbortController();fixture.abortFamRead=controller;
 assert.equal((await executeAssistantTool('account-a','propose_fam_leave',{famId:'fam-1'},{screen:'assistant',contextDomains:['fam']},controller.signal)).ok,false);
 fixture.abortFamRead=null;
});

test('member removal preview enforces role hierarchy and never writes',async()=>{
 reset();fixture.famReads=[];
 let role='ADMIN';let targetRole='MEMBER';
 fixture.membership=q=>q.where.userId==='account-a'?{role,fam:{id:'fam-1',name:'Study',ownerId:'owner'}}:{role:targetRole,user:{username:'student',name:'Student'}};
 const run=memberId=>executeAssistantTool('account-a','propose_fam_member_removal',{famId:'fam-1',memberId},{screen:'assistant',contextDomains:['fam']});
 assert.equal((await run('target')).result.famMemberRemovalProposal.memberName,'@student');
 assert.equal((await run('account-a')).ok,false);
 assert.equal((await run('owner')).ok,false);
 targetRole='ADMIN';assert.equal((await run('target')).ok,false);
 role='OWNER';assert.equal((await run('target')).ok,true);
 role='MEMBER';assert.equal((await run('target')).ok,false);
 assert.equal(fixture.writes.length,0);assert.equal(fixture.transactions.length,0);
});

test('targeted invitation reads and response proposals remain account scoped and read only',async()=>{
 reset();fixture.inviteReads=[];fixture.famReads=[];fixture.invites=Array.from({length:21},(_,i)=>({id:`i-${i}`,fam:{id:'f',name:'Study'},expiresAt:new Date('2099-01-01')}));
 const scene={screen:'assistant',contextDomains:['fam']};
 const listed=await executeAssistantTool('account-a','list_fam_invitations',{},scene);
 assert.equal(listed.result.invitations.length,20);assert.equal(listed.result.mayBeTruncated,true);assert.equal(fixture.inviteReads[0].where.invitedUserId,'account-a');
 fixture.invite={...fixture.invites[0],invitedById:'issuer'};fixture.membership={role:'ADMIN'};
 const proposed=await executeAssistantTool('account-a','propose_fam_invitation_response',{inviteId:'i-0',action:'decline'},scene);
 assert.equal(proposed.result.famInvitationResponseProposal.action,'decline');assert.equal(fixture.inviteReads.at(-1).where.invitedUserId,'account-a');
 fixture.membership={role:'MEMBER'};assert.equal((await executeAssistantTool('account-a','propose_fam_invitation_response',{inviteId:'i-0',action:'accept'},scene)).ok,false);
 assert.equal(fixture.writes.length,0);assert.equal(fixture.transactions.length,0);
});

test('Fam deletion preview requires both owner role and authoritative ownership and never writes',async()=>{
 reset();fixture.famReads=[];const scene={screen:'assistant',contextDomains:['fam']};
 const run=()=>executeAssistantTool('account-a','propose_fam_delete',{famId:'f'},scene);
 for(const membership of [null,{role:'ADMIN',fam:{id:'f',name:'Study',ownerId:'account-a'}},{role:'OWNER',fam:{id:'f',name:'Study',ownerId:'other'}}]){
  fixture.membership=membership;assert.equal((await run()).ok,false);
 }
 fixture.membership={role:'OWNER',fam:{id:'f',name:'Study',ownerId:'account-a'}};
 assert.deepEqual((await run()).result.famDeleteProposal,{famId:'f',famName:'Study'});
 assert.equal(fixture.famReads.at(-1).where.userId,'account-a');assert.equal(fixture.writes.length,0);assert.equal(fixture.transactions.length,0);
});

test('Fam creation preview reports the current cost without creating or charging',async()=>{
 reset();fixture.famCountReads=[];fixture.ownedCount=0;
 const run=()=>executeAssistantTool('account-a','propose_fam_create',{name:'Study group'},{screen:'assistant',contextDomains:['fam']});
 assert.deepEqual((await run()).result.famCreateProposal,{name:'Study group',expectedCost:0});
 fixture.ownedCount=3;assert.equal((await run()).result.famCreateProposal.expectedCost,250);
 assert.deepEqual(fixture.famCountReads[0],{where:{ownerId:'account-a'}});assert.equal(fixture.writes.length,0);assert.equal(fixture.transactions.length,0);
});

test('availability proposal edits only selected weekdays without writing',async()=>{
 reset();fixture.availabilityReads=[];fixture.profile={version:1,timeZone:'UTC',weeklyWindows:[{days:[1,2],start:'09:00',end:'10:00'}],dateOverrides:[]};
 const out=await executeAssistantTool('account-a','propose_availability_days',{days:[1],windows:[{start:'11:00',end:'12:00'}]},{screen:'assistant',contextDomains:['schedule']});
 assert.equal(out.ok,true);assert.deepEqual(out.result.availabilityDaysProposal.profile.weeklyWindows[0].days,[2]);assert.equal(fixture.availabilityReads[0].where.userId,'account-a');
 assert.equal(fixture.writes.length,0);assert.equal(fixture.transactions.length,0);
});
test('Fam creation rejects a blank name before reading account data',async()=>{
 reset();fixture.famCountReads=[];fixture.ownedCount=0;
 const out=await executeAssistantTool('account-a','propose_fam_create',{name:'   '},{screen:'assistant',contextDomains:['fam']});
 assert.equal(out.ok,false);assert.equal(fixture.famCountReads.length,0);assert.equal(fixture.transactions.length,0);
});

test('availability proposal preserves account profile exceptions and discards cancelled reads',async()=>{
 reset();fixture.availabilityReads=[];fixture.profile={version:1,timeZone:'Asia/Kolkata',weeklyWindows:[{days:[1,2],start:'09:00',end:'10:00'}],dateOverrides:[{date:'2099-01-01',windows:[]}]};
 const args={days:[1],windows:[{start:'11:00',end:'12:00'}]},scene={screen:'assistant',contextDomains:['schedule']};
 const result=await executeAssistantTool('account-a','propose_availability_days',args,scene);
 assert.equal(result.ok,true);assert.equal(result.result.availabilityDaysProposal.profile.timeZone,'Asia/Kolkata');assert.deepEqual(result.result.availabilityDaysProposal.profile.dateOverrides,fixture.profile.dateOverrides);
 const controller=new AbortController();fixture.abortAvailabilityRead=controller;
 const cancelled=await executeAssistantTool('account-a','propose_availability_days',args,scene,controller.signal);assert.equal(cancelled.ok,false);assert.match(cancelled.result.error,/cancelled/);assert.equal(fixture.writes.length,0);
 fixture.abortAvailabilityRead=null;
});

test('availability proposal handles pre-cancellation and read failure without exposing database errors',async()=>{
 reset();fixture.availabilityReads=[];fixture.profile=null;const scene={screen:'assistant',contextDomains:['schedule']},args={days:[1],windows:[]};
 const controller=new AbortController();controller.abort();const cancelled=await executeAssistantTool('account-a','propose_availability_days',args,scene,controller.signal);
 assert.equal(cancelled.ok,false);assert.equal(fixture.availabilityReads.length,0);
 fixture.failAvailabilityRead=true;const failed=await executeAssistantTool('account-a','propose_availability_days',args,scene);
 assert.equal(failed.ok,false);assert.match(failed.result.error,/could not be read/);assert.doesNotMatch(failed.result.error,/private database/);assert.equal(fixture.writes.length,0);
 fixture.failAvailabilityRead=false;
});

test('availability profile preview reads the account baseline and never writes before confirmation',async()=>{
 reset();fixture.availabilityReads=[];fixture.profile={version:1,timeZone:'UTC',weeklyWindows:[{days:[1],start:'09:00',end:'12:00'}],dateOverrides:[]};
 const context={screen:'assistant',contextDomains:['schedule'],timeZone:'UTC'};
 const out=await executeAssistantTool('account-a','propose_availability_profile_update',{updates:{timeZone:'Asia/Kolkata',dateOverrides:[{date:'2026-12-31',windows:[]}]}},context);
 assert.equal(out.ok,true);assert.deepEqual(out.result.availabilityProfileProposal.expectedProfile,fixture.profile);
 assert.equal(out.result.availabilityProfileProposal.proposedProfile.timeZone,'Asia/Kolkata');
 assert.deepEqual(fixture.availabilityReads[0],{where:{userId:'account-a'},select:{availabilityProfile:true}});
 assert.equal(fixture.writes.length,0);assert.equal(fixture.logs.length,0);
 const invalid=await executeAssistantTool('account-a','propose_availability_profile_update',{updates:{timeZone:'not a timezone'}},context);
 assert.equal(invalid.result.availabilityProfileProposal,undefined);assert.equal(fixture.writes.length,0);
 const controller=new AbortController();controller.abort();
 const cancelled=await executeAssistantTool('account-a','propose_availability_profile_update',{updates:{timeZone:'Asia/Kolkata'}},context,controller.signal);
 assert.equal(cancelled.ok,false);assert.equal(fixture.writes.length,0);
});

test('reply autoplay updates only the account setting and records a durable replay-safe receipt',async()=>{
 reset();const args={enabled:true};const context={...scene,contextDomains:['settings']};
 const out=await executeAssistantTool('account-a','set_reply_autoplay',args,context,undefined,'op','request','workflow');
 assert.equal(out.ok,true);assert.deepEqual(out.result,{autoPlayAssistantReplies:true,changed:true,effectiveOn:'next-assistant-turn'});
 assert.equal(fixture.aiChatProvider,'openrouter');assert.deepEqual(fixture.providerWrites[0].where,{userId:'account-a'});
 assert.deepEqual(fixture.providerWrites[0].update,{autoPlayAssistantReplies:true});assert.equal(fixture.logs[0].operationFingerprint,assistantOperationFingerprint('set_reply_autoplay',args));
 fixture.prior={id:'existing',toolName:'set_reply_autoplay',operationFingerprint:assistantOperationFingerprint('set_reply_autoplay',args),resultJson:out.result,undoJson:null};
 const replay=await executeAssistantTool('account-a','set_reply_autoplay',args,context,undefined,'op','request','workflow');assert.equal(replay.logId,'existing');assert.equal(fixture.providerWrites.length,1);
 reset();const controller=new AbortController();controller.abort();
 for(const result of [await executeAssistantTool('account-a','set_reply_autoplay',args,context),await executeAssistantTool('account-a','set_reply_autoplay',args,scene,undefined,'op','request','workflow'),await executeAssistantTool('account-a','set_reply_autoplay',args,context,controller.signal,'op','request','workflow')])assert.equal(result.ok,false);
 assert.equal(fixture.providerWrites.length,0);assert.equal(fixture.logs.length,0);
});
