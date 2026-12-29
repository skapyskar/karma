import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
registerHooks({ resolve(s,c,n) {
  if (s.startsWith('.') && !s.endsWith('.ts') && c.parentURL && existsSync(fileURLToPath(new URL(`${s}.ts`,c.parentURL)))) return n(`${s}.ts`,c);
  return n(s,c);
}});
const { discoverProviderDomains, DISCOVERY_TIMEOUT_MS } = await import('../src/lib/assistant/capabilityDiscoveryTransport.ts');
const { registerAssistantCapabilities, capabilitiesForDiscoveredContext } = await import('../src/lib/assistant/capabilityRegistry.ts');
const config = {provider:'sarvam', model:'sarvam-105b',apiKey:'fixture-only',endpoint:'https://api.sarvam.ai/v2/chat/completions'};
const message='मेरे अधूरे काम और कल की कक्षाएं बताओ';
const completion=(content,rest={})=>Response.json({choices:[{message:{content},finish_reason:'stop',...rest}]});
const run=(request,extra={})=>discoverProviderDomains({config,message,baseline:[],deadline:Date.now()+20_000,request,...extra});
for (const provider of ['sarvam','openrouter']) test(`${provider} discovery sends only quoted request; no data, schemas or tools`,async()=>{
  const selected=provider==='sarvam'?config:{...config,provider,model:'openrouter/free',endpoint:'https://openrouter.ai/api/v1/chat/completions'};
  let calls=0;
  const domains=await run(async(url,init,timeout,signal)=>{
    calls++; assert.equal(url,selected.endpoint); assert.equal(init.redirect,'error');
    assert.ok(timeout>0&&timeout<=DISCOVERY_TIMEOUT_MS); assert.equal(signal.aborted,false);
    assert.equal(init.headers[provider==='sarvam'?'api-subscription-key':'Authorization'],provider==='sarvam'?selected.apiKey:`Bearer ${selected.apiKey}`);
    const body=JSON.parse(init.body); assert.equal(body.model,selected.model);assert.equal(body.stream,false);
    assert.equal(body.messages.length,2);assert.deepEqual(JSON.parse(body.messages[1].content),{request:message});
    for(const field of ['tools','tool_choice','functions','scene','history','userId'])assert.equal(body[field],undefined);
    return completion('{"domains":["schedule","reminders"]}');
  },{config:selected});
  assert.deepEqual(domains,['schedule','reminders','tasks']);assert.equal(calls,1);
});
test('invalid, refused, truncated, ambiguous and action-bearing responses cannot expand scope',async()=>{
  const responses=[
    ()=>completion('{"domains":["credentials"]}'),
    ()=>completion('{"domains":["tasks"],"execute":true}'),
    ()=>completion('{"domains":["tasks"]}',{finish_reason:'length'}),
    ()=>completion('{"domains":["tasks"]}',{message:{content:'{"domains":["tasks"]}',refusal:'declined'}}),
    ()=>completion('{"domains":["tasks"]}',{message:{content:'{"domains":["tasks"]}',tool_calls:[{id:'c1',type:'function',function:{name:'create_task',arguments:'{}'}}]}}),
    ()=>Response.json({choices:[{message:{content:'{"domains":["tasks"]}'}},{message:{content:'{"domains":[]}'}}]}),
    ()=>new Response('x'.repeat(33000)),
    ()=>new Response('limit',{status:429}),
    ()=>null,
  ];
  for(const response of responses){let calls=0;assert.deepEqual(await run(async()=>{calls++;return response();},{baseline:['fam']}),['fam']);assert.equal(calls,1);}
});
test('cancelled, expired and oversized requests do not dispatch; late response ignored',async()=>{
  const controller=new AbortController();controller.abort();
  const unexpected=()=>assert.fail('unexpected transport');
  assert.deepEqual(await run(unexpected,{signal:controller.signal,baseline:['fam']}),['fam']);
  assert.deepEqual(await run(unexpected,{deadline:Date.now()-1}),[]);
  assert.deepEqual(await run(unexpected,{message:'x'.repeat(4001)}),[]);
  const active=new AbortController();
  assert.deepEqual(await run(async()=>{active.abort();return completion('{"domains":["tasks"]}');},{signal:active.signal,baseline:['fam']}),['fam']);
});
test('cancel during streaming response discards partial bytes',async()=>{
  const controller=new AbortController();let cancelled=false;
  const pending=run(async()=>new Response(new ReadableStream({start(c){c.enqueue(new TextEncoder().encode('{"choices":['));setTimeout(()=>controller.abort(),5);},cancel(){cancelled=true;}})),{signal:controller.signal,baseline:['reminders']});
  assert.deepEqual(await pending,['reminders']);assert.equal(cancelled,true);
});
test('semantic scopes add read schemas only; previews, mutations and device policies do not inherit them',()=>{
  const names=['get_scene','search_tasks','get_productivity','list_reminders','get_fam_info','create_task','update_task','propose_fam_invite','preview_timetable','create_reminder'];
  const registry=registerAssistantCapabilities(names.map(name=>({name,description:name,parameters:{type:'object',properties:{}}})));
  const selected=capabilitiesForDiscoveredContext(registry,['reminders'],['reminders','tasks','schedule','productivity','fam']);
  assert.deepEqual(selected.map(x=>x.tool.name),['get_scene','search_tasks','get_productivity','list_reminders','get_fam_info','create_reminder']);
  const explicitlyAdmitted=capabilitiesForDiscoveredContext(registry,['reminders'],['reminders','tasks'],['tasks.create']);
  assert.ok(explicitlyAdmitted.some(x=>x.id==='tasks.create'));
  assert.ok(!capabilitiesForDiscoveredContext(registry,['reminders'],['reminders','tasks']).some(x=>x.id==='tasks.create'));
  const baseline=capabilitiesForDiscoveredContext(registry,['tasks'],['tasks']);assert.deepEqual(baseline.map(x=>x.tool.name),['get_scene','search_tasks','create_task','update_task']);
  assert.deepEqual(capabilitiesForDiscoveredContext(registry,[],[]),[]);
});

