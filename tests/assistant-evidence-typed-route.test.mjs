/** Real provider, capability registry, task service and logged receipt paths.
 * Synthetic transaction storage only; no external provider or database. */
import assert from 'node:assert/strict';
import {afterEach,test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {createJiti} from 'jiti';

const account='typed-fixture-account';
const transactions=[],tasks=[],receipts=[];
const tx={
  $queryRaw:async(_parts,...args)=>{assert.deepEqual(args,[account]);return [{id:account}];},
  task:{create:async({data})=>{assert.equal(data.userId,account);const item={...data,id:`synthetic-task-${tasks.length+1}`};tasks.push(item);return item;}},
  assistantActionLog:{
    findUnique:async()=>null,
    create:async({data})=>{assert.equal(data.userId,account);const item={...data,id:`synthetic-receipt-${receipts.length+1}`};receipts.push(item);return item;},
  },
  dayLog:{upsert:async({where})=>{assert.equal(where.userId_date.userId,account);return {};}},
};
globalThis.prisma={
  task:{findMany:async()=>[]},
  user:{findUnique:async()=>({xp:0,level:1,coins:0,streakDays:0})},
  $transaction:async(callback)=>{transactions.push('transaction');return callback(tx);},
};
const jiti=createJiti(import.meta.url,{alias:{'@':fileURLToPath(new URL('../src',import.meta.url))}});
const {runAssistantTurn}=await jiti.import('../src/lib/assistant/provider.ts');
const originalFetch=globalThis.fetch;
const keys=['SARVAM_API_KEY','SARVAM_MODEL','KARMA_ASSISTANT_V2','KARMA_V2_PLANNER_MODEL','KARMA_ENFORCE_ACTIVE_DEVICE'];
const original=Object.fromEntries(keys.map(key=>[key,process.env[key]]));
afterEach(()=>{
  globalThis.fetch=originalFetch;
  for(const key of keys){if(original[key]===undefined)delete process.env[key];else process.env[key]=original[key];}
});
function reset(){
  tasks.length=0;receipts.length=0;transactions.length=0;
  process.env.SARVAM_API_KEY='fixture-only';
  process.env.SARVAM_MODEL='sarvam-105b';
  process.env.KARMA_ASSISTANT_V2='false';
  delete process.env.KARMA_V2_PLANNER_MODEL;
  delete process.env.KARMA_ENFORCE_ACTIVE_DEVICE;
}
const response=(message,finish_reason='stop')=>Response.json({model:'sarvam-105b',choices:[{message,finish_reason}]});
const content=value=>response({content:JSON.stringify(value)});
function tomorrow(){
  const local=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  const day=new Date(`${local}T00:00:00Z`);day.setUTCDate(day.getUTCDate()+1);
  return day.toISOString().slice(0,10);
}
const run=(message)=>runAssistantTurn(account,message,{screen:'assistant',timeZone:'Asia/Kolkata'},[],undefined,undefined,undefined,[],undefined,undefined,'sarvam',{semanticDiscovery:true});
function noEffects(result){
  assert.equal(transactions.length,0,'no transaction admitted');
  assert.equal(tasks.length,0,'no task created');
  assert.equal(receipts.length,0,'no action receipt created');
  assert.equal(result.toolResults.some(row=>row.tool==='create_task'&&row.ok),false,'no success receipt in reply');
}
function checkExactReceipt(result,args){
  assert.equal(result.issue,undefined,JSON.stringify(result));
  assert.equal(transactions.length,1);
  assert.equal(tasks.length,1);
  assert.equal(receipts.length,1);
  const receipt=receipts[0];
  assert.equal(receipt.toolName,'create_task');
  for(const [key,value] of Object.entries(args))assert.equal(receipt.argsJson[key],value,key);
  assert.equal(result.toolResults.find(row=>row.tool==='create_task'&&row.ok)?.logId,receipt.id);
  assert.equal(tasks[0].title,args.title);
  assert.equal(tasks[0].tier,args.tier??'C');
  if(!Object.hasOwn(args,'tier'))assert.ok(!Object.hasOwn(receipt.argsJson,'tier'),'do not invent a tier');
  assert.equal(tasks[0].plannedStartTime.toISOString(),new Date(args.plannedStartTime).toISOString());
  assert.equal(tasks[0].plannedEndTime.toISOString(),new Date(args.plannedEndTime).toISOString());
}

test('unambiguous named timed evidence routes directly to typed decision and one real synthetic receipt',async()=>{
  const day=tomorrow();
  for(const [message,title,start,end,tier] of [
    ['कल शाम 7 बजे से 8 बजे तक एक बार के लिए “चित्रकला” नाम का टास्क बनाओ, टियर बी।','चित्रकला','19:00','20:00','B'],
    ['कल सुबह 8 बजे से 9 बजे तक एक बार के लिए “संगीत” नाम का टास्क बनाओ, टियर ए।','संगीत','08:00','09:00','A'],
    ['कल दोपहर 3:15 से 4 बजे का “रचना अभ्यास” नाम का नया काम रख दो, प्राथमिकता B।','रचना अभ्यास','15:15','16:00','B'],
    ['Create a one-time task named "Stretching" tomorrow from 4 PM to 5 PM, tier A.','Stretching','16:00','17:00','A'],
    ['Kal subah 8 se 9 baje tak “Swimming” naam ka task bana do, tier B.','Swimming','08:00','09:00','B'],
    ['Create a task named "Reading" tomorrow from 4 PM to 5 PM.','Reading','16:00','17:00',undefined],
    ['कल शाम 5 बजे से 6 बजे तक एक बार के लिए विज्ञान अभ्यास नाम का टास्क बनाओ, टियर बी।','विज्ञान अभ्यास','17:00','18:00','B'],
    ['मेरा कल शाम 5 से 6 बजे तक का एक टास्क ऐड कर दो जिसका नाम योगाभ्यास हो।','योगाभ्यास','17:00','18:00',undefined],
  ]){
    reset();const args={title,type:'DAILY',...(tier?{tier}:{}),scheduledDate:day,plannedStartTime:`${day}T${start}:00+05:30`,plannedEndTime:`${day}T${end}:00+05:30`};
    let providerCalls=0;
    globalThis.fetch=async(url,init)=>{
      providerCalls++;assert.equal(String(url),'https://api.sarvam.ai/v2/chat/completions');
      assert.equal(providerCalls,1,'no classifier, native invocation or second response after receipt');
      assert.equal(transactions.length,0);
      const body=JSON.parse(init.body);
      assert.equal(body.model,'sarvam-105b');
      assert.equal(body.reasoning_effort,null);
      assert.equal(body.tools,undefined);assert.equal(body.tool_choice,undefined);
      assert.equal(body.response_format?.json_schema?.name,'karma_creation_repair');
      assert.equal(body.response_format.json_schema.strict,true);
      const typed=body.response_format.json_schema.schema.properties.tasks;
      assert.equal(typed.minItems,1);assert.equal(typed.maxItems,1);
      assert.deepEqual(Object.keys(typed.items.properties).sort(),Object.keys(args).sort());
      assert.deepEqual([...typed.items.required].sort(),Object.keys(args).sort());
      assert.equal(typed.items.additionalProperties,false);
      for(const [key,value] of Object.entries(args)){
        const expected=key.startsWith('planned')?new Date(value).toISOString():value;
        assert.deepEqual(typed.items.properties[key].enum,[expected],key);
      }
      assert.match(body.messages[0].content,/Evidence-bound initial creation decision/);
      assert.doesNotMatch(init.body,new RegExp(account));
      return content({action:'PLAN',message:'',tasks:[args]});
    };
    const result=await run(message);
    assert.equal(providerCalls,1,message);checkExactReceipt(result,args);
    assert.ok(!result.toolResults.some(row=>row.tool==='get_scene'),'no eager scene read');
  }
});

test('direct typed evidence route rejects malformed, wrong-time, wrong-tier and extra effects without retry',async()=>{
  const title='वाचन अभ्यास',day=tomorrow();
  const message='कल सुबह 10 बजे से 11 बजे तक एक बार के लिए “वाचन अभ्यास” नाम का टास्क बनाओ, टियर बी।';
  const args={title,type:'DAILY',tier:'B',scheduledDate:day,plannedStartTime:`${day}T10:00:00+05:30`,plannedEndTime:`${day}T11:00:00+05:30`};
  for(const mode of ['malformed','title','time','tier','extra','condition','category','missing-tier','clarify']){
    reset();let providerCalls=0;
    globalThis.fetch=async(_url,init)=>{
      providerCalls++;
      assert.equal(providerCalls,1,mode);
      const body=JSON.parse(init.body);assert.equal(body.response_format?.json_schema?.name,'karma_creation_repair');
      assert.equal(body.tools,undefined);
      if(mode==='malformed')return response({content:'{"action":"PLAN",'});
      if(mode==='clarify')return content({action:'CLARIFY',message:'कृपया समय स्पष्ट करें?',tasks:null});
      const wrong={...args};
      if(mode==='title')wrong.title='अन्य काम';
      if(mode==='time')wrong.plannedStartTime=`${day}T22:00:00+05:30`;
      if(mode==='tier')wrong.tier='A';
      if(mode==='condition')wrong.onlyIfAbsent=true;
      if(mode==='category')wrong.category='HEALTH';
      if(mode==='missing-tier')delete wrong.tier;
      const selected=[wrong];if(mode==='extra')selected.push({...args,title:'अन्य काम'});
      return content({action:'PLAN',message:'',tasks:selected});
    };
    const result=await run(message);
    assert.equal(providerCalls,1,mode);noEffects(result);
    if(mode==='clarify'){assert.equal(result.issue,undefined,JSON.stringify(result));assert.match(result.reply,/समय स्पष्ट/);}
    else assert.ok(result.issue,JSON.stringify({mode,result}));
  }
});

test('uncertified, negated and meta quoted requests cannot obtain direct typed admission',async()=>{
  for(const message of [
    'मुझे बताओ क्या होगा अगर मैं कहूं “टास्क बनाओ”, काम पठन।',
    'कल शाम 6 बजे से 7 बजे तक “पठन” नाम का टास्क मत बनाओ।',
    'Explain “create task named Poster tomorrow from 4 PM to 5 PM”.',
    'कल शाम 6 बजे से 7 बजे तक “पठन” नाम का टास्क बनाओ और संगीत रोक दो।',
    'हर बुधवार रोज़ शाम 6 बजे से 7 बजे तक “पठन” नाम का टास्क बनाओ।',
  ]){
    reset();let initialTyped=0,providerCalls=0;
    globalThis.fetch=async(_url,init)=>{
      providerCalls++;const body=JSON.parse(init.body);
      if(body.response_format?.json_schema?.name==='karma_creation_repair'){
        initialTyped++;return content({action:'CLARIFY',message:'Clarify the request?',tasks:null});
      }
      if(body.response_format?.json_schema?.name==='karma_capability_discovery')return content({domains:[],actions:[]});
      return response({content:'Please clarify.'});
    };
    const result=await run(message);
    assert.ok(providerCalls<=3,message);assert.equal(initialTyped,0,message);noEffects(result);
  }
});
