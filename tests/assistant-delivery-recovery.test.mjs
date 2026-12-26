import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
registerHooks({resolve(specifier, context, nextResolve) {
  if (specifier.startsWith('.') && !specifier.endsWith('.ts') && context.parentURL && existsSync(fileURLToPath(new URL(`${specifier}.ts`, context.parentURL)))) return nextResolve(`${specifier}.ts`, context);
  return nextResolve(specifier, context);
}});
const { recoverAssistantDelivery, describeAssistantDelivery } = await import('../src/lib/assistant/deliveryRecovery.ts');
const { assistantAdmissionIssue } = await import('../src/lib/assistant/requestDeadline.ts');
const status = (status, issue = null) => Response.json({workflowId: 'workflow-a', status, issue});
test('delivery recovery observes late completion without submitting another turn', async () => {
  const responses = [new Response(null, {status:404}), status('EXECUTING'), status('COMPLETED')];
  let reads = 0;
  const result = await recoverAssistantDelivery('account-a', 'request-a', {delays:[0,0,0], request: async (url, init) => {
    assert.match(url, /^\/api\/assistant\/workflow\?requestId=request-a&view=delivery$/);
    assert.equal(init.method ?? 'GET', 'GET'); assert.equal(init.headers['X-Karma-Account'], 'account-a'); reads++; return responses.shift();
  }});
  assert.equal(reads, 3); assert.equal(result.status, 'COMPLETED'); assert.equal(describeAssistantDelivery(result).uncertain, false);
  assert.match(describeAssistantDelivery(result).text, /exact answer was not saved/);
});
test('unknown outcomes remain uncertain and recovery stops on auth, rate limit, account switch or abort', async () => {
  assert.equal(describeAssistantDelivery(null).uncertain, true);
  assert.equal(describeAssistantDelivery({status:'EXECUTING'}).uncertain, true);
  for (const code of [401,403,429]) {
    let count=0;
    assert.equal(await recoverAssistantDelivery('a','r',{delays:[0,0,0],request:async()=>{count++;return new Response(null,{status:code});}}),null);
    assert.equal(count,1);
  }
  let current=true;
  assert.equal(await recoverAssistantDelivery('a','r',{delays:[0,0],stillCurrent:()=>current,request:async()=>{current=false;return status('COMPLETED');}}),null);
  const controller=new AbortController(); controller.abort();
  assert.equal(await recoverAssistantDelivery('a','r',{signal:controller.signal,request:async()=>assert.fail('aborted request dispatched')}),null);
});
test('terminal provider failures are not mislabeled as lost successful replies', async () => {
  const result=await recoverAssistantDelivery('a','r',{delays:[0],request:async()=>status('FAILED','provider-timeout')});
  assert.match(describeAssistantDelivery(result).text,/provider reached its time limit/);
  assert.equal(describeAssistantDelivery({status:'PARTIALLY_COMMITTED'}).uncertain,true);
});
test('admission deadlines reject late and implausibly future starts and support older clients',()=>{
  assert.equal(assistantAdmissionIssue(undefined,1000),null);
  assert.equal(assistantAdmissionIssue(1000,1000),'request-expired');
  assert.equal(assistantAdmissionIssue(1001,1000),null);
  assert.equal(assistantAdmissionIssue(62000,1000),'clock-skew');
});
