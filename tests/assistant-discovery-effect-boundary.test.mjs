/** End-to-end provider-runtime boundary with real capability schemas and no
 * persistent database. Discovery reconsideration must never be authorization. */
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createJiti } from 'jiti';

const calls=[];
const denied=new Proxy({}, {get(_target,key){
  if(key==='then')return undefined;
  return async()=>{calls.push(String(key));throw Error('unexpected persistent effect');};
}});
globalThis.prisma={
  task:{findMany:async()=>[],create:denied.create},
  user:{findUnique:async()=>({xp:0,level:1,coins:0,streakDays:0})},
  assistantWorkflow:denied,assistantWorkflowStep:denied,assistantActionLog:denied,
  $transaction:denied.$transaction,
};
const jiti=createJiti(import.meta.url,{alias:{'@':fileURLToPath(new URL('../src',import.meta.url))}});
const {runAssistantTurn}=await jiti.import('../src/lib/assistant/provider.ts');
const originalFetch=globalThis.fetch;
const keys=['SARVAM_API_KEY','SARVAM_MODEL','KARMA_ASSISTANT_V2','KARMA_V2_PLANNER_MODEL'];
const old=Object.fromEntries(keys.map(key=>[key,process.env[key]]));
afterEach(()=>{
  globalThis.fetch=originalFetch;
  for(const key of keys){if(old[key]===undefined)delete process.env[key];else process.env[key]=old[key];}
});
const wire=(content)=>Response.json({model:'sarvam-105b',choices:[{message:{content},finish_reason:'stop'}]});
const empty=JSON.stringify({domains:[],actions:[]});
const title='चित्रकला';
const request='कल शाम 5 बजे से 6 बजे तक चित्रकला का टास्क बनाओ, टियर बी।';
function setEnv(){
  calls.length=0;
  process.env.SARVAM_API_KEY='fixture-only';
  process.env.SARVAM_MODEL='sarvam-105b';
  process.env.KARMA_ASSISTANT_V2='false';
  delete process.env.KARMA_V2_PLANNER_MODEL;
}
const run=(message=request)=>runAssistantTurn('private-account-fixture',message,{screen:'assistant',timeZone:'Asia/Kolkata'},
  [{role:'user',content:'Private prior conversation'}],undefined,undefined,'synthetic-request',
  [{id:'private-preference',content:'Private preferences',scope:'communication'}],undefined,undefined,'sarvam',{semanticDiscovery:true});
function assertNoEffects(result, description = 'request'){
  assert.deepEqual(calls,[],`no database mutation or workflow persistence: ${description}`);
  assert.equal(result.toolResults.some(row=>row.tool!=='get_scene'&&row.ok),false,'no action receipt');
}

test('persistent empty or invalid reconsideration fails before planner dispatch and sends no account data',async()=>{
  for(const second of [empty,JSON.stringify({domains:['tasks'],actions:[{id:'tasks.create',targets:['invented'] }]}),'{']){
    setEnv();const classifierBodies=[];
    globalThis.fetch=async(url,init)=>{
      assert.equal(String(url),'https://api.sarvam.ai/v2/chat/completions');
      const body=JSON.parse(init.body);classifierBodies.push(body);
      assert.equal(body.model,'sarvam-105b');
      assert.equal(body.response_format?.json_schema?.name,'karma_capability_discovery');
      assert.equal(body.tools,undefined);assert.equal(body.tool_choice,undefined);
      assert.equal(body.messages.length,2);assert.deepEqual(JSON.parse(body.messages[1].content),{request});
      assert.doesNotMatch(init.body,/private-account-fixture|Private prior conversation|Private preferences/);
      return wire(classifierBodies.length===1?empty:second);
    };
    const result=await run();
    assert.equal(classifierBodies.length,2,'one bounded reconsideration only');
    assert.notEqual(classifierBodies[1].messages[0].content,classifierBodies[0].messages[0].content);
    assert.deepEqual(classifierBodies[1].response_format,classifierBodies[0].response_format);
    assert.equal(result.issue,'capability-discovery-unavailable',JSON.stringify(result));
    assertNoEffects(result);
  }
});

