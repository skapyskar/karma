import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
const { outputFiles } = await build({ entryPoints: ['src/lib/assistant/notificationSurface.ts'], bundle: true, write: false, platform: 'node', format: 'esm' });
const { notificationSnapshot } = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].text).toString('base64'));
test('notification contains only last two messages with bounded text', () => {
  const result = notificationSnapshot([{role:'assistant',text:'old secret'}, {role:'user',text:'Hello'}, {role:'assistant',text:'x'.repeat(3000)}], 'idle');
  assert.equal(result.messages.length,2);
  assert.equal(result.messages[0],'You: Hello');
  assert.equal(result.messages[1].length,1200);
  assert.ok(!result.messages.join().includes('old secret'));
});
test('only one current unexpired proposal offers approval, corrected proposal changes identity', () => {
  const message = {role:'assistant',text:'Review task change',approvals:[{approvalId:'first',changes:[{kind:'update_task',title:'Read chapter',input:{tier:'A'}}]}]};
  const first = notificationSnapshot([message],'idle');
  assert.equal(first.canApprove,true);
  assert.equal(notificationSnapshot([message],'thinking').canApprove,false);
  assert.equal(notificationSnapshot([message,{role:'user',text:'Actually cancel'}],'idle').canApprove,false);
  assert.equal(notificationSnapshot([{...message,approvals:[{approvalId:'first',stale:true}]}],'idle').canApprove,false);
  assert.equal(notificationSnapshot([{...message,approvals:[{approvalId:'first'},{approvalId:'second'}]}],'idle').canApprove,false);
  assert.notEqual(notificationSnapshot([{...message,approvals:[{approvalId:'changed'}]}],'idle').revision,first.revision);
});

test('approval requires a complete readable preview in the notification', () => {
  const snapshot = notificationSnapshot([{role:'assistant',text:'Review',approvals:[{approvalId:'pending',changes:[{kind:'update_task',title:'Read',input:{tier:'A'}}]}]}],'idle');
  assert.equal(snapshot.canApprove,true);
  assert.match(snapshot.messages[0],/tier: A/);
  assert.equal(notificationSnapshot([{role:'assistant',text:'x'.repeat(1300),approvals:[{approvalId:'pending',changes:[{kind:'update_task',title:'Read'}]}]}],'idle').canApprove,false);
  assert.equal(notificationSnapshot([{role:'assistant',text:'Review',approvals:[{approvalId:'pending'}]}],'idle').canApprove,false);
});

test('notification idle countdown ignores state-only renders but changes for new messages', () => {
  const first = [{role:'assistant',text:'Hello'}];
  assert.equal(notificationSnapshot(first, 'idle', 'session').activityRevision, notificationSnapshot(first, 'speaking', 'session').activityRevision);
  assert.notEqual(notificationSnapshot(first, 'idle', 'session').activityRevision, notificationSnapshot([...first,{role:'user',text:'Again'}], 'idle', 'session').activityRevision);
});

test('notification tickets are bound to the active conversation', () => {
  assert.notEqual(notificationSnapshot([], 'idle', 'first').revision, notificationSnapshot([], 'idle', 'second').revision);
});
