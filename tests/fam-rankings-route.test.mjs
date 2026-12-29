import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createJiti } from './prisma-jiti.mjs';

test('Fam leaderboard route uses the shared ranking reader and preserves all-time order', async () => {
  globalThis.routineTestUser = { id: 'owner' };
  const membershipReads = [];
  globalThis.routineRoutePrisma = {
    fam: { findMany: async () => [
      { id: 'fam-1', name: 'Study Fam', icon: 'book' },
      { id: 'fam-2', name: 'Health Fam', icon: null },
    ] },
    famMembership: { findMany: async query => {
      membershipReads.push(query);
      return query.where.famId === 'fam-1' ? [{ user: { xp: 30 } }] : [{ user: { xp: 80 } }];
    } },
  };
  const fixture = name => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
  const jiti = createJiti(import.meta.url, { alias: {
    '@/lib/api': fixture('routine-auth.ts'),
    '@/lib/db': fixture('routine-route-db.ts'),
    '@': fileURLToPath(new URL('../src', import.meta.url)),
  } });
  const { GET } = await jiti.import('../src/app/api/fam/rankings/route.ts');
  const response = await GET({ nextUrl: new URL('http://localhost/api/fam/rankings?scope=all-time') });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.rankings.map(row => [row.famId, row.name, row.score]), [
    ['fam-2', 'Health Fam', 80], ['fam-1', 'Study Fam', 30],
  ]);
  assert.deepEqual(membershipReads, [
    { where: { famId: 'fam-1' }, include: { user: { select: { xp: true } } } },
    { where: { famId: 'fam-2' }, include: { user: { select: { xp: true } } } },
  ]);
  const invalid = await GET({ nextUrl: new URL('http://localhost/api/fam/rankings?scope=weekly') });
  assert.equal(invalid.status, 400);
  assert.equal(membershipReads.length, 2);
});
