import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createJiti } from './prisma-jiti.mjs';

test('Fam activity route shares stable bounded pages and requires membership', async () => {
  globalThis.routineTestUser = { id: 'owner' };
  const reads = [];
  const createdAt = new Date('2026-12-20T00:00:00.000Z');
  const firstPage = Array.from({ length: 31 }, (_, index) => ({ id: `a-${String(index).padStart(2, '0')}`, type: 'GOAL_COMPLETED', message: `Goal ${index}`,
    createdAt: new Date(createdAt.getTime() - index * 1_000), actor: { username: 'member', name: 'Member' } }));
  globalThis.routineRoutePrisma = {
    famMembership: { findUnique: async ({ where }) => where.userId_famId.userId === 'owner' ? { role: 'MEMBER' } : null },
    famActivity: { findMany: async query => { reads.push(query); return query.where.OR ? [firstPage[30]] : firstPage; } },
  };
  const fixture = name => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
  const jiti = createJiti(import.meta.url, { alias: {
    '@/lib/api': fixture('routine-auth.ts'),
    '@/lib/db': fixture('routine-route-db.ts'),
    '@': fileURLToPath(new URL('../src', import.meta.url)),
  } });
  const { GET } = await jiti.import('../src/app/api/fam/[famId]/activity/route.ts');
  const request = (query = '') => GET(new Request(`http://localhost/api/fam/f/activity${query}`), { params: Promise.resolve({ famId: 'fam-1' }) });
  const response = await request();
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.activities.length, 30); assert.equal(body.activities[0].id, 'a-00');
  assert.equal(body.hasMore, true); assert.deepEqual(body.nextCursor, { id: 'a-29', createdAt: new Date(createdAt.getTime() - 29_000).toISOString() });
  assert.deepEqual(reads[0], { where: { famId: 'fam-1' }, select: { id: true, type: true, message: true, createdAt: true, actor: { select: { username: true, name: true } } }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 31 });
  const older = await request(`?beforeCreatedAt=${encodeURIComponent(body.nextCursor.createdAt)}&beforeId=${body.nextCursor.id}`);
  const olderBody = await older.json();
  assert.equal(olderBody.activities[0].id, 'a-30'); assert.equal(olderBody.hasMore, false); assert.equal(olderBody.nextCursor, null);
  assert.deepEqual(reads[1].where, { famId: 'fam-1', OR: [{ createdAt: { lt: new Date(body.nextCursor.createdAt) } }, { createdAt: new Date(body.nextCursor.createdAt), id: { lt: 'a-29' } }] });
  assert.equal((await request('?beforeId=missing')).status, 400);
  globalThis.routineTestUser = { id: 'not-a-member' };
  assert.equal((await request()).status, 403);
  assert.equal(reads.length, 2);
});
