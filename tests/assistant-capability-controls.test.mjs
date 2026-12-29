import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
registerHooks({resolve(s,c,n){if(s.startsWith('.')&&!s.endsWith('.ts')&&c.parentURL?.startsWith('file:')&&existsSync(fileURLToPath(new URL(`${s}.ts`,c.parentURL))))return n(`${s}.ts`,c);return n(s,c);}});
const {explicitRoutineStateRequest,routineStateMatchesRequest,explicitRoutineDeleteRequest,routineDeleteMatchesRequest,explicitProactiveRuleDeleteRequest,proactiveRuleDeleteMatchesRequest,explicitProactiveRuleUpdateRequest,proactiveRuleUpdateMatchesRequest,updateRoutineEnabledState}=await import('../src/lib/assistant/capabilityControls.ts');
const {reminderCancelPreview,matchesReminderCancelPreview}=await import('../src/lib/assistant/reminderCancelPreview.ts');
const {readAssistantSettings,readSavedPreferences,readRoutineHistory,readRoutineDetails}=await import('../src/lib/assistant/capabilityReads.ts');
const {registerAssistantCapabilities,capabilitiesForDiscoveredContext}=await import('../src/lib/assistant/capabilityRegistry.ts');
const {routineCapabilities}=await import('../src/lib/assistant/routinePolicy.ts');
const {validateWorkflowPlan}=await import('../src/lib/assistant/workflowPlan.ts');
const {decodeOnlineAssistantReply}=await import('../src/lib/assistant/onlineReply.ts');
const {assistantContextDomains}=await import('../src/lib/assistant/contextPolicy.ts');
const now=new Date('2026-12-27T00:00:00.000Z');
test('routine state must bind exact title and direction to one current standalone explicit request',()=>{
 assert.deepEqual(explicitRoutineStateRequest('Please disable my routine Morning reset.'),{name:'Morning reset',enabled:false});
 assert.equal(routineStateMatchesRequest({name:'Morning Reset',enabled:false},'disable routine Morning reset'),true);
 assert.equal(routineStateMatchesRequest({name:'Other',enabled:false},'disable routine Morning reset'),false);
 assert.equal(routineStateMatchesRequest({name:'Morning reset',enabled:true},'disable routine Morning reset'),false);
 assert.deepEqual(explicitRoutineStateRequest('routine Study prep ko band kar do'),{name:'Study prep',enabled:false});
 assert.deepEqual(explicitRoutineStateRequest('मेरी Study prep routine चालू कर दो'),{name:'Study prep',enabled:true});
 assert.deepEqual(explicitRoutineStateRequest('रूटीन Study prep को बंद कर दो'),{name:'Study prep',enabled:false});
 for(const text of ['disable routine it','disable routine Morning and create a task','do not disable routine Morning','disable routine Morning after Focus','if I finish disable routine Morning','disable all routines','disable routine Morning?','disable routine Morning; run another','routine Study prep ko band kar do aur routine Focus ko chalu kar do','अगर Study prep routine बंद कर दो'])assert.equal(explicitRoutineStateRequest(text),null,text);
});
test('routine deletion preview is exact, standalone, multilingual and never authorizes a write by itself',()=>{
 assert.deepEqual(explicitRoutineDeleteRequest('Delete my routine Morning reset.'),{name:'Morning reset'});
 assert.deepEqual(explicitRoutineDeleteRequest('routine Study prep ko delete kar do'),{name:'Study prep'});
 assert.deepEqual(explicitRoutineDeleteRequest('मेरी Study prep routine हटा कर दो'),{name:'Study prep'});
 assert.deepEqual(explicitRoutineDeleteRequest('रूटीन Study prep को हटा कर दो'),{name:'Study prep'});
 assert.ok(assistantContextDomains(['रूटीन Study prep को हटा कर दो']).includes('routines'));
 assert.equal(routineDeleteMatchesRequest({name:'Morning Reset'},'delete routine Morning reset'),true);
 assert.equal(routineDeleteMatchesRequest({name:'Other'},'delete routine Morning reset'),false);
 for(const text of ['delete routine it','delete all routines','do not delete routine Morning','delete routine Morning and create a task','delete routine Morning after Focus','if I finish delete routine Morning','routine Morning ko delete kar do aur routine Focus ko delete kar do']) assert.equal(explicitRoutineDeleteRequest(text),null,text);
});
test('proactive-rule deletion is exact, standalone, multilingual and only authorizes a preview',()=>{
 assert.deepEqual(explicitProactiveRuleDeleteRequest('Delete notification rule Study cue.'),{name:'Study cue'});
 assert.deepEqual(explicitProactiveRuleDeleteRequest('Remove assistant rule named Focus end.'),{name:'Focus end'});
 assert.deepEqual(explicitProactiveRuleDeleteRequest('Study cue rule ko delete kar do'),{name:'Study cue'});
 assert.deepEqual(explicitProactiveRuleDeleteRequest('नियम Study cue को हटा कर दो'),{name:'Study cue'});
 assert.equal(proactiveRuleDeleteMatchesRequest({name:'Study cue'},'delete notification rule Study cue'),true);
 assert.equal(proactiveRuleDeleteMatchesRequest({name:'Other'},'delete notification rule Study cue'),false);
 for(const text of ['delete rule it','delete all rules','do not delete rule Study cue','delete rule Study cue and create task','delete rule Study cue after Focus','if I finish delete rule Study cue','delete rule Study cue or Focus cue'])assert.equal(explicitProactiveRuleDeleteRequest(text),null,text);
});
test('proactive-rule edit preview binds a quoted exact rule name and proposed updates',()=>{
 assert.deepEqual(explicitProactiveRuleUpdateRequest('Update notification rule "Morning cue" to 8 AM.'),{name:'Morning cue'});
 assert.deepEqual(explicitProactiveRuleUpdateRequest('"Morning cue" ko update kar do time 8 AM.'),{name:'Morning cue'});
 assert.deepEqual(explicitProactiveRuleUpdateRequest('नियम "Morning cue" को अपडेट कर दो समय 8 AM.'),{name:'Morning cue'});
 assert.equal(proactiveRuleUpdateMatchesRequest({name:'Morning cue',updates:{triggerTime:'08:00'}},'Update notification rule "Morning cue" to 8 AM.'),true);
 assert.equal(proactiveRuleUpdateMatchesRequest({name:'Other',updates:{triggerTime:'08:00'}},'Update notification rule "Morning cue" to 8 AM.'),false);
 assert.equal(proactiveRuleUpdateMatchesRequest({name:'Morning cue',updates:{}},'Update notification rule "Morning cue" to 8 AM.'),false);
 for(const text of ['update notification rule "Morning cue" to 8 AM and create a task','change rule "Morning cue" after Focus']) assert.equal(explicitProactiveRuleUpdateRequest(text),null,text);
});
test('online decoding preserves a typed rule deletion preview without claiming removal',()=>{
 const reply=decodeOnlineAssistantReply(true,200,{reply:'I found the saved notification rule.',toolResults:[{tool:'preview_proactive_rule_delete',ok:true,result:{proactiveRuleDeleteProposal:{id:'rule-1',name:'Study cue',version:4}}}]});
 assert.deepEqual(reply.proactiveRuleDelete,{id:'rule-1',name:'Study cue',version:4});
 assert.equal(reply.mutations.length,0);assert.equal(reply.receipts.length,0);
});
test('online decoding preserves a versioned rule update preview without claiming a save',()=>{
 const definition={name:'Morning cue',triggerType:'DAY_START',notificationTitle:'Morning',notificationBody:'Begin',timeZone:'Asia/Kolkata',triggerTime:'08:00',weekdays:[1,2,3,4,5],quietHoursStart:null,quietHoursEnd:null,maxPerDay:1,expiresAt:null};
 const reply=decodeOnlineAssistantReply(true,200,{reply:'Review the changes.',toolResults:[{tool:'preview_proactive_rule_update',ok:true,result:{proactiveRuleUpdateProposal:{id:'rule-1',name:'Morning cue',version:4,current:definition,proposed:{...definition,triggerTime:'09:00'}}}}]});
 assert.deepEqual(reply.proactiveRuleUpdate,{id:'rule-1',name:'Morning cue',version:4,current:definition,proposed:{...definition,triggerTime:'09:00'}});
 assert.equal(reply.mutations.length,0);assert.equal(reply.receipts.length,0);
});
test('online decoding preserves only a complete validated custom rule preview',()=>{
 const definition={name:'Weekday stretch',triggerType:'DAY_START',notificationTitle:'Stretch break',notificationBody:'Take a short stretch before starting the day.',
  timeZone:'Asia/Kolkata',triggerTime:'07:30',weekdays:[1,2,3,4,5],quietHoursStart:'22:00',quietHoursEnd:'06:00',maxPerDay:1,expiresAt:null};
 const reply=decodeOnlineAssistantReply(true,200,{reply:'Review the proposed rule.',toolResults:[{tool:'preview_proactive_rule_create',ok:true,result:{proactiveRuleCreateProposal:{definition}}}]});
 assert.deepEqual(reply.proactiveRuleCreate,{definition});assert.deepEqual(reply.mutations,[]);assert.deepEqual(reply.receipts,[]);
 assert.equal(decodeOnlineAssistantReply(true,200,{reply:'Nothing saved.',toolResults:[{tool:'preview_proactive_rule_create',ok:true,result:{proactiveRuleCreateProposal:{definition:{...definition,triggerTime:'25:00'}}}}]}).proactiveRuleCreate,undefined);
 assert.equal(decodeOnlineAssistantReply(true,200,{reply:'No result.',toolResults:[{tool:'preview_proactive_rule_create',ok:false,result:{proactiveRuleCreateProposal:{definition}}}]}).proactiveRuleCreate,undefined);
});
test('routine toggle CAS includes exact account/version/old enabled status and changes only enabled',async()=>{
 const client={assistantRoutine:{updateMany:async query=>{assert.deepEqual(query,{where:{id:'r',userId:'u',version:4,enabled:true,deletedAt:null},data:{enabled:false}});return {count:1};}}};
 assert.equal((await updateRoutineEnabledState(client,'u',{id:'r',version:4,enabled:true},false)).count,1);
});
test('reminder review requires one untruncated exact active title, excludes device data and detects stale schedule',()=>{
 const row={id:'rem',title:'Read DSA',scheduledAt:now,repeatDays:'1,3',deliveries:[{deviceId:'secret-device',notificationId:123}]};
 const review=reminderCancelPreview([row],'read dsa');assert.deepEqual(review,{id:'rem',title:'Read DSA',scheduledAt:now.toISOString(),repeatDays:'1,3'});
 assert.equal(matchesReminderCancelPreview(review,review),true);assert.equal(matchesReminderCancelPreview({...review,scheduledAt:'later'},review),false);assert.equal(matchesReminderCancelPreview({...review,id:'other'},review),false);assert.equal(matchesReminderCancelPreview({...review,repeatDays:null},review),false);
 assert.equal(reminderCancelPreview([row,row],'Read DSA'),null);assert.equal(reminderCancelPreview([row],'DSA'),null);assert.equal(reminderCancelPreview(Array(100).fill(row),'Read DSA'),null);
 const output=decodeOnlineAssistantReply(true,200,{reply:'Review first.',toolResults:[{tool:'preview_reminder_cancel',ok:true,result:{reminderCancelPreview:{...review,deviceId:'untrusted'}}}]});assert.deepEqual(output.reminderCancel,review);assert.deepEqual(output.mutations,[]);assert.deepEqual(output.receipts,[]);
 assert.equal(decodeOnlineAssistantReply(true,200,{reply:'Review',toolResults:[{tool:'get_scene',ok:true,result:{reminderCancelPreview:review}}]}).reminderCancel,undefined);
 assert.equal(decodeOnlineAssistantReply(true,200,{reply:'Review',toolResults:[{tool:'preview_reminder_cancel',ok:false,result:{reminderCancelPreview:review}}]}).reminderCancel,undefined);
});
test('settings projection exposes status only and preserves safe defaults',async()=>{
 const out=await readAssistantSettings({assistantSettings:{findUnique:async({where,select})=>{assert.deepEqual(where,{userId:'u'});assert.deepEqual(Object.keys(select).sort(),['aiChatProvider','autoPlayAssistantReplies','memoryAutoVersion','memoryEnabled','onlineEnabled','sessionSyncEnabled'].sort());return {aiChatProvider:'sarvam',memoryEnabled:true,memoryAutoVersion:'private-version',onlineEnabled:true,sessionSyncEnabled:true,autoPlayAssistantReplies:false,apiKey:'secret'};}}},'u');
 assert.equal(out.memoryMode,'automatic');assert.equal(out.aiChatProvider,'sarvam');assert.doesNotMatch(JSON.stringify(out),/private-version|secret|apiKey/);const def=await readAssistantSettings({assistantSettings:{findUnique:async()=>null}},'u');assert.equal(def.aiChatProvider,'openrouter');assert.equal(def.onlineEnabled,false);assert.equal(def.memoryMode,'off');
 assert.deepEqual(assistantContextDomains(['Show my assistant settings']),['settings']);
});
test('memory read is account bound, excludes unsafe values and stops on revocation',async()=>{
 const settings={memoryEnabled:true,updatedAt:now};let reads=0;const client={assistantSettings:{findUnique:async({where})=>{assert.equal(where.userId,'u');return settings;}},assistantMemory:{findMany:async query=>{reads++;assert.equal(query.where.userId,'u');assert.equal(query.where.kind,'preference');assert.deepEqual(query.select,{content:true,scope:true});return [{content:'I prefer short answers',scope:'communication'},{content:'password = secret',scope:'general'},{content:'other',scope:'invalid'}];}}};
 assert.deepEqual(await readSavedPreferences(client,'u'),{enabled:true,preferences:[{content:'I prefer short answers',scope:'communication'}],mayBeTruncated:true});
 settings.memoryEnabled=false;assert.deepEqual(await readSavedPreferences(client,'u'),{enabled:false,preferences:[],mayBeTruncated:false});assert.equal(reads,1);
 settings.memoryEnabled=true;const previous=client.assistantMemory.findMany;client.assistantMemory.findMany=async q=>{const rows=await previous(q);settings.memoryEnabled=false;return rows;};await assert.rejects(readSavedPreferences(client,'u'),/consent changed/);
});
test('routine inspection and history do not run disabled routines or expose internal run data',async()=>{
 const caps=routineCapabilities(registerAssistantCapabilities([{name:'get_productivity',description:'Read productivity',parameters:{type:'object',required:['days'],properties:{days:{type:'integer',minimum:1,maximum:30}}}}]));
 const detail=await readRoutineDetails({assistantRoutine:{findFirst:async query=>{assert.deepEqual(query.where,{userId:'u',normalizedName:'study prep',deletedAt:null});return {name:'Study prep',enabled:false,version:2,stepsJson:[{capabilityId:'productivity.history.read',input:{days:7}}]};}}},'u','Study prep',caps);
 assert.equal(detail.enabled,false);assert.equal(detail.definitionValid,true);assert.equal(detail.steps.length,1);assert.equal(detail.routineRunProposal,undefined);
 const record={routineName:'Study prep',routineVersion:2,status:'FAILED',createdAt:now,completedAt:null,resultsJson:'private'};
 const history=await readRoutineHistory({assistantRoutineRun:{findMany:async query=>{assert.equal(query.where.userId,'u');assert.equal(query.where.routineName.equals,'Study prep');assert.equal(query.take,2);assert.equal(query.select.resultsJson,undefined);return [record,record];}}},'u','Study prep',1);
 assert.deepEqual(history.runs,[{name:'Study prep',version:2,status:'FAILED',createdAt:now.toISOString(),completedAt:null}]);assert.equal(history.mayBeTruncated,true);
});
test('discovery cannot grant routine toggles or cancellation reviews; mixed plan rejects before dispatch',()=>{
 const capabilities=registerAssistantCapabilities([
 {name:'get_assistant_settings',description:'Settings',parameters:{type:'object',properties:{}}},
 {name:'set_routine_enabled',description:'Toggle',parameters:{type:'object',required:['name','enabled'],properties:{name:{type:'string'},enabled:{type:'boolean'}}}},
 {name:'preview_routine_delete',description:'Preview deletion',parameters:{type:'object',required:['name'],properties:{name:{type:'string'}}}},
 {name:'preview_reminder_cancel',description:'Review',parameters:{type:'object',required:['title'],properties:{title:{type:'string'}}}},
 ]);
 assert.deepEqual(capabilitiesForDiscoveredContext(capabilities,[],['settings','routines','reminders']).map(c=>c.tool.name),['get_assistant_settings']);
 for (const [capabilityId,input] of [['assistant.routines.enabled.set',{name:'Test',enabled:false}],['assistant.routines.delete.preview',{name:'Test'}],['assistant.reminders.cancel.preview',{title:'Test'}]]) {
  const p={version:1,constraints:{maxSteps:8,validateAllBeforeExecution:true},steps:[{id:'review',capabilityId,input,dependsOn:[]}]};assert.equal(validateWorkflowPlan(p,capabilities).valid,true);p.steps.push({id:'read',capabilityId:'assistant.settings.read',input:{},dependsOn:[]});assert.equal(validateWorkflowPlan(p,capabilities).valid,false);
 }
});
test('routine deletion preview cannot be placed in a compound workflow',()=>{
 const capabilities=registerAssistantCapabilities([
  {name:'preview_routine_delete',description:'Preview routine deletion',parameters:{type:'object',required:['name'],properties:{name:{type:'string'}}}},
  {name:'get_assistant_settings',description:'Read settings',parameters:{type:'object',properties:{}}},
 ]);
 const plan={version:1,constraints:{maxSteps:8,validateAllBeforeExecution:true},steps:[
  {id:'delete-review',capabilityId:'assistant.routines.delete.preview',input:{name:'Study'},dependsOn:[]},
  {id:'settings',capabilityId:'assistant.settings.read',input:{},dependsOn:[]},
 ]};
 assert.equal(validateWorkflowPlan(plan,capabilities).valid,false);
});
test('online decoder exposes routine deletion only from a successful bounded preview result',()=>{
 const proposal={id:'routine-1',name:'Study prep',version:3};
 const decoded=decodeOnlineAssistantReply(true,200,{reply:'Review deletion.',toolResults:[{tool:'preview_routine_delete',ok:true,result:{routineDeleteProposal:proposal}}]});
 assert.deepEqual(decoded.routineDelete,proposal);
 assert.equal(decodeOnlineAssistantReply(true,200,{reply:'review',toolResults:[{tool:'other',ok:true,result:{routineDeleteProposal:proposal}}]}).routineDelete,undefined);
 assert.equal(decodeOnlineAssistantReply(true,200,{reply:'review',toolResults:[{tool:'preview_routine_delete',ok:false,result:{routineDeleteProposal:proposal}}]}).routineDelete,undefined);
 assert.equal(decodeOnlineAssistantReply(true,200,{reply:'review',toolResults:[{tool:'preview_routine_delete',ok:true,result:{routineDeleteProposal:{...proposal,version:0}}}]}).routineDelete,undefined);
});
test('routine edits require an exact named request and decode only complete successful previews',async()=>{
 const {explicitRoutineUpdateRequest,routineUpdateMatchesRequest}=await import('../src/lib/assistant/capabilityControls.ts');
 assert.deepEqual(explicitRoutineUpdateRequest('update routine Study prep with a seven day summary'),{name:'Study prep'});
 assert.equal(routineUpdateMatchesRequest({name:'Other'},'update routine Study prep with a seven day summary'),false);
 for(const text of ['update routine Study prep','do not update routine Study prep with a summary','update routine Study prep with a summary and delete a task'])assert.equal(explicitRoutineUpdateRequest(text),null);
 const proposal={id:'r',currentName:'Study prep',currentVersion:2,name:'Study review',steps:[{capabilityId:'productivity.history.read',input:{days:7}}],preview:[{order:1,description:'Review productivity',risk:'read',policy:'read',input:{days:7}}]};
 const decode=(tool,ok,p)=>decodeOnlineAssistantReply(true,200,{reply:'Review first',toolResults:[{tool,ok,result:{routineUpdateProposal:p}}]}).routineUpdate;
 assert.deepEqual(decode('preview_routine_update',true,proposal),proposal);
 assert.equal(decode('other',true,proposal),undefined);
 assert.equal(decode('preview_routine_update',false,proposal),undefined);
 assert.equal(decode('preview_routine_update',true,{...proposal,currentVersion:0}),undefined);
 assert.equal(decode('preview_routine_update',true,{...proposal,steps:[...proposal.steps,{input:{}}]}),undefined);
 const caps=registerAssistantCapabilities([{name:'preview_routine_update',description:'Review edit',parameters:{type:'object',required:['name'],properties:{name:{type:'string'}}}},{name:'get_assistant_settings',description:'Read',parameters:{type:'object',properties:{}}}]);
 const plan={version:1,constraints:{maxSteps:8,validateAllBeforeExecution:true},steps:[{id:'edit',capabilityId:'assistant.routines.update.preview',input:{name:'Study prep'},dependsOn:[]},{id:'read',capabilityId:'assistant.settings.read',input:{},dependsOn:[]}]};
 assert.equal(validateWorkflowPlan(plan,caps).valid,false);
});
test('explicit multilingual routine rename binds the requested new name and forbids unrelated step edits',async()=>{
 const {explicitRoutineUpdateRequest,routineUpdateMatchesRequest}=await import('../src/lib/assistant/capabilityControls.ts');
 for(const text of ['rename routine Study prep to Study review','routine Study prep ka naam Study review kar do','रूटीन Study prep का नाम Study review कर दो']){
  assert.deepEqual(explicitRoutineUpdateRequest(text),{name:'Study prep',newName:'Study review'});
  assert.equal(routineUpdateMatchesRequest({name:'Study prep',newName:'Study review'},text),true);
  assert.equal(routineUpdateMatchesRequest({name:'Study prep',newName:'Wrong name'},text),false);
  assert.equal(routineUpdateMatchesRequest({name:'Study prep',newName:'Study review',steps:[]},text),false);
 }
});
test('routine update receipts require exact identity, next version and equivalent complete definition',async()=>{
 const {routineUpdateReceipt}=await import('../src/lib/assistant/routineUpdateReceipt.ts');
 const proposal={id:'r',currentVersion:3,currentName:'Old',name:'New',steps:[{capabilityId:'x',input:{a:1,b:2}}]};
 const routine={id:'r',version:4,name:'New',steps:[{input:{b:2,a:1},capabilityId:'x'}]};
 assert.equal(routineUpdateReceipt(proposal,{routine},false),'saved');
 assert.equal(routineUpdateReceipt(proposal,{routine:{...routine,id:'other'}},false),'unknown');
 assert.equal(routineUpdateReceipt(proposal,{routine:{...routine,version:5}},true),'stale');
 assert.equal(routineUpdateReceipt(proposal,{routine:{...routine,steps:[]}},false),'stale');
 assert.equal(routineUpdateReceipt(proposal,{routine:null},true),'stale');
 assert.equal(routineUpdateReceipt(proposal,{},true),'unknown');
 assert.equal(routineUpdateReceipt(proposal,{routine:{...routine,version:3,name:'Old'}},true),'unchanged');
 assert.equal(routineUpdateReceipt(proposal,{routine:{...routine,version:3,name:'Old'}},false),'stale');
});

