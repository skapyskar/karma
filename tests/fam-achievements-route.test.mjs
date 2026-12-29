import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createJiti } from './prisma-jiti.mjs';

test('Fam achievements route shares the bounded cabinet mapper and requires membership', async () => {
  globalThis.routineTestUser = { id: 'owner' };
  const reads = [];
  const unlockedAt = new Date('2026-12-20T00:00:00.000Z');
  globalThis.routineRoutePrisma = {
    famMembership: { findUnique: async ({ where }) => where.userId_famId.userId === 'owner' ? { role: 'MEMBER' } : null },
    famAchievement: { findMany: async query => { reads.push(query); return [{ key: 'FIRST_1000_POINTS', unlockedAt }]; } },
  };
  const fixture = name => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
  const jiti = createJiti(import.meta.url, { alias: {
    '@/lib/api': fixture('routine-auth.ts'),
    '@/lib/db': fixture('routine-route-db.ts'),
    '@': fileURLToPath(new URL('../src', import.meta.url)),
  } });
  const { GET } = await jiti.import('../src/app/api/fam/[famId]/achievements/route.ts');
  const request = () => GET(new Request('http://localhost/api/fam/f/achievements'), { params: Promise.resolve({ famId: 'fam-1' }) });
  const response = await request();
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.achievements.length, 4);
  assert.deepEqual(body.achievements[0], { key: 'FIRST_1000_POINTS', label: 'First 1,000 Points', unlocked: true, unlockedAt: unlockedAt.toISOString() });
  assert.equal(body.achievements.every(row => typeof row.unlocked === 'boolean'), true);
  assert.deepEqual(reads, [{ where: { famId: 'fam-1' }, select: { key: true, unlockedAt: true } }]);
  globalThis.routineTestUser = { id: 'not-a-member' };
  assert.equal((await request()).status, 403);
  assert.equal(reads.length, 1);
});