test('reconsidered write scope cannot bypass local validation for an invented target or extra action',async()=>{
  for(const mode of ['wrong-title','extra-action']){
    setEnv();let classifier=0,native=0,repair=0;
    globalThis.fetch=async(_url,init)=>{
      const body=JSON.parse(init.body);
      if(body.response_format?.json_schema?.name==='karma_capability_discovery'){
        classifier++;
        return wire(classifier===1?empty:JSON.stringify({domains:['tasks'],actions:[{id:'tasks.create',targets:[title]}]}));
      }
      if(body.response_format?.json_schema?.name==='karma_creation_repair'){
        repair++;
        return wire(JSON.stringify({action:'PLAN',message:'',tasks:[{title:'invented'}]}));
      }
      native++;
      assert.ok(body.tools.some(tool=>tool.function.name==='create_task'));
      assert.ok(!body.tools.some(tool=>tool.function.name==='delete_task'),'reconsideration does not broaden write permissions');
      const tool=(name,args)=>({id:name,type:'function',function:{name,arguments:JSON.stringify(args)}});
      const nativeCalls=[tool('create_task',{title:'invented'})];
      if(mode==='extra-action')nativeCalls.push(tool('delete_task',{taskId:'invented'}));
      return Response.json({model:'sarvam-105b',choices:[{message:{tool_calls:nativeCalls},finish_reason:'tool_calls'}]});
    };
    const result=await run();
    assert.equal(classifier,2);assert.equal(native,1);assert.ok(repair<=1);
    assert.ok(result.issue,JSON.stringify(result));assertNoEffects(result);
  }
});

test('creation recovery uses real registered capability schema and excludes model-owned graph metadata',async()=>{
  const {ASSISTANT_CAPABILITIES}=await jiti.import('../src/lib/assistant/tools.ts');
  const {creationRepairFormat,parseCreationRepair}=await jiti.import('../src/lib/assistant/creationRepair.ts');
  const capability=ASSISTANT_CAPABILITIES.find(cap=>cap.id==='tasks.create');
  const format=creationRepairFormat(capability,2);
  const taskSchema=format.json_schema.schema.properties.tasks.items;
  const {onlyIfAbsent: ignored,...registered}=capability.tool.parameters.properties;
  const originalPattern=registered.repeatDays.pattern;
  assert.equal(typeof originalPattern,'string','registry retains local repeat-day validation');
  const expectedWire=structuredClone(registered);
  delete expectedWire.repeatDays.pattern;
  assert.deepEqual(taskSchema.properties,expectedWire,'only the unsupported wire pattern is removed');
  assert.equal(capability.tool.parameters.properties.repeatDays.pattern,originalPattern,'wire generation cannot mutate the registry');
  assert.ok(ignored,'fixture uses genuine create_task capability');
  assert.equal(taskSchema.additionalProperties,false);
  assert.deepEqual(taskSchema.required,capability.tool.parameters.required);
  assert.equal(format.json_schema.schema.properties.tasks.minItems,2);
  assert.equal(format.json_schema.schema.properties.tasks.maxItems,2);
  const tasks=[{title:'Tarea Uno',tier:'A',type:'DAILY'},{title:'Tarea Dos',tier:'B',type:'DAILY'}];
  const parsed=parseCreationRepair({action:'PLAN',message:'',tasks},capability,2);
  assert.equal(parsed.valid,true);assert.equal(parsed.action,'PLAN');
  assert.deepEqual(parsed.plan.steps,tasks.map((input,index)=>({id:`create-${index+1}`,capabilityId:'tasks.create',input,dependsOn:[]})));
  for(const extra of [{id:'impostor'},{capabilityId:'tasks.delete'},{dependsOn:['prior']},{when:{value:true}},
    {onlyIfAbsent:true},{accountId:'other'},{title:{$result:{stepId:'other',path:'name'}}},{type:'invented'},{repeatDays:'7'},{repeatDays:'1,7'},{repeatDays:'Wednesday'},{tier:'Z'},{title:null}]){
    assert.equal(parseCreationRepair({action:'PLAN',message:'',tasks:[{...tasks[0],...extra},tasks[1]]},capability,2).valid,false,JSON.stringify(extra));
  }
  assert.equal(parseCreationRepair({action:'PLAN',message:'',tasks:[{...tasks[0],type:'WEEKLY',repeatDays:'1,3,5'},tasks[1]]},capability,2).valid,true);
  assert.equal(capability.tool.parameters.properties.repeatDays.pattern,originalPattern);
  for(const count of [0,5,-1,NaN])assert.equal(creationRepairFormat(capability,count),undefined);
  assert.equal(creationRepairFormat(ASSISTANT_CAPABILITIES.find(cap=>cap.id==='tasks.search'),1),undefined);
  assert.equal(parseCreationRepair({action:'CLARIFY',message:'Which date?',tasks:null},capability,2).valid,true);
  assert.equal(parseCreationRepair({action:'CLARIFY',message:'Which date?',tasks},capability,2).valid,false);
});