test('Fam leave decoding requires the exact successful tool and bounded identity',()=>{
 const proposal={famId:'fam-1',famName:'Study group'};
 const decode=(tool,ok,value)=>decodeOnlineAssistantReply(true,200,{reply:'Review membership',toolResults:[{tool,ok,result:{famLeaveProposal:value}}]}).famLeave;
 assert.deepEqual(decode('propose_fam_leave',true,proposal),proposal);
 assert.equal(decode('get_fam_info',true,proposal),undefined);
 assert.equal(decode('propose_fam_leave',false,proposal),undefined);
 assert.equal(decode('propose_fam_leave',true,{...proposal,famId:''}),undefined);
});
test('member removal decoder rejects unrelated tools and incomplete member identity',()=>{
 const proposal={famId:'f',famName:'Study',memberId:'m',memberName:'@member'};
 const decode=(tool,ok,p)=>decodeOnlineAssistantReply(true,200,{reply:'Review',toolResults:[{tool,ok,result:{famMemberRemovalProposal:p}}]}).famMemberRemoval;
 assert.deepEqual(decode('propose_fam_member_removal',true,proposal),proposal);
 assert.equal(decode('get_fam_info',true,proposal),undefined);
 assert.equal(decode('propose_fam_member_removal',false,proposal),undefined);
 assert.equal(decode('propose_fam_member_removal',true,{...proposal,memberId:''}),undefined);
});
test('invitation response decoder requires successful exact tool, valid expiry and explicit choice',()=>{
 const p={inviteId:'i',famId:'f',famName:'Study',expiresAt:'2099-01-01T00:00:00Z',action:'accept'};
 const decode=(tool,ok,proposal)=>decodeOnlineAssistantReply(true,200,{reply:'Review',toolResults:[{tool,ok,result:{famInvitationResponseProposal:proposal}}]}).famInvitationResponse;
 assert.deepEqual(decode('propose_fam_invitation_response',true,p),p);
 assert.equal(decode('get_fam_info',true,p),undefined);
 assert.equal(decode('propose_fam_invitation_response',false,p),undefined);
 for(const invalid of [{...p,action:'join'},{...p,expiresAt:'invalid'},{...p,inviteId:'x'.repeat(101)}])assert.equal(decode('propose_fam_invitation_response',true,invalid),undefined);
});
test('Fam creation decoding rejects unreviewable prices and unrelated tools',()=>{
 const p={name:'Study',expectedCost:250};const decode=(tool,ok,p)=>decodeOnlineAssistantReply(true,200,{reply:'Review',toolResults:[{tool,ok,result:{famCreateProposal:p}}]}).famCreate;
 assert.deepEqual(decode('propose_fam_create',true,p),p);assert.equal(decode('get_fam_info',true,p),undefined);assert.equal(decode('propose_fam_create',false,p),undefined);
 for(const invalid of [{...p,expectedCost:1},{...p,name:''}])assert.equal(decode('propose_fam_create',true,invalid),undefined);
});
test('Fam deletion decoding requires its exact successful tool',()=>{
 const p={famId:'f',famName:'Study'};const decode=(tool,ok)=>decodeOnlineAssistantReply(true,200,{reply:'Review',toolResults:[{tool,ok,result:{famDeleteProposal:p}}]}).famDelete;
 assert.deepEqual(decode('propose_fam_delete',true),p);assert.equal(decode('get_fam_info',true),undefined);assert.equal(decode('propose_fam_delete',false),undefined);
});
test('availability decoder admits only a complete matching weekday replacement',()=>{
 const previousProfile={version:1,timeZone:'UTC',weeklyWindows:[{days:[1],start:'09:00',end:'10:00'}],dateOverrides:[]};
 const proposal={previousProfile,profile:{...previousProfile,weeklyWindows:[{days:[1],start:'11:00',end:'12:00'}]},days:[1],windows:[{start:'11:00',end:'12:00'}]};
 const decode=(tool,p)=>decodeOnlineAssistantReply(true,200,{reply:'Review',toolResults:[{tool,ok:true,result:{availabilityDaysProposal:p}}]}).availabilityDays;
 assert.deepEqual(decode('propose_availability_days',proposal),proposal);
 assert.equal(decode('get_availability',proposal),undefined);
 assert.equal(decode('propose_availability_days',{...proposal,profile:{...proposal.profile,timeZone:'Asia/Kolkata'}}),undefined);
});
test('availability profile decoder accepts only timezone/date-override previews with unchanged weekly windows',()=>{
 const currentProfile={version:1,timeZone:'UTC',weeklyWindows:[{days:[1],start:'09:00',end:'12:00'}],dateOverrides:[]};
 const proposedProfile={...currentProfile,timeZone:'Asia/Kolkata',dateOverrides:[{date:'2026-12-31',windows:[]}]};
 const proposal={expectedProfile:currentProfile,currentProfile,proposedProfile};
 const decode=(tool,value)=>decodeOnlineAssistantReply(true,200,{reply:'Review profile',toolResults:[{tool,ok:true,result:{availabilityProfileProposal:value}}]}).availabilityProfileUpdate;
 assert.deepEqual(decode('propose_availability_profile_update',proposal),proposal);
 assert.equal(decode('get_availability',proposal),undefined);
 assert.equal(decode('propose_availability_profile_update',{...proposal,proposedProfile:{...proposedProfile,weeklyWindows:[]}}),undefined);
});
test('routine creation receipt requires the reviewed definition and a new versioned identity',async()=>{
 const {routineCreationReceipt}=await import('../src/lib/assistant/routineUpdateReceipt.ts');
 const draft={name:'Study prep',steps:[{capabilityId:'read',input:{a:1,b:2}}]};
 const routine={id:'routine-1',name:'Study prep',version:1,steps:[{input:{b:2,a:1},capabilityId:'read'}]};
 assert.equal(routineCreationReceipt(draft,{routine}),true);
 for(const invalid of [{...routine,id:''},{...routine,name:'Other'},{...routine,version:2},{...routine,steps:[]}])assert.equal(routineCreationReceipt(draft,{routine:invalid}),false);
 assert.equal(routineCreationReceipt(draft,{routine:true}),false);
});
test('reviewed save receipt comparison ignores object key order but preserves array order and values',async()=>{
 const {sameJsonValue}=await import('../src/lib/assistant/routineUpdateReceipt.ts');
 assert.equal(sameJsonValue({dateOverrides:[{date:'2026-12-29',windows:[{start:'09:00',end:'10:00'}]}]},{dateOverrides:[{windows:[{end:'10:00',start:'09:00'}],date:'2026-12-29'}]}),true);
 assert.equal(sameJsonValue({days:[1,2]},{days:[2,1]}),false);
 assert.equal(sameJsonValue({value:1},{value:2}),false);
});
test('weekday availability proposal validates nested windows and cannot accompany side effects',()=>{
 const capabilities=registerAssistantCapabilities([{name:'propose_availability_days',description:'Review availability',parameters:{type:'object',required:['days','windows'],properties:{days:{type:'array',minItems:1,maxItems:7,items:{type:'integer',minimum:0,maximum:6}},windows:{type:'array',maxItems:8,items:{type:'object',required:['start','end'],properties:{start:{type:'string',pattern:'^[0-9]{2}:[0-9]{2}$'},end:{type:'string',pattern:'^[0-9]{2}:[0-9]{2}$'}}}}}}},{name:'get_assistant_settings',description:'Read',parameters:{type:'object',properties:{}}}]);
 const plan={version:1,constraints:{maxSteps:8,validateAllBeforeExecution:true},steps:[{id:'review',capabilityId:'schedule.availability.days.propose',input:{days:[1,1],windows:[]},dependsOn:[]}]};
 assert.equal(validateWorkflowPlan(plan,capabilities).valid,false);
 plan.steps[0].input={days:[1],windows:[{start:'09:00'}]};assert.equal(validateWorkflowPlan(plan,capabilities).valid,false);
 plan.steps[0].input={days:[1],windows:[{start:'09:00',end:'10:00'}]};assert.equal(validateWorkflowPlan(plan,capabilities).valid,true);
 plan.steps.push({id:'read',capabilityId:'assistant.settings.read',input:{},dependsOn:[]});assert.equal(validateWorkflowPlan(plan,capabilities).valid,false);
});
test('routine deletion status only accepts explicit absence or the exact versioned identity',async()=>{
 const {routineDeletionStatus}=await import('../src/lib/assistant/routineUpdateReceipt.ts');const p={id:'r',version:3};
 assert.equal(routineDeletionStatus({routine:null},p),'absent');assert.equal(routineDeletionStatus({routine:{id:'r',version:3}},p),'unchanged');
 assert.equal(routineDeletionStatus({routine:{id:'r',version:4}},p),'stale');
 for(const payload of [{},{routine:false},{routine:[]},{routine:{id:'other',version:3}},{routine:{id:'r',version:'3'}},{routine:{id:'r',version:0}}])assert.equal(routineDeletionStatus(payload,p),'unknown');
});
test('availability context recognizes common Hindi and Hinglish phrases without enabling unrelated domains',()=>{
 for(const text of ['मेरी उपलब्धता बदलो','मेरा खाली समय बताओ','mera khali samay badlo']){
  const domains=assistantContextDomains([text]);assert.ok(domains.includes('schedule'),text);assert.equal(domains.includes('fam'),false,text);
 }
});
test('semantic schedule discovery grants reads but does not grant availability mutation previews',()=>{
 const caps=registerAssistantCapabilities([{name:'get_availability',description:'Read availability',parameters:{type:'object',properties:{}}},{name:'propose_availability_days',description:'Review change',parameters:{type:'object',properties:{}}}]);
 assert.deepEqual(capabilitiesForDiscoveredContext(caps,[],['schedule']).map(c=>c.tool.name),['get_availability']);
 assert.deepEqual(capabilitiesForDiscoveredContext(caps,['schedule'],['schedule']).map(c=>c.tool.name),['get_availability','propose_availability_days']);
});