test('Sarvam 105B classifier disables thinking and requests only allowlisted discovery JSON; invalid wire is distinct from empty selection',async()=>{
  const {discoverProviderSelection}=await import('../src/lib/assistant/capabilityDiscoveryTransport.ts');
  const title='पठन', requestText='कल शाम पठन नाम का टास्क बनाओ';
  const allowedActions=[{id:'tasks.create',description:'create a named task'}];
  const cases=[
    {content:JSON.stringify({domains:['tasks'],actions:[{id:'tasks.create',targets:[title]}]}),valid:true,write:true},
    {content:JSON.stringify({domains:[],actions:[]}),valid:true,write:false,message:'Explain the water cycle'},
    {content:'',finish:'length',valid:false,write:false},
    {content:JSON.stringify({domains:['tasks'],actions:[{id:'tasks.create',targets:['invented'] }]}),valid:false,write:false},
    {content:JSON.stringify({domains:['tasks']}),valid:false,write:false},
  ];
  for(const fixture of cases){
    let calls=0;
    const selected=await discoverProviderSelection({config,message:fixture.message??requestText,baseline:[],allowedActions,deadline:Date.now()+20_000,request:async(_url,init)=>{
      calls++;const body=JSON.parse(init.body);
      assert.equal(body.model,'sarvam-105b');assert.equal(body.reasoning_effort,null);assert.equal(body.temperature,0.1);
      assert.equal(body.tools,undefined);assert.equal(body.tool_choice,undefined);
      assert.equal(body.response_format.type,'json_schema');assert.equal(body.response_format.json_schema.name,'karma_capability_discovery');
      const schema=body.response_format.json_schema.schema;
      assert.deepEqual(schema.required,['domains','actions']);
      assert.deepEqual(schema.properties.actions.items.properties.id.enum,['tasks.create']);
      assert.equal(schema.properties.actions.items.properties.targets.maxItems,4);
      assert.deepEqual(JSON.parse(body.messages[1].content),{request:fixture.message??requestText});
      return completion(fixture.content,{finish_reason:fixture.finish??'stop'});
    }});
    assert.equal(calls,1);
    assert.equal(Boolean(selected.discoveryUnavailable),!fixture.valid);
    assert.deepEqual(selected.actionIds,fixture.write?['tasks.create']:[]);
    assert.deepEqual(selected.actionTargets,fixture.write?{'tasks.create':[title]}:{});
  }
});
