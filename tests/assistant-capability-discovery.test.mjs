import test from 'node:test';
import assert from 'node:assert/strict';
import { discoverCapabilityDomains, discoverCapabilitySelection } from '../src/lib/assistant/capabilityDiscovery.ts';
test('semantic classification supports multiple domains without granting action rights', async () => {
  const result = await discoverCapabilityDomains({ message: 'मेरे अधूरे काम देखकर कल का समय बाँट दो', baseline: [], classify: async (instruction, request) => {
    assert.match(instruction, /Hindi and Hinglish/); assert.equal(JSON.parse(request).request, 'मेरे अधूरे काम देखकर कल का समय बाँट दो');
    return JSON.stringify({ domains: ['tasks', 'schedule', 'tasks'] });
  } });
  assert.deepEqual(result, ['tasks', 'schedule']);
});
test('semantic discovery admits Focus, audio and sync workflows in one multilingual request', async () => {
  const result = await discoverCapabilityDomains({ message: 'Mera focus timer khatam hone ke baad music pause karna, aur sync conflicts bhi check karo', baseline: [],
    classify: async () => JSON.stringify({ domains: ['focus', 'audio', 'sync'] }) });
  assert.deepEqual(result, ['focus', 'audio', 'sync']);
});
test('malformed responses and attempted privilege expansion preserve bounded baseline', async () => {
  for (const reply of ['{"domains":["credentials"]}', '{"domains":["tasks"],"execute":true}', 'not JSON']) {
    assert.deepEqual(await discoverCapabilityDomains({ message: 'help', baseline: ['reminders'], classify: async () => reply }), ['reminders']);
  }
});
test('cancelled discovery does not dispatch or accept late classification', async () => {
  const controller = new AbortController(); controller.abort();
  assert.deepEqual(await discoverCapabilityDomains({ message: 'help', baseline: [], signal: controller.signal, classify: async () => assert.fail('dispatched') }), []);
});
test('multilingual write selection is schema-only, title-grounded and rejects malformed targets', async () => {
  const request = 'DSA کو Tier A کے ساتھ task بنا دو';
  const allowedActions = [{ id: 'tasks.create', description: 'create explicitly named tasks' }];
  const selected = await discoverCapabilitySelection({ message: request, baseline: [], allowedActions,
    classify: async (instruction, quoted) => {
      assert.match(instruction, /Hindi and Hinglish/);
      assert.match(instruction, /schema discovery only, not permission/);
      assert.deepEqual(JSON.parse(quoted), { request });
      return JSON.stringify({ domains: ['tasks'], actions: [{ id: 'tasks.create', targets: ['DSA'] }] });
    } });
  assert.deepEqual(selected, { domains: ['tasks'], actionIds: ['tasks.create'], actionTargets: { 'tasks.create': ['DSA'] } });

  for (const reply of [
    JSON.stringify({ domains: ['tasks'], actions: [{ id: 'tasks.delete', targets: ['DSA'] }] }),
    JSON.stringify({ domains: ['tasks'], actions: [{ id: 'tasks.create', targets: ['Made-up title'] }] }),
    JSON.stringify({ domains: ['tasks'], actions: [{ id: 'tasks.create', targets: ['DSA'] }], execute: true }),
  ]) {
    const result = await discoverCapabilitySelection({ message: request, baseline: ['reminders'], allowedActions,
      classify: async () => reply });
    assert.deepEqual(result, { domains: ['reminders'], actionIds: [], actionTargets: {} });
  }
});
test('semantic title grounding normalizes Unicode whitespace on both sides', async () => {
  const message = 'Create the task:  Weekly   DSA\nrevision';
  const result = await discoverCapabilitySelection({ message, baseline: [], allowedActions: [{ id: 'tasks.create', description: 'create task' }],
    classify: async () => JSON.stringify({ domains: ['tasks'], actions: [{ id: 'tasks.create', targets: ['Weekly DSA revision'] }] }) });
  assert.deepEqual(result.actionTargets, { 'tasks.create': ['Weekly DSA revision'] });
});
