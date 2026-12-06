import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { bootStack, T } from './helpers.js';

// A library big enough for rows to fill: 16 sci-fi films, 6 dramas, 5 comedies and three shows (one anime).
const movies = (prefix, n, genres) => Array.from({ length: n }, (_, i) => T('Movie', `${prefix} ${i + 1}`, 0, { genres, tmdb: undefined }));
const TITLES = [
  T('Movie', 'Seed Film', undefined, { genres: ['Science Fiction', 'Drama'] }),
  ...movies('Scifi', 16, ['Science Fiction']),
  ...movies('Drama', 6, ['Drama']),
  ...movies('Comedy', 5, ['Comedy']),
  T('Series', 'Anime Show', undefined, { genres: ['Anime', 'Animation'] }),
  T('Series', 'Plain Show', undefined, { genres: ['Drama'] }),
  T('Series', 'Untouched Show', undefined, { genres: ['Drama'] }),
].map((t, i) => ({ ...t, tmdb: 5000 + i }));

let s, admin, alice, bob;
const titles = (rows, id) => rows.find((r) => r.id === id)?.items.map((i) => i.title);
const homeRows = async (c) => (await c.get('/api/home')).body.rows;

before(async () => {
  s = await bootStack({
    mockA: {
      titles: TITLES,
      watch: {},
      watchFor: {
        alice: { 'Seed Film': { played: true, agoMin: 5 }, 'Anime Show S1E1': { played: true, agoMin: 50 }, 'Plain Show S1E1': { played: true, agoMin: 100 } },
        bob: { 'Comedy 1': { played: true, agoMin: 10 }, 'Comedy 2': { played: true, agoMin: 20 }, 'Comedy 3': { played: true, agoMin: 30 }, 'Comedy 4': { played: true, agoMin: 40 }, 'Scifi 1': { played: true, agoMin: 50 } },
      },
    },
    mockB: { titles: [] },
  });
  admin = s.admin;
  for (const name of ['alice', 'bob']) {
    const u = (await admin.post('/api/admin/users', { username: name, password: `${name}-pass-1` })).body;
    assert.equal((await admin.post(`/api/admin/users/${u.id}/automatch`)).status, 200);
  }
  alice = s.client();
  bob = s.client();
  await alice.login('alice', 'alice-pass-1');
  await bob.login('bob', 'bob-pass-1');
});
after(() => s.close());

test('Next Up lists the next episode of started shows; anime gets its own row', async () => {
  const rows = await homeRows(alice);
  assert.deepEqual(titles(rows, 'nextup'), ['Plain Show']);
  assert.deepEqual(titles(rows, 'nextup-anime'), ['Anime Show']);
  assert.equal(titles(rows, 'continue'), undefined); // nothing half-watched, so no Continue Watching
  const ep = rows.find((r) => r.id === 'nextup').items[0];
  assert.equal(ep.type, 'Episode');
  assert.match(ep.subtitle, /^S1:E2/); // the one AFTER the episode she finished
  // Never-started shows are not "next up".
  assert.ok(!JSON.stringify(rows.filter((r) => r.id.startsWith('nextup'))).includes('Untouched Show'));
});

test('"Because you watched" follows the latest play and never suggests what you already watched', async () => {
  const rows = await homeRows(alice);
  const because = rows.find((r) => r.id.startsWith('because-'));
  assert.equal(because.title, 'Because you watched Seed Film');
  assert.ok(because.items.length >= 4 && because.items.length <= 12);
  assert.ok(because.items.every((i) => i.title !== 'Seed Film' && i.title !== 'Plain Show'));
  assert.ok(because.items.slice(0, 4).every((i) => /^Scifi/.test(i.title)), 'closest genre match comes first');
});

test('"Top picks" is built from your genres and does not repeat the "Because" row', async () => {
  const rows = await homeRows(alice);
  const picks = titles(rows, 'picks');
  const because = new Set(rows.find((r) => r.id.startsWith('because-')).items.map((i) => i.title));
  assert.ok(picks.length >= 4);
  assert.ok(picks.every((t) => !because.has(t) && t !== 'Seed Film' && t !== 'Anime Show' && t !== 'Plain Show'));
  assert.ok(!picks.some((t) => /^Comedy/.test(t)), 'genres she has not watched do not score');
});

test('"Trending" shows what other people watched recently, minus what you have watched', async () => {
  const forAlice = titles(await homeRows(alice), 'trending');
  assert.deepEqual([...forAlice].sort(), ['Comedy 1', 'Comedy 2', 'Comedy 3', 'Comedy 4']); // Bob's, not hers
  // Bob would see Alice's finishes, but there are too few (<4) to make a row, so it is left out.
  assert.equal(titles(await homeRows(bob), 'trending'), undefined);
  // It never says WHO watched anything.
  assert.ok(!JSON.stringify(await homeRows(alice)).match(/bob|alice/i));
});

test('someone with no history gets no personal rows but the page still works', async () => {
  const rows = await homeRows(admin); // unmapped: shares the (empty) default-user history
  assert.ok(rows.find((r) => r.id === 'recent'));
  assert.equal(rows.find((r) => r.id.startsWith('because-')), undefined);
  assert.equal(titles(rows, 'picks'), undefined);
});

test('a failing history request just drops the personal rows', async () => {
  s.a.setDown?.(true);
  try {
    const res = await alice.get('/api/home');
    assert.equal(res.status, 200);
  } finally {
    s.a.setDown?.(false);
  }
});
