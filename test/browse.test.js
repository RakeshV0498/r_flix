import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { bootStack, T } from './helpers.js';

let s, admin;
before(async () => {
  s = await bootStack({
    mockA: {
      titles: [T('Movie', 'Alpha', 1, { year: 2001 }), T('Movie', 'Bravo', 2, { year: 2010 }), T('Movie', 'Charlie', 3, { year: 2020 }), T('Movie', 'Delta', 4, { year: 2015 })],
      watch: { Bravo: { played: true }, Charlie: { pos: 20 } },
    },
    mockB: { titles: [] },
  });
  admin = s.admin;
});
after(() => s.close());

const names = async (q) => (await admin.get(`/api/browse?category=movies&${q}`)).body.items.map((i) => i.title);

test('filter by watch status', async () => {
  assert.deepEqual((await names('status=watched')), ['Bravo']);
  assert.deepEqual((await names('status=inprogress')), ['Charlie']);
  assert.deepEqual((await names('status=unwatched')).sort(), ['Alpha', 'Delta']);
  assert.equal((await names('')).length, 4);
});

test('marking something watched changes the filter result right away', async () => {
  const delta = (await admin.get('/api/browse?category=movies&status=unwatched')).body.items.find((i) => i.title === 'Delta');
  await admin.post('/api/watched', { uids: [delta.id], watched: true });
  assert.deepEqual((await names('status=watched')).sort(), ['Bravo', 'Delta']);
  assert.deepEqual(await names('status=unwatched'), ['Alpha']);
});

test('more sort orders: oldest, newest, Z-A', async () => {
  assert.deepEqual(await names('sort=oldest'), ['Alpha', 'Bravo', 'Delta', 'Charlie']);
  assert.deepEqual(await names('sort=year'), ['Charlie', 'Delta', 'Bravo', 'Alpha']);
  assert.deepEqual(await names('sort=zname'), ['Delta', 'Charlie', 'Bravo', 'Alpha']);
});
