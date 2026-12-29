/** Real provider, capability registry, task service and logged receipt paths.
 * Synthetic transaction storage only; no external provider or database. */
import assert from 'node:assert/strict';
import {afterEach,test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {createJiti} from 'jiti';

const account='classifier-repair-fixture-account';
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


function makeArgs(title,start='17:00',end='18:00',tier='B'){
  const day=tomorrow();
  return {title,type:'DAILY',tier,scheduledDate:day,plannedStartTime:`${day}T${start}:00+05:30`,plannedEndTime:`${day}T${end}:00+05:30`};
}
function assertBoundSchema(body,args){
  assert.equal(body.model,'sarvam-105b');
  assert.equal(body.reasoning_effort,null);
  assert.equal(body.tools,undefined);
  assert.equal(body.tool_choice,undefined);
  assert.match(body.messages[0].content,/Evidence-bound corrective creation decision/);
  assert.equal(body.response_format?.json_schema?.name,'karma_creation_repair');
  assert.equal(body.response_format.json_schema.strict,true);
  const schema=body.response_format.json_schema.schema.properties.tasks;
  assert.equal(schema.minItems,1);assert.equal(schema.maxItems,1);
  assert.deepEqual(Object.keys(schema.items.properties).sort(),Object.keys(args).sort());
  assert.deepEqual([...schema.items.required].sort(),Object.keys(args).sort());
  assert.equal(schema.items.additionalProperties,false);
  for(const [key,value] of Object.entries(args)){
    const expected=key.startsWith('planned')?new Date(value).toISOString():value;
    assert.deepEqual(schema.items.properties[key].enum,[expected],key);
  }
}
const cases=[
  ['Add a one-time task Painting Session tomorrow, 5 PM to 6 PM, tier B.','Painting Session','17:00','18:00','B'],
  ['कल शाम 7 बजे से 8 बजे तक संगीत अभ्यास का टास्क बनाओ, टियर ए।','संगीत अभ्यास','19:00','20:00','A'],
];
test('singleton classified title plus full literal evidence constrains a corrective typed decision without skipping initial native path',async()=>{
  for(const [message,title,start,end,tier] of cases){
    const args=makeArgs(title,start,end,tier);
    for(const mode of ['imitation','ordinary','wrong-clock','missing-tier','extra-repeat','wrong-title','malformed']){
      reset();const rounds=[];
      globalThis.fetch=async(url,init)=>{
        assert.equal(String(url),'https://api.sarvam.ai/v2/chat/completions');
        const body=JSON.parse(init.body);assert.equal(body.model,'sarvam-105b');
        assert.equal(transactions.length,0,'provider called only before any admitted effect');
        if(body.response_format?.json_schema?.name==='karma_capability_discovery'){
          rounds.push('classifier');assert.equal(body.tools,undefined);
          return content({domains:['tasks'],actions:[{id:'tasks.create',targets:[title]}]});
        }
        if(body.response_format?.json_schema?.name==='karma_creation_repair'){
          rounds.push('repair');assertBoundSchema(body,args);
          if(mode==='malformed')return response({content:'{"action":"PLAN",'});
          const changed={...args};
          if(mode==='wrong-clock')changed.plannedStartTime=`${args.scheduledDate}T01:00:00+05:30`;
          if(mode==='missing-tier')delete changed.tier;
          if(mode==='extra-repeat')changed.repeatDays='1,3,5';
          if(mode==='wrong-title')changed.title='Invented';
          return content({action:'PLAN',message:'',tasks:[changed]});
        }
        rounds.push('native');assert.equal(body.tool_choice,'auto');
        assert.ok(body.tools.some(t=>t.function.name==='create_task'));
        if(mode==='ordinary')return response({content:'I can help with this task.'});
        return content({tool:'create_task',arguments:{...args,title:'UNTRUSTED_REJECTED_TEXT'}});
      };
      const result=await run(message);
      assert.deepEqual(rounds,['classifier','native','repair'],JSON.stringify({mode,result}));
      if(['imitation','ordinary'].includes(mode))checkExactReceipt(result,args);
      else {noEffects(result);assert.ok(result.issue,JSON.stringify({mode,result}));}
    }
  }
});

test('negative, hypothetical, compound and wrong classifier titles never produce bound evidence correction',async()=>{
  const variants=[
    ['Do not add a one-time task Painting Session tomorrow, 5 PM to 6 PM, tier B.','Painting Session'],
    ['What would happen if I said "add a task Painting Session tomorrow, 5 PM to 6 PM"?','Painting Session'],
    ['Add a one-time task Painting Session tomorrow, 5 PM to 6 PM, tier B and pause music.','Painting Session'],
    ['Add a one-time task Painting Session tomorrow, 5 PM to 6 PM, tier B.','Painting'],
    ['Add a one-time task Painting Session tomorrow, 5 PM to 6 PM, tier B.','Invented'],
    ['Add two tasks Painting Session and Reading Session tomorrow, 5 PM to 6 PM, tier B.',['Painting Session','Reading Session']],
  ];
  for(const [message,title] of variants){
    reset();let bound=0,calls=0;
    globalThis.fetch=async(_url,init)=>{
      calls++;const body=JSON.parse(init.body);
      if(body.response_format?.json_schema?.name==='karma_capability_discovery'){
        return content({domains:['tasks'],actions:[{id:'tasks.create',targets:Array.isArray(title)?title:[title]}]});
      }
      if(body.response_format?.json_schema?.name==='karma_creation_repair'){
        if(body.messages[0].content.includes('Evidence-bound corrective creation decision'))bound++;
        return content({action:'CLARIFY',message:'Please clarify the request?',tasks:null});
      }
      return response({content:'I can help with the request.'});
    };
    const result=await run(message);
    assert.equal(bound,0,message);assert.ok(calls<=3,message);noEffects(result);
  }
});
