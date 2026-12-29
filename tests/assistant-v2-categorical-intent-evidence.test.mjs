import test from 'node:test';
import assert from 'node:assert/strict';
import { createJiti } from './prisma-jiti.mjs';
const jiti = createJiti(import.meta.url);
const { detectCategoricalIntentEvidence: detect } = await jiti.import('../src/lib/assistant/categoricalIntentEvidence.ts');
const enumField = (...values) => ({type:'string',enum:values});
const textField = {type:'string'};
const cap = (id, properties, policy='preview', risk='significant') => ({
  id,policy,risk,tool:{name:id,description:id,parameters:{type:'object',properties}},
});
const step = (id, capability, input={}, dependsOn=[]) => ({id,capabilityId:capability.id,capability,input,dependsOn});
const plan = (...steps) => ({version:1,constraints:{maxSteps:8,validateAllBeforeExecution:true},steps});
const change = cap('test.change',{tier:enumField('S','A','B','C'),taskId:textField,title:textField});
const values = (steps,current,prior) => {
  const result=detect(plan(...steps),{current,...(prior && {prior})});
  assert.equal(result.ok,true);
  return result.checks;
};

test('same-turn conflicting enum tokens trigger independent review regardless of proposed value or token order',()=>{
  for (const source of ['"Morning Run" को Tier B करो, नहीं S।','"Morning Run" ka tier S nahi B karo.']) {
    for (const tier of ['S','B','C']) {
      const input={title:'Morning Run',tier}; const graph=step('change',change,input);
      const result=values([graph],source);
      assert.equal(result.length,1);
      assert.deepEqual(result[0],{stepId:'change',capabilityId:'test.change',field:'tier',
        allowedValues:['S','A','B','C'],proposedValue:tier,currentValues:['S','B'],priorValues:[],targetEvidence:'Morning Run'});
      assert.deepEqual(input,{title:'Morning Run',tier});
      assert.ok(Object.isFrozen(result[0]));
    }
  }
});
test('single mismatching value prompts review; matching standalone canonical literal alone does not',()=>{
  const source='Set Tier b.';
  assert.equal(values([step('change',change,{tier:'B'})],source).length,0);
  assert.deepEqual(values([step('change',change,{tier:'C'})],source)[0].currentValues,['B']);
  assert.deepEqual(values([step('change',change,{})],source)[0].proposedValue,null);
  assert.equal(values([step('change',change,{tier:'B'})],'no relevant tokens').length,0);
});
test('negation cannot be turned into authorization, nor can literal order choose an intended enum',()=>{
  const result=values([step('change',change,{tier:'B'})],'Never use B; leave it as A or C.');
  assert.deepEqual(result[0].currentValues,['A','B','C']);
  assert.equal(result[0].proposedValue,'B');
  assert.equal(Object.hasOwn(result[0],'resolvedValue'),false);
});
test('title-only enum token can trigger review but ordinary lowercase article is not a symbolic value',()=>{
  const omitted=step('change',change,{title:'Project B'});
  const output=values([omitted],'Rename a task "Project B".');
  assert.deepEqual(output[0].currentValues,['B']);
  assert.deepEqual(values([step('change',change,{})],'Create a task.'),[]);
  assert.deepEqual(values([step('change',change,{tier:'C'})],'Create a task, tier b.')[0].currentValues,['B']);
  assert.equal(output[0].proposedValue,null);
  assert.equal(output[0].targetEvidence,'Project B');
  assert.equal(Object.hasOwn(output[0],'resolvedValue'),false);
  assert.deepEqual(omitted.input,{title:'Project B'});
});
test('Unicode token boundaries, case, diacritics and compatibility forms',()=>{
  const arbitrary=cap('feature',{mode:enumField('ON','OFF','Café','A')});
  const graph=step('x',arbitrary,{mode:'OFF'});
  for(const source of ['ONLY off开','a\u0301','अAक','X_A','OFFline','preON']) assert.deepEqual(values([graph],source),[]);
  assert.deepEqual(values([graph],'CAFÉ और ＯＮ')[0].currentValues,['ON','Café']);
  assert.deepEqual(values([graph],'Cafe\u0301')[0].currentValues,['Café']);
  assert.deepEqual(values([graph],'set A।')[0].currentValues,['A']);
});
test('prior authenticated user request participates; question is not an operation source',()=>{
  const graph=step('change',change,{tier:'B'});
  assert.deepEqual(values([graph],'B.',{request:'Set B.',question:'A, C, or S?'}),[]);
  const output=values([graph],'S.',{request:'Set Tier B.',question:'Tier A or C?'});
  assert.deepEqual(output[0].currentValues,['S']);
  assert.deepEqual(output[0].priorValues,['B']);
});
test('multiple effect steps remain distinct and associated read target is only verbatim context',()=>{
  const read=cap('test.search',{query:textField,tier:enumField('S','A','B','C')},'read','read');
  const getFirst=step('find1',read,{query:'Rowing',tier:'C'});
  const getSecond=step('find2',read,{query:'Yoga',tier:'C'});
  const editFirst=step('edit1',change,{taskId:{$result:{stepId:'find1',path:'tasks.0.id'}},tier:'B'},['find1']);
  const editSecond=step('edit2',change,{taskId:{$result:{stepId:'find2',path:'tasks.0.id'}},tier:'S'},['find2']);
  const checks=values([getFirst,getSecond,editFirst,editSecond],'Rowing Tier B; Yoga Tier S.');
  assert.deepEqual(checks.map(c=>[c.stepId,c.targetEvidence,c.proposedValue]),[['edit1','Rowing','B'],['edit2','Yoga','S']]);
  assert.ok(checks.every(c=>c.currentValues.length===2));
  editFirst.dependsOn=['find2'];
  assert.equal(values([getFirst,getSecond,editFirst],'Yoga and Rowing are B or S.')[0].targetEvidence,undefined);
});
test('non-source model text never supplies target evidence',()=>{
  const graph=step('change',change,{title:'Invented target',tier:'B'});
  assert.equal(values([graph],'Set S.')[0].targetEvidence,undefined);
});
test('nested registered enums are separately reviewed using array-item context',()=>{
  const arbitrary=cap('configuration.edit',{items:{type:'array',items:{type:'object',properties:{name:textField,mode:enumField('HIGH','LOW')}}}});
  const graph=step('x',arbitrary,{items:[{name:'Temperature',mode:'HIGH'},{name:'Brightness'}]});
  const checks=values([graph],'Temperature LOW and Brightness HIGH.');
  assert.deepEqual(checks.map(c=>[c.field,c.targetEvidence,c.proposedValue]),[
    ['items.0.mode','Temperature','HIGH'],['items.1.mode','Brightness',null],
  ]);
});
test('documented matching default suppresses omission trigger only with single matching literal',()=>{
  const arbitrary=cap('configuration.edit',{mode:{...enumField('LOW','HIGH'),default:'LOW'}});
  assert.deepEqual(values([step('change',arbitrary,{})],'LOW'),[]);
  assert.equal(values([step('change',arbitrary,{})],'LOW or HIGH')[0].proposedValue,null);
  assert.equal(values([step('change',arbitrary,{})],'HIGH')[0].proposedValue,null);
});
test('descriptor overflow fails closed, never silently truncates',()=>{
  const arbitrary=cap('configuration.edit',Object.fromEntries(Array.from({length:9},(_,index)=>['x'+index,enumField('LOW','HIGH')])));
  const output=detect(plan(step('x',arbitrary,{})),{current:'LOW or HIGH'});
  assert.equal(output.ok,false);
  assert.equal(Object.hasOwn(output,'checks'),false);
});
