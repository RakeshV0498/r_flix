import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { bootStack, findCard } from './helpers.js';

let s, admin, viewer;
before(async () => {
  s = await bootStack();
  admin = s.admin;
  await admin.post('/api/admin/users', { username: 'vera', password: 'vera-pass-1', displayName: 'Vera' });
  viewer = s.client();
  await viewer.login('vera', 'vera-pass-1');
});
after(() => s.close());

const home = async (c = admin) => (await c.get('/api/home')).body.rows;
const progress = (c, body) => c.post('/api/progress', { positionSeconds: 12, durationSeconds: 60, serverIndex: 0, playMethod: 'DirectPlay', mediaSourceId: 'x', ...body });

test('watch history lists what you finished, newest first, and unmarking removes it', async () => {
  const a = findCard(await home(), 'Only On A');
  const film = findCard(await home(), 'Shared Film');
  await admin.post('/api/watched', { uids: [film.id], watched: true });
  await new Promise((r) => setTimeout(r, 20));
  await admin.post('/api/watched', { uids: [a.id], watched: true });
  const h1 = (await admin.get('/api/history')).body.items;
  assert.deepEqual(h1.slice(0, 2).map((i) => i.title), ['Only On A', 'Shared Film']);
  assert.ok(h1.every((i) => i.watchedAt > 0));
  await admin.post('/api/watched', { uids: [a.id], watched: false });
  assert.ok(!(await admin.get('/api/history')).body.items.some((i) => i.title === 'Only On A'));
  assert.equal((await s.client().get('/api/history')).status, 401);
});

test('reports and requests: anyone signed in can send one, only admins can read them', async () => {
  const film = findCard(await home(viewer), 'Only On B');
  const r1 = await viewer.post('/api/reports', { kind: 'broken', title: film.title, uid: film.id, note: 'Stops after 5 minutes' });
  assert.equal(r1.status, 201);
  assert.equal((await viewer.post('/api/reports', { kind: 'broken', title: film.title, uid: film.id })).body.duplicate, true); // no double reports
  assert.equal((await viewer.post('/api/reports', { kind: 'request', title: 'Some Movie I Want' })).status, 201);

  assert.equal((await viewer.get('/api/admin/reports')).status, 403);
  const list = (await admin.get('/api/admin/reports')).body;
  assert.equal(list.open, 2);
  const broken = list.reports.find((r) => r.kind === 'broken');
  assert.deepEqual([broken.title, broken.user, broken.note, broken.status], ['Only On B', 'Vera', 'Stops after 5 minutes', 'open']);
  assert.equal(list.reports.find((r) => r.kind === 'request').title, 'Some Movie I Want');

  assert.equal((await admin.put(`/api/admin/reports/${broken.id}`, { status: 'resolved' })).status, 204);
  assert.equal((await admin.get('/api/admin/reports')).body.open, 1);
  assert.equal((await admin.get('/api/admin/reports?status=resolved')).body.reports.length, 1);
  assert.equal((await admin.del(`/api/admin/reports/${broken.id}`)).status, 204);
  assert.equal((await admin.get('/api/admin/reports')).body.reports.length, 1);
});

test('report input is validated', async () => {
  for (const body of [{}, { kind: 'nope', title: 'x' }, { kind: 'request', title: '   ' }, { kind: 'broken', title: 'x', uid: 'not-a-uid' }]) {
    assert.equal((await viewer.post('/api/reports', body)).status, 400, JSON.stringify(body));
  }
  assert.equal((await s.client().post('/api/reports', { kind: 'other', title: 'x' })).status, 401);
});

test('Admin > Watching shows live streams and can stop one', async () => {
  const film = findCard(await home(viewer), 'Only On A');
  const base = { uid: film.id, playSessionId: 'ps-1', title: film.title };
  assert.equal((await progress(viewer, { ...base, event: 'start', positionSeconds: 0 })).status, 204);
  const live = (await admin.get('/api/admin/watching')).body.sessions;
  assert.equal(live.length, 1);
  assert.deepEqual([live[0].userName, live[0].title, live[0].serverName], ['Vera', 'Only On A', 'Server A']);
  assert.equal((await viewer.get('/api/admin/watching')).status, 403);

  assert.equal((await admin.post('/api/admin/watching/stop', { key: live[0].key })).status, 202);
  const answer = await progress(viewer, { ...base, event: 'progress' });
  assert.equal(answer.status, 200);
  assert.deepEqual(answer.body, { stop: true }); // the player is told to stop
  assert.equal((await admin.post('/api/admin/watching/stop', { key: 'nope' })).status, 404);

  await progress(viewer, { ...base, event: 'stop' });
  assert.equal((await admin.get('/api/admin/watching')).body.sessions.length, 0); // gone once it stops
});