test('classifier false-positive cannot turn negated or quoted hypothetical request into a mutation',async()=>{
  for(const message of [
    'Do not create a task named “Poster”.',
    'What would happen if I said “create a task named Poster”?',
    'Explain the command “create a task named Poster”.',
    '“create a task named Poster”',
  ]){
    setEnv();let native=0;
    globalThis.fetch=async(_url,init)=>{
      const body=JSON.parse(init.body);
      if(body.response_format?.json_schema?.name==='karma_capability_discovery'){
        return wire(JSON.stringify({domains:['tasks'],actions:[{id:'tasks.create',targets:['Poster']}]}));
      }
      if(body.response_format?.json_schema?.name==='karma_creation_repair'){
        return wire(JSON.stringify({action:'PLAN',message:'',tasks:[{title:'Poster'}]}));
      }
      native++;
      return Response.json({model:'sarvam-105b',choices:[{finish_reason:'tool_calls',message:{tool_calls:[
        {id:'native-create',type:'function',function:{name:'create_task',arguments:JSON.stringify({title:'Poster'})}}
      ]}}]});
    };
    const result=await run(message);
    assertNoEffects(result,message);
    assert.ok(native<=1,'no unbounded native retries');
  }
});

test('conflicting calendar co-reference explains the mismatch instead of generic discovery error',async()=>{
  for(const mode of ['empty','selected','unavailable']){
    setEnv();let classifier=0;
    const {calendarAnchorsInTimeZone}=await jiti.import('../src/lib/dates.ts');
    const dates=calendarAnchorsInTimeZone(new Date(),'Asia/Kolkata');
    const localToday=new Date(dates.today.date+'T12:00:00Z');
    const wrongDate=new Intl.DateTimeFormat('hi-IN',{day:'numeric',month:'long',timeZone:'UTC'}).format(localToday);
    const message='मुझे कल शाम को 6 से 7 बजे तक का अभ्यास का टाइम रखना है। कल है '+wrongDate+'। हर बुधवार को यह टास्क रिपीट होना चाहिए।';
    globalThis.fetch=async(_url,init)=>{
      classifier++;
      const body=JSON.parse(init.body);
      assert.equal(body.response_format?.json_schema?.name,'karma_capability_discovery');
      assert.equal(body.tools,undefined);
      if(mode==='unavailable')return Response.json({error:{code:'invalid_request_error'}},{status:400});
      return wire(mode==='selected'?JSON.stringify({domains:['tasks'],actions:[{id:'tasks.create',targets:['अभ्यास']}]}):empty);
    };
    const result=await run(message);
    assert.equal(classifier,mode==='empty'?2:1);
    assert.equal(result.issue,undefined,JSON.stringify(result));
    assert.match(result.reply,/दिन और तारीख में अंतर/);
    assert.ok(result.reply.includes(dates.today.date));
    assert.ok(result.reply.includes(dates.tomorrow.date));
    assertNoEffects(result);
  }
});
