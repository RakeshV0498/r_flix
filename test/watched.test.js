import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { bootStack, findCard } from './helpers.js';

let s, admin;
before(async () => {
  s = await bootStack();
  admin = s.admin;
});
after(() => s.close());

const card = async (c, title) => findCard((await c.get('/api/home')).body.rows, title);

test('mark a movie watched and unwatched', async () => {
  const film = await card(admin, 'Only On A');
  assert.equal(film.played, false);
  assert.equal((await admin.post('/api/watched', { uids: [film.id], watched: true })).status, 200);
  assert.equal((await card(admin, 'Only On A')).played, true);
  assert.equal((await admin.post('/api/watched', { uids: [film.id], watched: false })).status, 200);
  assert.equal((await card(admin, 'Only On A')).played, false);
});

test('a title on two servers is marked on both', async () => {
  const film = await card(admin, 'Shared Film');
  await admin.post('/api/watched', { uids: [film.id], watched: true });
  for (const m of [s.a, s.b]) {
    const marked = [...m.userData.entries()].filter(([k, v]) => v.Played && k.endsWith(`:${m.items.size ? [...m.items.values()].find((i) => i.Name === 'Shared Film').Id : ''}`));
    assert.ok(marked.length >= 1, 'played on this server');
  }
});

test('a series cascades to its episodes, a season is just a list of episodes, and unwatching resets', async () => {
  const show = await card(admin, 'Shared Show');
  const eps = () => admin.get(`/api/items/${show.id}/episodes`).then((r) => r.body.seasons);
  assert.equal((await admin.post('/api/watched', { uids: [show.id], watched: true })).status, 200);
  assert.ok((await eps()).every((se) => se.episodes.every((e) => e.played)));
  const season1 = (await eps())[0].episodes.map((e) => e.id);
  assert.equal((await admin.post('/api/watched', { uids: season1, watched: false })).status, 200);
  const after = await eps();
  assert.ok(after[0].episodes.every((e) => !e.played));
  assert.ok(after[1].episodes.every((e) => e.played), 'other seasons untouched');
});

test('marking watched feeds recommendations and Next Up (history cache is dropped)', async () => {
  const show = await card(admin, 'Shared Show');
  await admin.post('/api/watched', { uids: [show.id], watched: false });
  const first = (await admin.get(`/api/items/${show.id}/episodes`)).body.seasons[0].episodes[0];
  await admin.post('/api/watched', { uids: [first.id], watched: true });
  const next = (await admin.get('/api/home')).body.rows.find((r) => r.id === 'nextup');
  assert.deepEqual(next?.items.map((i) => i.title), ['Shared Show']);
  assert.match(next.items[0].subtitle, /^S1:E2/);
  // Episode cards say which series page (and season) to open, so Continue Watching can show the title page.
  assert.equal(next.items[0].seriesId, show.id);
  assert.equal(next.items[0].season, 1);
  assert.equal(show.seriesId, null);
});

test('input is validated and sign-in is required', async () => {
  assert.equal((await s.client().post('/api/watched', { uids: ['x'], watched: true })).status, 401);
  for (const body of [{}, { uids: [], watched: true }, { uids: ['nope'], watched: true }, { uids: ['0' + 'a'.repeat(32)], watched: 'yes' }]) {
    assert.equal((await admin.post('/api/watched', body)).status, 400, JSON.stringify(body));
  }
  assert.equal((await admin.post('/api/watched', { uids: Array(201).fill('0' + 'a'.repeat(32)), watched: true })).status, 400);
});
