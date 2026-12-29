import assert from 'node:assert/strict';
import test from 'node:test';
import { renderDeterministicScopedReads as render } from '../src/lib/assistant/scopedReadFallback.ts';

const task = { id: 'private-task-id', userId: 'private-account-id', title: 'हिंदी अभ्यास', type: 'DAILY', tier: 'A', isCompleted: false, scheduledDate: '2026-12-30T00:00:00.000Z', plannedStartTime: '2026-12-30T09:30:00.000Z', plannedEndTime: '2026-12-30T10:00:00.000Z', venue: 'Library' };
const search = (tasks, extra = {}) => ({ capabilityId: 'tasks.search', input: { list: 'tomorrow', status: 'open' }, result: { tasks, returned: tasks.length, offset: 0, hasMore: false, ...extra } });

test('scoped search preserves literal stored titles, status and local schedule and never leaks arbitrary fields', () => {
  const reply = render([search([task])], { timeZone: 'Asia/Kolkata' });
  assert.match(reply, /हिंदी अभ्यास \(DAILY; Tier A; Open/);
  assert.match(reply, /Scheduled: 2026-12-30/);
  assert.match(reply, /15:00.*15:30/);
  assert.match(reply, /List: tomorrow; Status: open/);
  assert.doesNotMatch(reply, /private-task-id|private-account-id|Library/);
  assert.match(render([search([task])], { languageCode: 'hi-IN' }), /मिले हुए काम[\s\S]*हिंदी अभ्यास/);
});

test('bounded pagination and empty result are honest; no invented total or successful mutation', () => {
  assert.match(render([search([task], { hasMore: true, offset: 20 })]), /1 returned; offset 20[\s\S]*Partial result/);
  assert.match(render([search([])]), /No matching records returned/);
  assert.equal(render([search([task], { returned: 2 })]), null);
  assert.equal(render([search(Array(21).fill(task))]), null);
  assert.equal(render([search([task]), { capabilityId: 'tasks.update', result: { updated: true } }]), null);
  assert.equal(render([search([task]), null]), null);
  assert.equal(render([search([{ ...task, title: 'safe\n• fabricated title' }])]), null);
  assert.equal(render([search([{ ...task, titleTruncated: true }])]), null);
});

test('exact task details, recorded rewards, and ambiguous match do not invent record state', () => {
  const detail = { capabilityId: 'tasks.details.read', result: { found: true, task: { ...task, description: 'Practice grammar' }, rewardHistory: { totalEvents: 2, hasMore: true, events: [{ id: 'private-reward-id', day: '2026-12-29', tier: 'B', xp: 5, coins: 3, ticks: 1, finished: true }] } } };
  const reply = render([detail]);
  assert.match(reply, /Task details[\s\S]*Practice grammar[\s\S]*Recorded reward events: 2[\s\S]*5 XP, 3 coins/);
  assert.doesNotMatch(reply, /private-reward-id|private-task-id/);
  assert.match(render([{ capabilityId: 'tasks.details.read', result: { found: false, ambiguous: true } }]), /More than one saved task matched/);
});

test('Fam membership projects own membership names and roles without other-person members', () => {
  const result = { found: true, ambiguous: false, memberships: [{ id: 'private-fam-id', name: 'Focus friends', role: 'OWNER', membersMayBeTruncated: true, members: [{ id: 'private-member-id', name: 'Aditi', isCurrentUser: false, email: 'private@email.test' }] }] };
  const reply = render([{ capabilityId: 'fam.memberships.read', result }]);
  assert.match(reply, /Focus friends.*OWNER[\s\S]*roles only/);
  assert.doesNotMatch(reply, /private|@email|Aditi/);
  assert.equal(render([{ capabilityId: 'fam.memberships.read', result: { ...result, ambiguous: true } }]), null);
});

test('reminder, productivity and routine projections are bounded and do not imply execution or delivery', () => {
  const reminders = { capabilityId: 'assistant.reminders.read', result: { reminders: [{ title: 'Hydrate', scheduledAt: '2026-12-30T02:30:00.000Z', timeZone: 'Asia/Kolkata', status: 'SCHEDULED', deviceSchedules: [{ id: 'private-device' }] }], mayBeTruncated: false } };
  const productivity = { capabilityId: 'productivity.history.read', result: { days: 7, activity: [{ date: '2026-12-29', totalXP: 20, tasksDone: 2, streakAtEnd: 1 }], xp: 20, completedTasks: 2, current: null } };
  const routines = { capabilityId: 'assistant.routines.list', result: { routines: [{ name: 'Study', enabled: true, secret: 'private-secret' }], hasMore: false } };
  const reply = render([reminders, productivity, routines]);
  assert.match(reply, /Hydrate.*08:00.*SCHEDULED/);
  assert.match(reply, /does not verify notification delivery/);
  assert.match(reply, /Recorded productivity \(7 days\)[\s\S]*20 XP; Completed: 2/);
  assert.match(reply, /Study: Enabled[\s\S]*not execution receipts/);
  assert.doesNotMatch(reply, /private/);
});


test('unscheduled saved backlog detail is distinct from a planned date, and reports zero reward rows honestly', () => {
  const result = { found: true, task: { ...task, type: 'BACKLOG', tier: 'C', plannedDate: task.scheduledDate, scheduledDate: null, plannedStartTime: null, plannedEndTime: null }, rewardHistory: { events: [], totalEvents: 0, hasMore: false } };
  const reply = render([{ capabilityId: 'tasks.details.read', result }]);
  assert.match(reply, /^Showing the retrieved records directly, without an AI-generated summary\./);
  assert.match(reply, /BACKLOG; Tier C; Open[\s\S]*No saved scheduled date/);
  assert.match(reply, /Recorded reward events: 0 \(0 on this page\)[\s\S]*No reward events on this page/);
  assert.doesNotMatch(reply, /2026-12-30/);
  assert.equal(render([{ capabilityId: 'tasks.details.read', result: { ...result, rewardHistory: { ...result.rewardHistory, hasMore: true } } }]), null);
});
