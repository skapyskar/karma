import test from 'node:test';
import assert from 'node:assert/strict';
import { createJiti } from './prisma-jiti.mjs';
const jiti = createJiti(import.meta.url);
const { validateV2IntentLedger: check } = await jiti.import('../src/lib/assistant/intentLedger.ts');
const cap = (id, policy='read', risk='read') => ({id,policy,risk});
const step = (id, capability, input={}, dependsOn=[]) => ({id,capabilityId:capability.id,capability,input,dependsOn});
const ref = id => ({$result:{stepId:id,path:'tasks.0.id'}});
const read = step('s',cap('tasks.search')); const write = step('w',cap('tasks.complete','write','low'),{taskId:ref('s')},['s']);
const plan = (...steps) => ({version:1,constraints:{maxSteps:8,validateAllBeforeExecution:true},steps});
const direct = (stepId='w', capabilityId='tasks.complete', evidenceSource='current', id='r') => ({id,capabilityId,evidenceSource,stepId});
const ledger = (requested=[direct()],prerequisites=[{stepId:'s',forRequestedId:'r'}]) => ({requested,prerequisites});
const original='यह काम पूरा करो';
test('exact current source reference and consumed read prerequisite validate',()=>{
  const result=check(ledger(),plan(read,write),original);
  assert.equal(result.valid,true);
  assert.deepEqual(result.evidence,{current:original});
  assert.ok(Object.isFrozen(result.evidence));
});
test('authenticated source snapshot preserves exact spelling, scripts and Unicode without model echo',()=>{
  for(const text of ['Complete Café','Complete Cafe\u0301','कृपया पूरा करो','Task ko पूरा करो']) {
    const result=check(ledger(),plan(read,write),text);
    assert.equal(result.valid,true);
    assert.equal(result.evidence.current,text);
  }
});
test('reject missing, arbitrary, history/prior, synthetic sources and model-authored quotes',()=>{
  for(const source of ['history','system','prior','assistant','Finish','CURRENT_REQUEST',null,{}]) {
    assert.equal(check(ledger([direct('w','tasks.complete',source)]),plan(read,write),original).valid,false);
  }
  const missing={...direct()}; delete missing.evidenceSource;
  assert.equal(check(ledger([missing]),plan(read,write),original).valid,false);
  assert.equal(check(ledger([{...direct(),evidenceQuote:'पूरा करो'}]),plan(read,write),original).valid,false);
  assert.equal(check(ledger([{...direct(),priorEvidenceSource:'prior'}]),plan(read,write),original).valid,false);
  assert.equal(check(ledger([{...direct(),priorEvidenceQuote:'invented'}]),plan(read,write),original).valid,false);
  assert.equal(check(ledger([direct('w','tasks.delete')]),plan(read,write),original).valid,false);
  assert.equal(check(ledger(),plan(read,write),'').valid,false);
  assert.equal(check(ledger(),plan(read,write),'x'.repeat(5001)).valid,false);
});
test('reject arbitrary dependency without actual result reference and unused reads',()=>{const noRef={...write,input:{taskId:'invented'}};assert.equal(check(ledger(),plan(read,noRef),original).valid,false);assert.equal(check(ledger([direct()],[]),plan(read,write),original).valid,false);});
test('reject duplicate coverage, omitted operation and write disguised as prerequisite',()=>{
  assert.equal(check(ledger([direct(),direct('w','tasks.complete','current','r2')]),plan(read,write),original).valid,false);
  const omitted=step('w2',cap('tasks.create','write','low'));
  assert.equal(check(ledger(),plan(read,write,omitted),original).valid,false);
  const bad={...read,capability:cap('tasks.search','write','low')};
  assert.equal(check(ledger(),plan(bad,write),original).valid,false);
});
test('direct read is valid; phantom future/read prerequisites or unknown fields fail closed',()=>{assert.equal(check(ledger([direct('s','tasks.search')],[]),plan(read),original).valid,true);assert.equal(check(ledger(),plan(write,read),original).valid,false);assert.equal(check({...ledger(),approved:true},plan(read,write),original).valid,false);});
test('transitive reads require a typed dependency at each link',()=>{
  const second=step('r2',cap('tasks.details'),{taskId:ref('s')},['s']);
  const target={...write,input:{taskId:ref('r2')},dependsOn:['r2']};
  const evidence=ledger([direct()],[{stepId:'s',forRequestedId:'r'},{stepId:'r2',forRequestedId:'r'}]);
  assert.equal(check(evidence,plan(read,second,target),original).valid,true);
  assert.equal(check(evidence,plan(read,{...second,input:{}},target),original).valid,false);
});
test('bound continuation requires two fixed source references and preserves immutable independent snapshots',()=>{
  const bound={priorRequest:'Change the tier of Café.',question:'Which tier?',priorTurnId:'request-previous',sessionId:'session-id',expiresAt:new Date(Date.now()+60000).toISOString()};
  const entry={...direct(),priorEvidenceSource:'prior'};
  const result=check(ledger([entry]),plan(read,write),'Tier A.',bound);
  assert.equal(result.valid,true);
  assert.deepEqual(result.evidence,{current:'Tier A.',prior:{request:bound.priorRequest,question:bound.question}});
  assert.ok(Object.isFrozen(result.evidence));assert.ok(Object.isFrozen(result.evidence.prior));
  bound.priorRequest='injected after validation';
  assert.equal(result.evidence.prior.request,'Change the tier of Café.');
  assert.equal(check(ledger([direct()]),plan(read,write),'Tier A.',bound).valid,false);
  assert.equal(check(ledger([entry]),plan(read,write),'Tier A.').valid,false);
  assert.equal(check(ledger([{...entry,priorEvidenceSource:'history'}]),plan(read,write),'Tier A.',bound).valid,false);
  assert.equal(check(ledger([{...entry,priorEvidenceSource:'question'}]),plan(read,write),'Tier A.',bound).valid,false);
  assert.equal(check(ledger([entry]),plan(read,write),'Tier A.',{...bound,priorRequest:''}).valid,false);
  assert.equal(check(ledger([entry]),plan(read,write),'Tier A.',{...bound,expiresAt:new Date(Date.now()-1).toISOString()}).valid,false);
});
